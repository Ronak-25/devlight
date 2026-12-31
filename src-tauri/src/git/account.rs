//! Which GitHub account a repository uses. The choice is kept in the repository's own Git settings
//! (`.git/config`), so a push from any terminal uses the same account. The token stays with `gh`:
//! Git asks it each time, and it is never written down.

use std::path::Path;

use serde::Serialize;

use super::{AppError, AppResult, Git, LOCAL_TIMEOUT};

const USERNAME: &str = "credential.https://github.com.username";
const HELPER: &str = "credential.https://github.com.helper";
const HTTPS: &str = "url.https://github.com/.insteadof";
/// How the addresses of repositories on GitHub begin when they use SSH.
const SSH: [&str; 2] = ["git@github.com:", "ssh://git@github.com/"];

#[derive(Debug, Default, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoAccount {
    /// "owner/name", when a remote is on github.com.
    pub github: Option<String>,
    /// The account chosen here. None: whatever this computer uses by itself.
    pub login: Option<String>,
    /// Who its commits are by.
    pub name: Option<String>,
    pub email: Option<String>,
    /// Name and address are set for this repository alone.
    pub own_identity: bool,
}

/// "owner/name" of an address on github.com.
pub fn on_github(url: &str) -> Option<String> {
    let rest = SSH.iter().find_map(|p| url.strip_prefix(p)).or_else(|| {
        let rest = url.strip_prefix("https://")?;
        let (host, path) = rest.split_once('/')?;
        (host.rsplit('@').next()? == "github.com").then_some(path)
    })?;
    let mut parts = rest.trim_end_matches('/').trim_end_matches(".git").split('/');
    let (owner, name) = (parts.next()?, parts.next()?);
    let plain = |s: &str| !s.is_empty() && !s.starts_with('.') && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b));
    (parts.next().is_none() && plain(owner) && plain(name)).then(|| format!("{owner}/{name}"))
}

/// A GitHub login, safe to put in a command.
pub fn check_login(login: &str) -> AppResult<()> {
    let ok = (1..=80).contains(&login.len()) && login.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') && !login.starts_with('-');
    if ok { Ok(()) } else { Err(AppError::Git("This is not a GitHub account name.".into())) }
}

pub fn read(git: &Git, repo: &Path) -> AppResult<RepoAccount> {
    let out = git.ok(repo, &["config", "--list", "-z", "--show-scope"], None, LOCAL_TIMEOUT)?;
    Ok(parse(&String::from_utf8_lossy(&out.stdout)))
}

/// `git config --list -z --show-scope`: scope, then "key\nvalue"; the last of a key counts.
fn parse(text: &str) -> RepoAccount {
    let mut found = RepoAccount::default();
    let mut remotes: Vec<(String, String)> = Vec::new();
    let mut fields = text.split('\0');
    while let (Some(scope), Some(entry)) = (fields.next(), fields.next()) {
        let (key, value) = entry.split_once('\n').unwrap_or((entry, ""));
        let own = scope == "local" || scope == "worktree";
        let some = (!value.is_empty()).then(|| value.to_owned());
        match key {
            USERNAME => found.login = some,
            "user.name" => found.name = some,
            "user.email" => {
                found.own_identity = own && some.is_some();
                found.email = some;
            }
            _ => {
                if let Some(remote) = key.strip_prefix("remote.").and_then(|k| k.strip_suffix(".url")) {
                    if let Some(at) = on_github(value) {
                        remotes.push((remote.to_owned(), at));
                    }
                }
            }
        }
    }
    let at = remotes.iter().position(|(r, _)| r == "origin").unwrap_or(0);
    found.github = remotes.into_iter().nth(at).map(|(_, a)| a);
    found
}

fn unset(git: &Git, repo: &Path, key: &str, value: Option<&str>) -> AppResult<()> {
    let mut args = vec!["config", "--local", "--unset-all"];
    let exact = value.map(|v| format!("^{}$", v.replace('.', "\\.")));
    args.push(key);
    args.extend(exact.as_deref());
    let out = git.run(repo, &args, None, LOCAL_TIMEOUT)?;
    // 5: it was not set.
    if matches!(out.code, Some(0 | 5)) { Ok(()) } else { Err(AppError::Git(super::git_message(&out))) }
}

fn add(git: &Git, repo: &Path, key: &str, value: &str) -> AppResult<()> {
    git.ok(repo, &["config", "--local", "--add", key, value], None, LOCAL_TIMEOUT).map(|_| ())
}

/// `login`: pushes, pulls and fetches of this repository use this account from now on.
/// None: back to what this computer uses by itself.
pub fn choose(git: &Git, repo: &Path, gh: Option<&Path>, login: Option<&str>) -> AppResult<()> {
    // Everything that can be refused is checked before anything changes.
    let helper = match (login, gh) {
        (None, _) => None,
        (Some(_), None) => return Err(AppError::NotFound("`gh`, GitHub's command-line tool".into())),
        (Some(login), Some(gh)) => {
            check_login(login)?;
            let gh = gh.to_string_lossy();
            if gh.contains(['\'', '\n']) {
                return Err(AppError::Unsupported("`gh` is in a folder whose name cannot be used here".into()));
            }
            // Only for "get": Git also offers what it got for keeping, which is not wanted.
            Some(format!(
                "!f() {{ test \"$1\" = get || exit 0; t=$('{gh}' auth token --hostname github.com --user {login}) && printf 'username=%s\\npassword=%s\\n' {login} \"$t\"; }}; f"
            ))
        }
    };
    unset(git, repo, USERNAME, None)?;
    unset(git, repo, HELPER, None)?;
    for ssh in SSH {
        unset(git, repo, HTTPS, Some(ssh))?;
    }
    if let (Some(login), Some(helper)) = (login, helper) {
        add(git, repo, USERNAME, login)?;
        // The empty one first: helpers set elsewhere (the keychain) would answer with another account.
        add(git, repo, HELPER, "")?;
        add(git, repo, HELPER, &helper)?;
        // With SSH the key decides the account, so this repository goes over HTTPS.
        for ssh in SSH {
            add(git, repo, HTTPS, ssh)?;
        }
    }
    Ok(())
}

/// Who commits in this repository are by. None: as everywhere on this computer.
pub fn identify(git: &Git, repo: &Path, who: Option<(&str, &str)>) -> AppResult<()> {
    if let Some((name, email)) = who {
        let bad = |s: &str| s.trim().is_empty() || s.len() > 200 || s.contains(['\n', '\r', '\0', '<', '>']);
        if bad(name) || bad(email) || !email.contains('@') {
            return Err(AppError::Git("Give a name and an email address.".into()));
        }
    }
    for (key, value) in [("user.name", who.map(|w| w.0)), ("user.email", who.map(|w| w.1))] {
        match value {
            Some(v) => git.ok(repo, &["config", "--local", "--replace-all", key, v.trim()], None, LOCAL_TIMEOUT).map(|_| ())?,
            None => unset(git, repo, key, None)?,
        }
    }
    Ok(())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn addresses_on_github() {
        for url in ["https://github.com/Ann/shop.git", "https://ann@github.com/Ann/shop", "git@github.com:Ann/shop.git", "ssh://git@github.com/Ann/shop.git/"] {
            assert_eq!(on_github(url).as_deref(), Some("Ann/shop"), "{url}");
        }
        for url in ["https://gitlab.com/a/b", "git@work:Ann/shop.git", "https://github.com/ann", "https://github.com.evil.io/a/b", "/tmp/x", "https://github.com/a/$(x)"] {
            assert_eq!(on_github(url), None, "{url}");
        }
        assert!(check_login("ronak-shah-25").is_ok() && check_login("a_corp").is_ok());
        assert!(check_login("a;b").is_err() && check_login("").is_err() && check_login("-x").is_err());
    }

    /// Git itself asks the helper: the chosen account answers, and no other helper is asked.
    #[test]
    fn git_uses_the_chosen_account_and_forgets_it_again() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("a repo");
        std::fs::create_dir(&repo).unwrap();
        let git = Git::find(&std::env::var("PATH").unwrap()).unwrap();
        let run = |args: &[&str]| git.ok(&repo, args, None, LOCAL_TIMEOUT).unwrap();
        run(&["init", "-q"]);
        run(&["remote", "add", "origin", "git@github.com:Ann/shop.git"]);
        run(&["config", "--local", "url.https://github.com/.insteadOf", "mine:"]);
        let gh = dir.path().join("my gh");
        std::fs::write(&gh, "#!/bin/sh\necho \"token-of-$6\"\n").unwrap();
        std::fs::set_permissions(&gh, std::fs::Permissions::from_mode(0o755)).unwrap();
        let ask = || {
            let out = git.ok(&repo, &["credential", "fill"], Some(b"protocol=https\nhost=github.com\n\n"), LOCAL_TIMEOUT).unwrap();
            String::from_utf8_lossy(&out.stdout).into_owned()
        };

        choose(&git, &repo, Some(&gh), Some("first")).unwrap();
        choose(&git, &repo, Some(&gh), Some("ann-work")).unwrap();
        let said = ask();
        assert!(said.contains("username=ann-work") && said.contains("password=token-of-ann-work"), "{said}");
        let url = String::from_utf8_lossy(&run(&["remote", "get-url", "origin"]).stdout).trim().to_owned();
        assert_eq!(url, "https://github.com/Ann/shop.git");
        let now = read(&git, &repo).unwrap();
        assert_eq!((now.login.as_deref(), now.github.as_deref()), (Some("ann-work"), Some("Ann/shop")));

        identify(&git, &repo, Some(("Ann", "ann@work.test"))).unwrap();
        let now = read(&git, &repo).unwrap();
        assert_eq!((now.name.as_deref(), now.email.as_deref(), now.own_identity), (Some("Ann"), Some("ann@work.test"), true));
        assert!(identify(&git, &repo, Some(("Ann", "nothing"))).is_err());
        assert!(choose(&git, &repo, Some(&gh), Some("a b")).is_err());
        assert_eq!(read(&git, &repo).unwrap().login.as_deref(), Some("ann-work"), "a refusal changes nothing");

        choose(&git, &repo, None, None).unwrap();
        identify(&git, &repo, None).unwrap();
        let kept = std::fs::read_to_string(repo.join(".git/config")).unwrap();
        assert!(!kept.contains("ann-work") && !kept.contains("git@github.com:\n\t") && !kept.contains("ann@work"), "{kept}");
        assert!(kept.contains("mine:") && kept.contains("git@github.com:Ann/shop.git"), "the user's own settings stay: {kept}");
    }
}

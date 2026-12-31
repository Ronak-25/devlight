//! GitHub through its own `gh` program, which holds the sign-ins. A token is only ever handed from
//! one `gh` call to the next, for a repository with an account of its own; it is never kept or shown.

use std::path::Path;
use std::process::Command;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::git::{account, Git};
use crate::proc;
use crate::shell_env::which;

const TIMEOUT: Duration = Duration::from_secs(60);
const FIELDS: &str = "number,title,author,headRefName,baseRefName,isDraft,url,updatedAt,reviewDecision,statusCheckRollup";

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PullRequests {
    /// `gh` is not installed.
    NoGh,
    NotSignedIn,
    /// None of the repository's remotes is on GitHub.
    NotGitHub,
    #[serde(rename_all = "camelCase")]
    List { items: Vec<PullRequest>, default_branch: String },
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PullRequest {
    pub number: u64,
    pub title: String,
    pub author: String,
    pub head: String,
    pub base: String,
    pub draft: bool,
    pub url: String,
    pub updated_at: String,
    /// "approved", "changes" or "waiting".
    pub review: Option<&'static str>,
    /// "passed", "failed" or "running".
    pub checks: Option<&'static str>,
}

/// `gh` as the repository's own account, if one is chosen for it.
fn gh(repo: &Path, path_env: &str, args: &[&str], stdin: Option<String>) -> AppResult<proc::Output> {
    let login = Git::find(path_env).and_then(|g| account::read(&g, repo)).ok().and_then(|a| a.login);
    gh_as(repo, path_env, login.as_deref(), args, stdin)
}

fn gh_as(repo: &Path, path_env: &str, login: Option<&str>, args: &[&str], stdin: Option<String>) -> AppResult<proc::Output> {
    let program = which("gh", path_env).ok_or_else(|| AppError::NotFound("`gh`, GitHub's command-line tool".into()))?;
    let mut cmd = Command::new(program);
    cmd.args(args)
        .current_dir(repo)
        .env("PATH", path_env)
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("NO_COLOR", "1");
    if let Some(login) = login {
        account::check_login(login)?;
        let out = gh_as(repo, path_env, None, &["auth", "token", "--hostname", "github.com", "--user", login], None)?;
        if out.code != Some(0) {
            return Err(AppError::Git(format!("{login} is not signed in any more. Add the account again under GitHub Accounts.")));
        }
        cmd.env("GH_TOKEN", out.stdout.trim());
    }
    proc::run(cmd, stdin, TIMEOUT, |_| ())
}

fn message(o: &proc::Output) -> AppError {
    let text = if o.stderr.trim().is_empty() { o.stdout.trim() } else { o.stderr.trim() };
    AppError::Git(proc::tail(text, 2000).to_owned())
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub login: String,
    /// The one `gh` uses where none is chosen.
    pub active: bool,
    /// Whether it may push to the repository; unknown when GitHub could not say.
    pub can_push: Option<bool>,
}

/// The accounts signed in on this computer. None: `gh` is not installed.
pub fn accounts(repo: &Path, path_env: &str, github: Option<&str>) -> AppResult<Option<Vec<Account>>> {
    if which("gh", path_env).is_none() {
        return Ok(None);
    }
    let out = gh_as(repo, path_env, None, &["auth", "status", "--hostname", "github.com"], None)?;
    let mut all = parse_accounts(&format!("{}\n{}", out.stdout, out.stderr));
    if let Some(at) = github {
        let path = format!("repos/{at}");
        std::thread::scope(|s| {
            for a in &mut all {
                let path = &path;
                s.spawn(move || {
                    let login = a.login.clone();
                    if let Ok(o) = gh_as(repo, path_env, Some(&login), &["api", path, "--jq", ".permissions.push"], None) {
                        a.can_push = match (o.code, o.stdout.trim()) {
                            (Some(0), "true") => Some(true),
                            (Some(0), "false") => Some(false),
                            // GitHub says "not found" about a private repository one may not see.
                            _ if o.stderr.contains("404") || o.stdout.contains("404") => Some(false),
                            _ => None,
                        };
                    }
                });
            }
        });
    }
    Ok(Some(all))
}

/// `gh auth status`: "✓ Logged in to github.com account ann (keyring)", then its details.
fn parse_accounts(text: &str) -> Vec<Account> {
    let mut all: Vec<Account> = Vec::new();
    for line in text.lines() {
        if let Some(login) = line.split_once("ogged in to github.com account ").and_then(|(_, l)| l.split_whitespace().next()) {
            if account::check_login(login).is_ok() && !all.iter().any(|a| a.login == login) {
                all.push(Account { login: login.to_owned(), active: false, can_push: None });
            }
        } else if line.contains("Active account: true") {
            if let Some(a) = all.last_mut() {
                a.active = true;
            }
        }
    }
    all
}

pub fn list(repo: &Path, path_env: &str) -> AppResult<PullRequests> {
    if which("gh", path_env).is_none() {
        return Ok(PullRequests::NoGh);
    }
    let out = gh(repo, path_env, &["pr", "list", "--state", "open", "--limit", "50", "--json", FIELDS], None)?;
    if out.code != Some(0) {
        let e = out.stderr.to_lowercase();
        if out.code == Some(4) || e.contains("gh auth login") {
            return Ok(PullRequests::NotSignedIn);
        }
        if e.contains("none of the git remotes") || e.contains("no git remotes") {
            return Ok(PullRequests::NotGitHub);
        }
        return Err(message(&out));
    }
    let items = parse(&out.stdout)?;
    let def = gh(repo, path_env, &["repo", "view", "--json", "defaultBranchRef", "--jq", ".defaultBranchRef.name"], None)?;
    Ok(PullRequests::List { items, default_branch: def.stdout.trim().to_owned() })
}

fn parse(json: &str) -> AppResult<Vec<PullRequest>> {
    let all: Vec<Value> = serde_json::from_str(json).map_err(AppError::internal)?;
    let s = |v: &Value| v.as_str().unwrap_or("").to_owned();
    Ok(all
        .iter()
        .map(|p| PullRequest {
            number: p["number"].as_u64().unwrap_or(0),
            title: s(&p["title"]),
            author: s(&p["author"]["login"]),
            head: s(&p["headRefName"]),
            base: s(&p["baseRefName"]),
            draft: p["isDraft"].as_bool().unwrap_or(false),
            url: s(&p["url"]),
            updated_at: s(&p["updatedAt"]),
            review: match p["reviewDecision"].as_str() {
                Some("APPROVED") => Some("approved"),
                Some("CHANGES_REQUESTED") => Some("changes"),
                Some("REVIEW_REQUIRED") => Some("waiting"),
                _ => None,
            },
            checks: checks(p["statusCheckRollup"].as_array().map_or(&[], Vec::as_slice)),
        })
        .collect())
}

/// A check run has a conclusion once it is done; the older kind only has a state.
fn checks(all: &[Value]) -> Option<&'static str> {
    let of = |c: &Value| {
        let text = |k: &str| c[k].as_str().filter(|s| !s.is_empty());
        text("conclusion").or(text("state")).or(text("status")).unwrap_or("PENDING").to_owned()
    };
    let states: Vec<String> = all.iter().map(of).collect();
    if states.is_empty() {
        None
    } else if states.iter().any(|s| matches!(s.as_str(), "FAILURE" | "ERROR" | "TIMED_OUT" | "CANCELLED" | "ACTION_REQUIRED" | "STARTUP_FAILURE")) {
        Some("failed")
    } else if states.iter().all(|s| matches!(s.as_str(), "SUCCESS" | "NEUTRAL" | "SKIPPED")) {
        Some("passed")
    } else {
        Some("running")
    }
}

/// Opens a pull request for a branch that is already on GitHub. Gives its address.
pub fn create(repo: &Path, path_env: &str, title: &str, body: &str, head: &str, base: &str, draft: bool) -> AppResult<String> {
    if title.trim().is_empty() {
        return Err(AppError::Git("Give the pull request a title.".into()));
    }
    let title = format!("--title={}", title.trim());
    let head = format!("--head={head}");
    let base = format!("--base={base}");
    let mut args = vec!["pr", "create", &title, "--body-file=-", &head, &base];
    if draft {
        args.push("--draft");
    }
    let out = gh(repo, path_env, &args, Some(body.to_owned()))?;
    if out.code != Some(0) {
        return Err(message(&out));
    }
    Ok(out.stdout.lines().rev().find(|l| l.starts_with("https://")).unwrap_or_default().trim().to_owned())
}

/// Switches to a pull request's branch.
pub fn checkout(repo: &Path, path_env: &str, number: u64) -> AppResult<()> {
    let out = gh(repo, path_env, &["pr", "checkout", &number.to_string()], None)?;
    if out.code == Some(0) { Ok(()) } else { Err(message(&out)) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_accounts() {
        let text = "github.com\n  \u{2713} Logged in to github.com account Ann (keyring)\n  - Active account: false\n\n  \u{2713} Logged in to github.com account ann-work (/x/hosts.yml)\n  - Active account: true\n  - Token: gho_x\n";
        let all = parse_accounts(text);
        assert_eq!(all.iter().map(|a| (a.login.as_str(), a.active)).collect::<Vec<_>>(), [("Ann", false), ("ann-work", true)]);
        assert!(parse_accounts("You are not logged into any GitHub hosts.").is_empty());
    }

    #[test]
    fn reads_the_list() {
        let json = r#"[{"number":7,"title":"Fix","author":{"login":"ann"},"headRefName":"fix","baseRefName":"main","isDraft":true,"url":"https://github.com/a/b/pull/7","updatedAt":"2026-01-02T03:04:05Z","reviewDecision":"","statusCheckRollup":[{"status":"COMPLETED","conclusion":"SUCCESS"},{"status":"IN_PROGRESS","conclusion":""}]}]"#;
        let l = parse(json).unwrap();
        assert_eq!((l[0].number, l[0].author.as_str(), l[0].draft, l[0].review, l[0].checks), (7, "ann", true, None, Some("running")));
        let c = |s: &str| checks(serde_json::from_str::<Vec<Value>>(s).unwrap().as_slice());
        assert_eq!(c("[]"), None);
        assert_eq!(c(r#"[{"state":"SUCCESS"},{"conclusion":"SKIPPED"}]"#), Some("passed"));
        assert_eq!(c(r#"[{"state":"PENDING"},{"conclusion":"FAILURE"}]"#), Some("failed"));
    }
}

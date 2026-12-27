//! What Claude needs to write a commit message.

use std::path::Path;

use super::{Git, LOCAL_TIMEOUT};
use crate::error::{AppError, AppResult};
use crate::filesystem::versions::is_secret;

const MAX_FILES: usize = 200;
const MAX_NEW_FILE: u64 = 32 * 1024;

/// Subjects of recent commits, and the staged changes, or all of them when nothing is staged.
/// What is in files that hold keys and passwords is left out.
pub fn changes(git: &Git, repo: &Path, workspace: &Path) -> AppResult<(String, String)> {
    let text = |args: &[&str]| -> AppResult<String> {
        Ok(String::from_utf8_lossy(&git.ok(repo, args, None, LOCAL_TIMEOUT)?.stdout).into_owned())
    };
    // Before the first commit there is none.
    let recent = text(&["log", "-12", "--format=%s"]).unwrap_or_default();
    let scope = workspace.strip_prefix(repo).unwrap_or(Path::new("")).to_string_lossy().into_owned();
    let scope = if scope.is_empty() { "." } else { scope.as_str() };
    let names = |args: &[&str]| -> AppResult<Vec<String>> {
        let mut a = args.to_vec();
        a.extend(["-z", "--", scope]);
        Ok(text(&a)?.split('\0').filter(|n| !n.is_empty()).map(str::to_owned).collect())
    };
    let staged = names(&["diff", "--cached", "--name-only"])?;
    let mut base = vec!["diff", "--no-ext-diff", "--no-textconv", "--stat", "--patch", "-U2"];
    let (files, new) = if staged.is_empty() {
        (names(&["diff", "--name-only"])?, names(&["ls-files", "--others", "--exclude-standard"])?)
    } else {
        base.push("--cached");
        (staged, Vec::new())
    };
    if files.is_empty() && new.is_empty() {
        return Err(AppError::Git("There are no changes to describe.".into()));
    }
    let mut out = String::new();
    let (hidden, open): (Vec<&String>, Vec<&String>) = files.iter().partition(|f| is_secret(Path::new(f)));
    if !open.is_empty() {
        base.push("--");
        base.extend(open.iter().take(MAX_FILES).map(|f| f.as_str()));
        out.push_str(&text(&base)?);
    }
    for f in hidden {
        out.push_str(&format!("\nChanged (contents not shown): {f}"));
    }
    for f in new.iter().take(MAX_FILES) {
        out.push_str(&format!("\nNew file: {f}\n"));
        let path = repo.join(f);
        let small = std::fs::symlink_metadata(&path).is_ok_and(|m| m.is_file() && m.len() <= MAX_NEW_FILE);
        if small && !is_secret(Path::new(f)) {
            if let Ok(t) = std::fs::read_to_string(&path) {
                out.extend(t.lines().take(80).map(|l| format!("+{l}\n")));
            }
        }
    }
    Ok((recent, out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn staged_changes_first_and_no_secrets() {
        let git = Git::find(&crate::shell_env::login_path().path).unwrap();
        let d = tempfile::tempdir().unwrap();
        let r = d.path();
        let run = |a: &[&str]| git.ok(r, a, None, LOCAL_TIMEOUT).unwrap();
        run(&["init", "-q"]);
        assert!(changes(&git, r, r).is_err());
        std::fs::write(r.join("a.txt"), "one\n").unwrap();
        std::fs::write(r.join(".env"), "KEY=hush\n").unwrap();
        let (recent, all) = changes(&git, r, r).unwrap();
        assert!(recent.is_empty() && all.contains("New file: a.txt\n+one") && all.contains(".env") && !all.contains("hush"), "{all}");
        run(&["add", "a.txt"]);
        let (_, staged) = changes(&git, r, r).unwrap();
        assert!(staged.contains("+one") && !staged.contains(".env"), "{staged}");
        run(&["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "Add a"]);
        run(&["add", ".env"]);
        let (recent, env) = changes(&git, r, r).unwrap();
        assert!(recent.contains("Add a") && env.contains("contents not shown): .env") && !env.contains("hush"), "{env}");
    }
}

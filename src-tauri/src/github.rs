//! Pull requests through GitHub's own `gh` program: it holds the sign-in, DevLite sees no token.

use std::path::Path;
use std::process::Command;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use crate::error::{AppError, AppResult};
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

fn gh(repo: &Path, path_env: &str, args: &[&str], stdin: Option<String>) -> AppResult<proc::Output> {
    let program = which("gh", path_env).ok_or_else(|| AppError::NotFound("`gh`, GitHub's command-line tool".into()))?;
    let mut cmd = Command::new(program);
    cmd.args(args)
        .current_dir(repo)
        .env("PATH", path_env)
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("NO_COLOR", "1");
    proc::run(cmd, stdin, TIMEOUT, |_| ())
}

fn message(o: &proc::Output) -> AppError {
    let text = if o.stderr.trim().is_empty() { o.stdout.trim() } else { o.stderr.trim() };
    AppError::Git(proc::tail(text, 2000).to_owned())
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

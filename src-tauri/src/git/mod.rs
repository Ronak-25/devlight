//! Git through the `git` CLI (ARCHITECTURE.md §2: respects the user's config, hooks, credential
//! helpers and SSH agent). Every call is argv-only (no shell), uses `--literal-pathspecs` so file
//! names are never pathspec magic, `GIT_TERMINAL_PROMPT=0` so it can never wait for input, a
//! timeout, and its own process group so a timeout also stops ssh / credential helpers.

pub mod account;
pub mod lines;
pub mod message;
pub mod parse;
pub mod repos;

use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::error::{AppError, AppResult};
pub use parse::{Branch, BranchInfo, CommitFile, LogCommit, StatusEntry};

pub const STATUS_TIMEOUT: Duration = Duration::from_secs(30);
pub const LOCAL_TIMEOUT: Duration = Duration::from_secs(60);
/// Push/pull/fetch: network, hooks.
pub const REMOTE_TIMEOUT: Duration = Duration::from_secs(180);
/// Cloning a large repository can take a while; it is cancelled after this.
pub const CLONE_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const MAX_OUTPUT: u64 = 64 * 1024 * 1024;
/// Largest file version returned for the diff view.
pub const MAX_DIFF_FILE_BYTES: usize = 5 * 1024 * 1024;
/// Status entries beyond this are dropped (the UI says so).
pub const MAX_STATUS_ENTRIES: usize = 10_000;

pub struct Output {
    pub code: Option<i32>,
    pub stdout: Vec<u8>,
    pub stderr: String,
}

/// The `git` program and the PATH it runs with.
#[derive(Clone)]
pub struct Git {
    pub program: PathBuf,
    pub path_env: String,
}

impl Git {
    pub fn find(path_env: &str) -> AppResult<Self> {
        let program = crate::shell_env::which("git", path_env)
            .ok_or_else(|| AppError::NotFound("`git` on PATH".into()))?;
        Ok(Self {
            program,
            path_env: path_env.to_string(),
        })
    }

    pub fn run(
        &self,
        cwd: &Path,
        args: &[&str],
        stdin: Option<&[u8]>,
        timeout: Duration,
    ) -> AppResult<Output> {
        let mut cmd = Command::new(&self.program);
        cmd.arg("--literal-pathspecs")
            .args(["-c", "core.quotepath=false", "-c", "color.ui=false"])
            .args(args)
            .current_dir(cwd)
            .env("PATH", &self.path_env)
            .env("GIT_TERMINAL_PROMPT", "0")
            // No ssh passphrase / host-key prompts either: they would wait forever without a TTY.
            .env("SSH_ASKPASS_REQUIRE", "never")
            .env("GCM_INTERACTIVE", "never")
            // No editor can open here: messages Git prepares are taken as they are.
            .env("GIT_EDITOR", "true")
            .env("GIT_MERGE_AUTOEDIT", "no")
            .env_remove("GIT_DIR")
            .env_remove("GIT_WORK_TREE")
            .stdin(if stdin.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
        }
        let mut child = cmd.spawn()?;
        if let (Some(data), Some(mut w)) = (stdin, child.stdin.take()) {
            let data = data.to_vec();
            std::thread::spawn(move || {
                let _ = w.write_all(&data);
            });
        }
        let out = child.stdout.take().map(|s| {
            std::thread::spawn(move || {
                let mut buf = Vec::new();
                let _ = s.take(MAX_OUTPUT).read_to_end(&mut buf);
                buf
            })
        });
        let err = child.stderr.take().map(|s| {
            std::thread::spawn(move || {
                let mut buf = Vec::new();
                let _ = s.take(1024 * 1024).read_to_end(&mut buf);
                String::from_utf8_lossy(&buf).into_owned()
            })
        });
        let deadline = Instant::now() + timeout;
        let status = loop {
            if let Some(s) = child.try_wait()? {
                break s;
            }
            if Instant::now() >= deadline {
                kill_group(child.id());
                let _ = child.kill();
                let _ = child.wait();
                return Err(AppError::Git(format!(
                    "git {} did not finish within {} s and was stopped",
                    args.first().unwrap_or(&""),
                    timeout.as_secs()
                )));
            }
            std::thread::sleep(Duration::from_millis(10));
        };
        Ok(Output {
            code: status.code(),
            stdout: out.and_then(|h| h.join().ok()).unwrap_or_default(),
            stderr: err.and_then(|h| h.join().ok()).unwrap_or_default(),
        })
    }

    /// Runs and turns a non-zero exit into `AppError::Git` with git's message.
    pub fn ok(
        &self,
        cwd: &Path,
        args: &[&str],
        stdin: Option<&[u8]>,
        timeout: Duration,
    ) -> AppResult<Output> {
        let out = self.run(cwd, args, stdin, timeout)?;
        if out.code == Some(0) {
            Ok(out)
        } else {
            Err(AppError::Git(git_message(&out)))
        }
    }
}

fn kill_group(pid: u32) {
    #[cfg(unix)]
    if let Ok(pgid) = libc::pid_t::try_from(pid) {
        if pgid > 1 {
            // SAFETY: plain syscall on the process group created for this git command.
            unsafe { libc::killpg(pgid, libc::SIGKILL) };
        }
    }
}

/// git's error text: stderr (or stdout when stderr is empty), trimmed to a readable size.
pub fn git_message(out: &Output) -> String {
    let mut msg = out.stderr.trim().to_string();
    if msg.is_empty() {
        msg = String::from_utf8_lossy(&out.stdout).trim().to_string();
    }
    if msg.is_empty() {
        msg = format!(
            "git exited with code {}",
            out.code.map_or("?".into(), |c| c.to_string())
        );
    }
    if msg.len() > 4000 {
        let mut cut = 4000;
        while !msg.is_char_boundary(cut) {
            cut -= 1;
        }
        msg.truncate(cut);
        msg.push('…');
    }
    msg
}

/// Repository containing `dir`, or None when it is not in a work tree.
pub fn repo_root(git: &Git, dir: &Path) -> AppResult<Option<PathBuf>> {
    let out = git.run(dir, &["rev-parse", "--show-toplevel"], None, LOCAL_TIMEOUT)?;
    if out.code != Some(0) {
        return Ok(None);
    }
    let top = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if top.is_empty() {
        return Ok(None);
    }
    Ok(Some(
        dunce::canonicalize(&top).unwrap_or_else(|_| PathBuf::from(top)),
    ))
}

/// A path relative to the repository root, as status reports it. Rejects anything that could
/// leave the repository or the workspace.
pub fn checked_rel(repo: &Path, workspace: &Path, rel: &str) -> AppResult<PathBuf> {
    let p = Path::new(rel);
    if rel.is_empty()
        || rel.contains('\0')
        || !p.components().all(|c| matches!(c, Component::Normal(_)))
    {
        return Err(AppError::InvalidPath(rel.to_string()));
    }
    let abs = repo.join(p);
    if !abs.starts_with(workspace) {
        return Err(AppError::PathOutsideWorkspace);
    }
    Ok(abs)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub repo_root: String,
    pub branch: BranchInfo,
    pub entries: Vec<StatusEntry>,
    pub truncated: bool,
    /// An operation in progress: "merge", "rebase", "cherry-pick", "revert".
    pub operation: Option<&'static str>,
    pub elapsed_ms: u64,
}

pub fn status(git: &Git, repo: &Path, workspace: &Path) -> AppResult<Status> {
    let started = Instant::now();
    // Limit to the workspace when it is a sub-folder of the repository.
    let scope = workspace
        .strip_prefix(repo)
        .ok()
        .filter(|r| !r.as_os_str().is_empty())
        .map(|r| r.to_string_lossy().into_owned());
    let mut args = vec![
        "--no-optional-locks",
        "status",
        "--porcelain=v2",
        "-z",
        "--branch",
        "--untracked-files=all",
    ];
    if let Some(s) = scope.as_deref() {
        args.extend(["--", s]);
    }
    let out = git.ok(repo, &args, None, STATUS_TIMEOUT)?;
    let (branch, mut entries) = parse::status_v2(&out.stdout);
    // With every untracked file listed, a folder is a repository of its own: it has its own place
    // in Source Control. Staged here it would become a broken submodule, discarded it would go.
    entries.retain(|e| e.kind != parse::EntryKind::Untracked || !e.path.ends_with('/'));
    let truncated = entries.len() > MAX_STATUS_ENTRIES;
    entries.truncate(MAX_STATUS_ENTRIES);
    let operation = operation(git, repo)?;
    Ok(Status {
        repo_root: repo.to_string_lossy().into_owned(),
        branch,
        entries,
        truncated,
        operation,
        elapsed_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
    })
}

/// The operation in progress, if any.
fn operation(git: &Git, repo: &Path) -> AppResult<Option<&'static str>> {
    let git_dir = git_dir(git, repo)?;
    Ok([
        // First: a rebase stopped at a conflict can have CHERRY_PICK_HEAD as well.
        ("rebase-merge", "rebase"),
        ("rebase-apply", "rebase"),
        ("MERGE_HEAD", "merge"),
        ("CHERRY_PICK_HEAD", "cherry-pick"),
        ("REVERT_HEAD", "revert"),
    ]
    .into_iter()
    .find(|(f, _)| git_dir.join(f).exists())
    .map(|(_, op)| op))
}

/// Continues the operation in progress (with the message Git prepared), or undoes it.
pub fn operation_step(git: &Git, repo: &Path, abort: bool) -> AppResult<()> {
    let op = operation(git, repo)?.ok_or_else(|| AppError::Git("No merge or rebase is in progress.".into()))?;
    let step = if abort { "--abort" } else { "--continue" };
    git.ok(repo, &[op, step], None, REMOTE_TIMEOUT)?;
    Ok(())
}

pub fn git_dir(git: &Git, repo: &Path) -> AppResult<PathBuf> {
    let out = git.ok(
        repo,
        &["rev-parse", "--absolute-git-dir"],
        None,
        LOCAL_TIMEOUT,
    )?;
    Ok(PathBuf::from(String::from_utf8_lossy(&out.stdout).trim()))
}

fn has_head(git: &Git, repo: &Path) -> AppResult<bool> {
    Ok(git
        .run(
            repo,
            &["rev-parse", "--verify", "--quiet", "HEAD"],
            None,
            LOCAL_TIMEOUT,
        )?
        .code
        == Some(0))
}

pub fn stage(git: &Git, repo: &Path, rels: &[String]) -> AppResult<()> {
    let mut args = vec!["add", "-A", "--"];
    args.extend(rels.iter().map(String::as_str));
    git.ok(repo, &args, None, LOCAL_TIMEOUT)?;
    Ok(())
}

pub fn unstage(git: &Git, repo: &Path, rels: &[String]) -> AppResult<()> {
    let mut args: Vec<&str> = if has_head(git, repo)? {
        vec!["restore", "--staged", "--"]
    } else {
        vec!["rm", "--cached", "-r", "-q", "--"]
    };
    args.extend(rels.iter().map(String::as_str));
    git.ok(repo, &args, None, LOCAL_TIMEOUT)?;
    Ok(())
}

/// Discards working-tree changes of tracked files: each goes back to its staged (index) version,
/// as VS Code's "Discard Changes". Staged changes are kept. Untracked files are not touched here.
pub fn discard(git: &Git, repo: &Path, rels: &[String]) -> AppResult<()> {
    if rels.is_empty() {
        return Ok(());
    }
    let mut args = vec!["checkout", "--"];
    args.extend(rels.iter().map(String::as_str));
    git.ok(repo, &args, None, LOCAL_TIMEOUT)?;
    Ok(())
}

/// Saves every change (untracked files included) on the stash and cleans the working tree,
/// as VS Code's "Stash (Include Untracked)". Fails when there is nothing to stash.
pub fn stash(git: &Git, repo: &Path, message: Option<&str>) -> AppResult<()> {
    // `--no-literal-pathspecs`: with literal pathspecs (set for every other command), git's own
    // internal clean step leaves the untracked files in place after stashing them.
    let mut args = vec!["--no-literal-pathspecs", "stash", "push", "--include-untracked"];
    if let Some(m) = message.map(str::trim).filter(|m| !m.is_empty()) {
        args.extend(["--message", m]);
    }
    let before = stash_count(git, repo)?;
    git.ok(repo, &args, None, LOCAL_TIMEOUT)?;
    if stash_count(git, repo)? == before {
        return Err(AppError::Git("There are no changes to stash.".into()));
    }
    Ok(())
}

/// Applies the newest stash and drops it (`git stash pop`).
pub fn stash_pop(git: &Git, repo: &Path) -> AppResult<()> {
    if stash_count(git, repo)? == 0 {
        return Err(AppError::Git("There are no stashes.".into()));
    }
    git.ok(repo, &["--no-literal-pathspecs", "stash", "pop"], None, LOCAL_TIMEOUT)?;
    Ok(())
}

pub fn stash_count(git: &Git, repo: &Path) -> AppResult<usize> {
    let out = git.ok(repo, &["stash", "list"], None, LOCAL_TIMEOUT)?;
    Ok(String::from_utf8_lossy(&out.stdout).lines().count())
}

/// VS Code's "Undo Last Commit": the last commit is removed and its changes are left staged
/// (`git reset --soft HEAD~1`; for the first commit of a repository, HEAD is unborn again).
pub fn undo_last_commit(git: &Git, repo: &Path) -> AppResult<()> {
    if !has_head(git, repo)? {
        return Err(AppError::Git("There is no commit to undo.".into()));
    }
    let has_parent = git
        .run(repo, &["rev-parse", "--verify", "--quiet", "HEAD~1"], None, LOCAL_TIMEOUT)?
        .code
        == Some(0);
    if has_parent {
        git.ok(repo, &["reset", "--soft", "HEAD~1"], None, LOCAL_TIMEOUT)?;
    } else {
        git.ok(repo, &["update-ref", "-d", "HEAD"], None, LOCAL_TIMEOUT)?;
    }
    Ok(())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitResult {
    pub oid: String,
    pub summary: String,
}

pub fn commit(git: &Git, repo: &Path, message: &str, amend: bool) -> AppResult<CommitResult> {
    if message.trim().is_empty() {
        return Err(AppError::Git("Enter a commit message.".into()));
    }
    let mut args = vec!["commit", "--file=-", "--cleanup=strip"];
    if amend {
        args.push("--amend");
    }
    // Hooks run as with the CLI (pre-commit, commit-msg); this is an explicit user action.
    git.ok(repo, &args, Some(message.as_bytes()), REMOTE_TIMEOUT)?;
    let out = git.ok(
        repo,
        &["log", "-1", "--format=%h%x00%s"],
        None,
        LOCAL_TIMEOUT,
    )?;
    let text = String::from_utf8_lossy(&out.stdout).trim_end().to_string();
    let (oid, summary) = text.split_once('\0').unwrap_or((&text, ""));
    Ok(CommitResult {
        oid: oid.into(),
        summary: summary.into(),
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteResult {
    /// git's progress/summary output (stderr), for the UI.
    pub message: String,
}

fn remote_op(git: &Git, repo: &Path, args: &[&str]) -> AppResult<RemoteResult> {
    remote_op_timeout(git, repo, args, REMOTE_TIMEOUT)
}

fn remote_op_timeout(git: &Git, repo: &Path, args: &[&str], timeout: Duration) -> AppResult<RemoteResult> {
    let out = git.run(repo, args, None, timeout)?;
    if out.code == Some(0) {
        let mut message = format!(
            "{}\n{}",
            String::from_utf8_lossy(&out.stdout).trim(),
            out.stderr.trim()
        )
        .trim()
        .to_string();
        if message.is_empty() {
            message = "Done.".into();
        }
        return Ok(RemoteResult { message });
    }
    let msg = git_message(&out);
    let lower = msg.to_lowercase();
    let auth = [
        "terminal prompts disabled",
        "authentication failed",
        "could not read username",
        "permission denied",
        "host key verification failed",
        "passphrase",
    ];
    if auth.iter().any(|a| lower.contains(a)) {
        return Err(AppError::Git(format!(
            "{msg}\n\nGit needs credentials that DevLite cannot ask for. Run `git {}` once in the terminal to sign in (or set up a credential helper / SSH agent), then try again.",
            args.iter().find(|a| !a.starts_with('-') && !a.contains('=')).unwrap_or(&"")
        )));
    }
    Err(AppError::Git(msg))
}

pub fn push(git: &Git, repo: &Path, branch: &BranchInfo) -> AppResult<RemoteResult> {
    if branch.upstream.is_some() {
        return remote_op(git, repo, &["push"]);
    }
    let head = branch
        .head
        .as_deref()
        .ok_or_else(|| AppError::Git("Not on a branch (detached HEAD).".into()))?;
    let remotes = remotes(git, repo)?;
    let remote = if remotes.iter().any(|r| r == "origin") {
        "origin".to_string()
    } else {
        match remotes.as_slice() {
            [only] => only.clone(),
            [] => return Err(AppError::Git("This repository has no remote. Add one with `git remote add origin <url>`.".into())),
            _ => return Err(AppError::Git("Several remotes and no upstream: run `git push -u <remote> <branch>` in the terminal.".into())),
        }
    };
    remote_op(git, repo, &["push", "--set-upstream", &remote, head])
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PullMode {
    Merge,
    Rebase,
}

/// With no `mode` the user's own settings decide; without any, git refuses when both sides have
/// new commits, and its message says so.
pub fn pull(git: &Git, repo: &Path, mode: Option<PullMode>) -> AppResult<RemoteResult> {
    match mode {
        None => remote_op(git, repo, &["pull"]),
        Some(PullMode::Merge) => remote_op(git, repo, &["pull", "--no-rebase", "--no-edit"]),
        Some(PullMode::Rebase) => remote_op(git, repo, &["pull", "--rebase"]),
    }
}

pub fn fetch(git: &Git, repo: &Path) -> AppResult<RemoteResult> {
    remote_op(git, repo, &["fetch", "--prune"])
}

pub fn remotes(git: &Git, repo: &Path) -> AppResult<Vec<String>> {
    let out = git.ok(repo, &["remote"], None, LOCAL_TIMEOUT)?;
    Ok(String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(str::to_string)
        .filter(|s| !s.is_empty())
        .collect())
}

pub fn branches(git: &Git, repo: &Path) -> AppResult<Vec<Branch>> {
    let out = git.ok(
        repo,
        &[
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(refname)%00%(objectname:short)%00%(upstream:short)%00%(HEAD)%00%(committerdate:unix)",
            "refs/heads",
            "refs/remotes",
        ],
        None,
        LOCAL_TIMEOUT,
    )?;
    Ok(parse::branches(&String::from_utf8_lossy(&out.stdout)))
}

/// Branch names go through `git check-ref-format --branch`; a leading `-` is refused so a name
/// can never be read as an option.
fn check_branch_name(git: &Git, repo: &Path, name: &str) -> AppResult<()> {
    if name.is_empty() || name.starts_with('-') || name.chars().any(char::is_control) {
        return Err(AppError::Git(format!("Invalid branch name: {name}")));
    }
    let out = git.run(
        repo,
        &["check-ref-format", "--branch", name],
        None,
        LOCAL_TIMEOUT,
    )?;
    if out.code != Some(0) {
        return Err(AppError::Git(format!("Invalid branch name: {name}")));
    }
    Ok(())
}

/// Switches to a local branch, or creates a tracking branch for a remote one (`origin/x` → `x`).
/// What to do with local changes that would block a branch switch (VS Code's choices).
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CheckoutMode {
    /// Stash the changes (untracked included), then switch. The stash is kept.
    Stash,
    /// Stash, switch, then pop the stash on the new branch.
    Migrate,
    /// Switch and throw the local changes away.
    Force,
}

/// Switches to branch `name` (a remote one gets a local tracking branch). With no `mode`,
/// git refuses when local changes would be overwritten, and its message says so.
pub fn checkout(git: &Git, repo: &Path, name: &str, remote: bool, mode: Option<CheckoutMode>) -> AppResult<()> {
    check_branch_name(git, repo, name)?;
    let target = format!("refs/remotes/{name}");
    let mut args = vec!["switch"];
    if mode == Some(CheckoutMode::Force) {
        args.push("--discard-changes");
    }
    if remote {
        args.extend(["--track", &target]);
    } else {
        args.push(name);
    }
    let stashed = match mode {
        Some(CheckoutMode::Stash | CheckoutMode::Migrate) => {
            let before = stash_count(git, repo)?;
            let msg = format!("Stashed before switching to {name}");
            git.ok(
                repo,
                &["--no-literal-pathspecs", "stash", "push", "--include-untracked", "--message", &msg],
                None,
                LOCAL_TIMEOUT,
            )?;
            stash_count(git, repo)? > before
        }
        _ => false,
    };
    if let Err(e) = git.ok(repo, &args, None, LOCAL_TIMEOUT) {
        // Put the changes back where they were.
        if stashed {
            let _ = git.ok(repo, &["--no-literal-pathspecs", "stash", "pop"], None, LOCAL_TIMEOUT);
        }
        return Err(e);
    }
    if stashed && mode == Some(CheckoutMode::Migrate) {
        if let Err(e) = git.ok(repo, &["--no-literal-pathspecs", "stash", "pop"], None, LOCAL_TIMEOUT) {
            return Err(AppError::Git(format!(
                "Switched branch, but your changes conflict with it. Resolve the conflicts; the changes are also kept in the stash. ({e})"
            )));
        }
    }
    Ok(())
}

/// Creates branch `name` and switches to it, from the current commit or from `start` (a local or
/// remote branch, or a tag). Starting from a remote branch also tracks it, as in VS Code.
pub fn create_branch(git: &Git, repo: &Path, name: &str, start: Option<&str>) -> AppResult<()> {
    check_branch_name(git, repo, name)?;
    let mut args = vec!["switch", "-c", name];
    if let Some(s) = start {
        check_start_point(git, repo, s)?;
        args.push(s);
    }
    git.ok(repo, &args, None, LOCAL_TIMEOUT)?;
    Ok(())
}

/// A start point must name an existing commit and can never be read as an option.
fn check_start_point(git: &Git, repo: &Path, start: &str) -> AppResult<()> {
    if start.is_empty() || start.starts_with('-') || start.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(AppError::Git(format!("Invalid starting point: {start}")));
    }
    let spec = format!("{start}^{{commit}}");
    let out = git.run(repo, &["rev-parse", "--verify", "--quiet", "--end-of-options", &spec], None, LOCAL_TIMEOUT)?;
    if out.code == Some(0) {
        Ok(())
    } else {
        Err(AppError::Git(format!("\"{start}\" is not a branch, tag or commit in this repository.")))
    }
}

/// Tag names, newest first (Create Branch From… lists them after the branches).
pub fn tags(git: &Git, repo: &Path) -> AppResult<Vec<String>> {
    let out = git.ok(
        repo,
        &["for-each-ref", "--sort=-creatordate", "--format=%(refname:short)", "refs/tags"],
        None,
        LOCAL_TIMEOUT,
    )?;
    Ok(String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter(|l| !l.is_empty())
        .map(str::to_owned)
        .collect())
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum DiffSide {
    /// File does not exist on this side.
    Missing,
    Text(String),
    Binary,
    TooLarge,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffContents {
    pub original: DiffSide,
    pub modified: DiffSide,
    pub original_label: String,
    pub modified_label: String,
}

fn side_from_bytes(bytes: Vec<u8>) -> DiffSide {
    if bytes.len() > MAX_DIFF_FILE_BYTES {
        return DiffSide::TooLarge;
    }
    if bytes[..bytes.len().min(8000)].contains(&0) {
        return DiffSide::Binary;
    }
    match String::from_utf8(bytes) {
        Ok(s) => DiffSide::Text(s),
        Err(_) => DiffSide::Binary,
    }
}

fn object(git: &Git, repo: &Path, spec: &str) -> AppResult<DiffSide> {
    // `cat-file -s` first so a huge blob is never read into memory.
    let size = git.run(repo, &["cat-file", "-s", spec], None, LOCAL_TIMEOUT)?;
    if size.code != Some(0) {
        return Ok(DiffSide::Missing);
    }
    let n: usize = String::from_utf8_lossy(&size.stdout)
        .trim()
        .parse()
        .unwrap_or(usize::MAX);
    if n > MAX_DIFF_FILE_BYTES {
        return Ok(DiffSide::TooLarge);
    }
    let out = git.ok(repo, &["cat-file", "blob", spec], None, LOCAL_TIMEOUT)?;
    Ok(side_from_bytes(out.stdout))
}

fn worktree(abs: &Path) -> AppResult<DiffSide> {
    match std::fs::metadata(abs) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(DiffSide::Missing),
        Err(e) => Err(e.into()),
        Ok(m) if m.len() > MAX_DIFF_FILE_BYTES as u64 => Ok(DiffSide::TooLarge),
        Ok(_) => Ok(side_from_bytes(std::fs::read(abs)?)),
    }
}

/// `staged`: HEAD ↔ index. Otherwise index ↔ working tree (for a conflict: ours ↔ working tree).
pub fn diff_contents(
    git: &Git,
    repo: &Path,
    abs: &Path,
    rel: &str,
    orig_rel: Option<&str>,
    staged: bool,
    conflicted: bool,
) -> AppResult<DiffContents> {
    let git_rel = rel.replace('\\', "/");
    let git_orig = orig_rel.map_or_else(|| git_rel.clone(), |o| o.replace('\\', "/"));
    if staged {
        Ok(DiffContents {
            original: object(git, repo, &format!("HEAD:{git_orig}"))?,
            modified: object(git, repo, &format!(":0:{git_rel}"))?,
            original_label: "HEAD".into(),
            modified_label: "Staged".into(),
        })
    } else if conflicted {
        Ok(DiffContents {
            original: object(git, repo, &format!(":2:{git_rel}"))?,
            modified: worktree(abs)?,
            original_label: "Ours".into(),
            modified_label: "Working tree (with conflict markers)".into(),
        })
    } else {
        // Untracked files have no index entry: compare with nothing.
        Ok(DiffContents {
            original: object(git, repo, &format!(":0:{git_rel}"))?,
            modified: worktree(abs)?,
            original_label: "Index".into(),
            modified_label: "Working tree".into(),
        })
    }
}

// ---- history (Git Graph) ------------------------------------------------------------------------

/// Most commits one `log` call returns.
pub const MAX_LOG_PAGE: u32 = 1000;
/// Files listed for one commit.
pub const MAX_COMMIT_FILES: usize = 2000;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Log {
    pub commits: Vec<LogCommit>,
    /// More commits follow this page.
    pub has_more: bool,
}

/// One page of the history of every branch, remote branch and tag, newest first, parents always
/// after their children (`--date-order`). Read-only.
pub fn log(git: &Git, repo: &Path, skip: u32, limit: u32) -> AppResult<Log> {
    let limit = limit.clamp(1, MAX_LOG_PAGE);
    let max = format!("--max-count={}", limit + 1);
    let skip = format!("--skip={skip}");
    // HEAD may be detached; before the first commit it does not resolve, and there is no history.
    let has_head = git
        .run(repo, &["rev-parse", "--verify", "--quiet", "HEAD"], None, LOCAL_TIMEOUT)?
        .code
        == Some(0);
    let mut args = vec![
        "-c",
        "log.showSignature=false",
        "log",
        "--date-order",
        "--decorate=full",
        "--no-color",
        parse::LOG_FORMAT,
        &max,
        &skip,
        "--branches",
        "--remotes",
        "--tags",
    ];
    if has_head {
        args.push("HEAD");
    }
    let out = git.run(repo, &args, None, LOCAL_TIMEOUT)?;
    if out.code != Some(0) {
        // No refs at all yet: an empty history, not an error.
        if !has_head {
            return Ok(Log { commits: Vec::new(), has_more: false });
        }
        return Err(AppError::Git(git_message(&out)));
    }
    let mut commits = parse::log(&String::from_utf8_lossy(&out.stdout));
    let has_more = commits.len() > limit as usize;
    commits.truncate(limit as usize);
    Ok(Log { commits, has_more })
}

/// Commits found by what their message or author says, or by the start of their id; newest first.
pub fn search_log(git: &Git, repo: &Path, words: &str, limit: u32) -> AppResult<Log> {
    let words = words.trim();
    if words.is_empty() || words.len() > 200 || words.contains(['\0', '\n']) {
        return Ok(Log { commits: Vec::new(), has_more: false });
    }
    let limit = limit.clamp(1, MAX_LOG_PAGE) as usize;
    let max = format!("--max-count={}", limit + 1);
    let find = |extra: &[&str]| -> AppResult<Vec<LogCommit>> {
        let mut args = vec!["-c", "log.showSignature=false", "log", "--decorate=full", "--no-color", parse::LOG_FORMAT, &max];
        args.extend(extra);
        let out = git.run(repo, &args, None, LOCAL_TIMEOUT)?;
        Ok(if out.code == Some(0) { parse::log(&String::from_utf8_lossy(&out.stdout)) } else { Vec::new() })
    };
    let everywhere = ["--branches", "--remotes", "--tags", "--fixed-strings", "--regexp-ignore-case"];
    let with = |flag: String| find(&[&everywhere[..], &[flag.as_str()]].concat());
    let mut commits = with(format!("--grep={words}"))?;
    commits.extend(with(format!("--author={words}"))?);
    if (4..=40).contains(&words.len()) && words.bytes().all(|b| b.is_ascii_hexdigit()) {
        commits.extend(find(&["--no-walk", words, "--"])?);
    }
    commits.sort_by(|a, b| b.time.cmp(&a.time).then_with(|| a.hash.cmp(&b.hash)));
    commits.dedup_by(|a, b| a.hash == b.hash);
    let has_more = commits.len() > limit;
    commits.truncate(limit);
    Ok(Log { commits, has_more })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitDetails {
    pub hash: String,
    pub parents: Vec<String>,
    pub author: String,
    pub author_email: String,
    pub author_time: i64,
    pub committer: String,
    pub commit_time: i64,
    pub message: String,
    /// Compared with the first parent (or the empty tree for a root commit).
    pub files: Vec<CommitFile>,
    pub truncated: bool,
}

/// A full object id or an abbreviation of one: hex only, so it can never be read as an option.
pub fn check_hash(hash: &str) -> AppResult<()> {
    if (4..=64).contains(&hash.len()) && hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(())
    } else {
        Err(AppError::Git(format!("Invalid commit id: {hash}")))
    }
}

pub fn commit_details(git: &Git, repo: &Path, hash: &str) -> AppResult<CommitDetails> {
    check_hash(hash)?;
    let spec = format!("{hash}^{{commit}}");
    let out = git.ok(
        repo,
        &[
            "-c",
            "log.showSignature=false",
            "show",
            "--no-patch",
            "--no-color",
            "--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%cn%x1f%ct%x1f%B",
            &spec,
        ],
        None,
        LOCAL_TIMEOUT,
    )?;
    let text = String::from_utf8_lossy(&out.stdout);
    let f: Vec<&str> = text.splitn(8, '\x1f').collect();
    let [full, parents, author, email, at, committer, ct, message] = f.as_slice() else {
        return Err(AppError::Git(format!("Could not read commit {hash}")));
    };
    let parents: Vec<String> = parents.split_whitespace().map(str::to_string).collect();
    let full = full.trim().to_string();
    let diff = match parents.first() {
        Some(p) => git.ok(
            repo,
            &["diff-tree", "-r", "-z", "-M", "--name-status", "--no-commit-id", p, &full],
            None,
            LOCAL_TIMEOUT,
        )?,
        None => git.ok(
            repo,
            &["diff-tree", "-r", "-z", "-M", "--name-status", "--no-commit-id", "--root", &full],
            None,
            LOCAL_TIMEOUT,
        )?,
    };
    let mut files = parse::name_status_z(&diff.stdout);
    let truncated = files.len() > MAX_COMMIT_FILES;
    files.truncate(MAX_COMMIT_FILES);
    Ok(CommitDetails {
        hash: full,
        parents,
        author: (*author).into(),
        author_email: (*email).into(),
        author_time: at.trim().parse().unwrap_or(0),
        committer: (*committer).into(),
        commit_time: ct.trim().parse().unwrap_or(0),
        message: message.trim_end().into(),
        files,
        truncated,
    })
}

/// Checks a repository address typed by the user: http(s), ssh, git or scp-style (`user@host:path`).
/// Local paths, `ext::` and other transports are refused, as is anything that could read as an option.
pub fn check_clone_url(url: &str) -> AppResult<()> {
    let url = url.trim();
    let bad = || {
        AppError::InvalidPath(
            "Enter a repository URL such as https://github.com/owner/repo.git or git@github.com:owner/repo.git.".into(),
        )
    };
    if url.is_empty() || url.starts_with('-') || url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(bad());
    }
    let lower = url.to_ascii_lowercase();
    let scheme_ok = ["https://", "http://", "ssh://", "git://"]
        .iter()
        .any(|s| lower.starts_with(s));
    // scp-like: user@host:path (no scheme, a colon before any slash).
    let scp_ok = !lower.contains("://")
        && url
            .split_once(':')
            .is_some_and(|(host, path)| host.contains('@') && !host.contains('/') && !path.is_empty());
    if scheme_ok || scp_ok {
        Ok(())
    } else {
        Err(bad())
    }
}

/// Folder name `git clone` would use: the last path part without `.git`.
pub fn clone_folder_name(url: &str) -> Option<String> {
    let trimmed = url.trim().trim_end_matches('/');
    let last = trimmed.rsplit(['/', ':']).next()?;
    let name = last.strip_suffix(".git").unwrap_or(last);
    let ok = !name.is_empty() && name != "." && name != ".." && !name.starts_with('-') && !name.contains('\\');
    ok.then(|| name.to_owned())
}

/// Clones `url` into `parent/<name>` and returns that folder. The folder must not exist yet.
pub fn clone(git: &Git, parent: &Path, url: &str) -> AppResult<PathBuf> {
    check_clone_url(url)?;
    let url = url.trim();
    let name = clone_folder_name(url)
        .ok_or_else(|| AppError::InvalidPath("Cannot tell the folder name from this URL.".into()))?;
    let target = parent.join(&name);
    if target.exists() {
        return Err(AppError::Git(format!(
            "A folder named \"{name}\" already exists in {}. Choose another location.",
            parent.display()
        )));
    }
    // `--` so the URL and folder are never read as options; the ext transport stays off.
    remote_op_timeout(
        git,
        parent,
        &["-c", "protocol.ext.allow=never", "clone", "--", url, &name],
        CLONE_TIMEOUT,
    )?;
    Ok(target)
}

#[cfg(all(test, unix))]
mod tests;

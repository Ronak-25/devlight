//! Source-control commands. Paths come from the WebView as repository-relative paths (as status
//! reported them) and are checked to stay inside the repository and the workspace. Nothing runs
//! without a user action except `git_status` (read-only, `--no-optional-locks`).

use std::path::PathBuf;

use serde::Serialize;

use super::blocking;
use crate::error::{AppError, AppResult};
use crate::git::account::{self, RepoAccount};
use crate::git::{self, Branch, CommitDetails, CommitResult, DiffContents, Git, Log, RemoteResult, Status};
use crate::github::{self, Account};
use crate::shell_env::login_path;
use crate::state::{Workspace, Ws};

struct Ctx {
    git: Git,
    repo: PathBuf,
    workspace: PathBuf,
}

/// `repo`: one of the project's repositories (`git_repos`), or the one its folder is in.
fn ctx(ws: &Workspace, repo: Option<&str>) -> AppResult<Ctx> {
    let workspace = ws.roots()?.primary()?.to_path_buf();
    let git = Git::find(&login_path().path)?;
    let repo = git::repos::resolve(&git, &workspace, repo)?
        .ok_or_else(|| AppError::Git("This folder is not in a Git repository.".into()))?;
    Ok(Ctx {
        git,
        repo,
        workspace,
    })
}

/// The folder of one of the project's repositories.
pub(super) fn repo_dir(ws: &Workspace, repo: Option<&str>) -> AppResult<PathBuf> {
    Ok(ctx(ws, repo)?.repo)
}

/// Subjects of recent commits, and the changes a commit would hold now.
#[cfg(feature = "ai")]
pub(super) fn changes_for_message(ws: &Workspace, repo: Option<&str>) -> AppResult<(String, String)> {
    let c = ctx(ws, repo)?;
    git::message::changes(&c.git, &c.repo, &c.workspace)
}

fn checked(c: &Ctx, rels: &[String]) -> AppResult<()> {
    if rels.is_empty() {
        return Err(AppError::InvalidPath("no files".into()));
    }
    for r in rels {
        git::checked_rel(&c.repo, &c.workspace, r)?;
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum GitState {
    /// `git` is not on the login PATH.
    NoGit,
    /// The workspace is not inside a work tree.
    NoRepo,
    Repo {
        status: Status,
    },
}

/// The project's repositories. None: `git` is not on the login PATH.
#[tauri::command]
pub async fn git_repos(ws: Ws) -> AppResult<Option<Vec<git::repos::Repo>>> {
    blocking(move || {
        let workspace = ws.roots()?.primary()?.to_path_buf();
        match Git::find(&login_path().path) {
            Ok(git) => git::repos::list(&git, &workspace).map(Some),
            Err(_) => Ok(None),
        }
    })
    .await
}

#[tauri::command]
pub async fn git_status(repo: Option<String>, ws: Ws) -> AppResult<GitState> {
    blocking(move || {
        let workspace = ws.roots()?.primary()?.to_path_buf();
        let Ok(git) = Git::find(&login_path().path) else {
            return Ok(GitState::NoGit);
        };
        let Some(repo) = git::repos::resolve(&git, &workspace, repo.as_deref())? else {
            return Ok(GitState::NoRepo);
        };
        Ok(GitState::Repo {
            status: git::status(&git, &repo, &workspace)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn git_stage(paths: Vec<String>, repo: Option<String>, ws: Ws) -> AppResult<()> {
    blocking(move || {
        let c = ctx(&ws, repo.as_deref())?;
        checked(&c, &paths)?;
        git::stage(&c.git, &c.repo, &paths)
    })
    .await
}

#[tauri::command]
pub async fn git_unstage(paths: Vec<String>, repo: Option<String>, ws: Ws) -> AppResult<()> {
    blocking(move || {
        let c = ctx(&ws, repo.as_deref())?;
        checked(&c, &paths)?;
        git::unstage(&c.git, &c.repo, &paths)
    })
    .await
}

#[tauri::command]
pub async fn git_discard(paths: Vec<String>, repo: Option<String>, ws: Ws) -> AppResult<()> {
    blocking(move || {
        let c = ctx(&ws, repo.as_deref())?;
        checked(&c, &paths)?;
        git::discard(&c.git, &c.repo, &paths)
    })
    .await
}

#[tauri::command]
pub async fn git_stash(message: Option<String>, repo: Option<String>, ws: Ws) -> AppResult<()> {
    blocking(move || {
        let c = ctx(&ws, repo.as_deref())?;
        git::stash(&c.git, &c.repo, message.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn git_stash_pop(repo: Option<String>, ws: Ws) -> AppResult<()> {
    blocking(move || {
        let c = ctx(&ws, repo.as_deref())?;
        git::stash_pop(&c.git, &c.repo)
    })
    .await
}

#[tauri::command]
pub async fn git_stash_count(repo: Option<String>, ws: Ws) -> AppResult<usize> {
    blocking(move || {
        let c = ctx(&ws, repo.as_deref())?;
        git::stash_count(&c.git, &c.repo)
    })
    .await
}

#[tauri::command]
pub async fn git_undo_last_commit(repo: Option<String>, ws: Ws) -> AppResult<()> {
    blocking(move || {
        let c = ctx(&ws, repo.as_deref())?;
        git::undo_last_commit(&c.git, &c.repo)
    })
    .await
}

#[tauri::command]
pub async fn git_commit(message: String, amend: bool, repo: Option<String>, ws: Ws) -> AppResult<CommitResult> {
    blocking(move || {
        let c = ctx(&ws, repo.as_deref())?;
        git::commit(&c.git, &c.repo, &message, amend)
    })
    .await
}

#[tauri::command]
pub async fn git_push(repo: Option<String>, ws: Ws) -> AppResult<RemoteResult> {
    blocking(move || {
        let c = ctx(&ws, repo.as_deref())?;
        let st = git::status(&c.git, &c.repo, &c.workspace)?;
        git::push(&c.git, &c.repo, &st.branch)
    })
    .await
}

#[tauri::command]
/// `mode`: how to bring together a branch and its remote when both have new commits.
pub async fn git_pull(mode: Option<git::PullMode>, repo: Option<String>, ws: Ws) -> AppResult<RemoteResult> {
    blocking(move || {
        let c = ctx(&ws, repo.as_deref())?;
        git::pull(&c.git, &c.repo, mode)
    })
    .await
}

/// Continues or aborts the merge, rebase, cherry-pick or revert in progress.
#[tauri::command]
pub async fn git_operation(abort: bool, repo: Option<String>, ws: Ws) -> AppResult<()> {
    blocking(move || {
        let c = ctx(&ws, repo.as_deref())?;
        git::operation_step(&c.git, &c.repo, abort)
    })
    .await
}

#[tauri::command]
pub async fn git_fetch(repo: Option<String>, ws: Ws) -> AppResult<RemoteResult> {
    blocking(move || {
        let c = ctx(&ws, repo.as_deref())?;
        git::fetch(&c.git, &c.repo)
    })
    .await
}

#[tauri::command]
pub async fn git_branches(repo: Option<String>, ws: Ws) -> AppResult<Vec<Branch>> {
    blocking(move || {
        let c = ctx(&ws, repo.as_deref())?;
        git::branches(&c.git, &c.repo)
    })
    .await
}

#[tauri::command]
/// `mode`: what to do with local changes that block the switch (stash, migrate or force).
pub async fn git_checkout(name: String, remote: bool, mode: Option<git::CheckoutMode>, repo: Option<String>, ws: Ws) -> AppResult<()> {
    blocking(move || {
        let c = ctx(&ws, repo.as_deref())?;
        git::checkout(&c.git, &c.repo, &name, remote, mode)
    })
    .await
}

#[tauri::command]
/// `from`: create from this branch or tag instead of the current commit (Create Branch From…).
pub async fn git_create_branch(name: String, from: Option<String>, repo: Option<String>, ws: Ws) -> AppResult<()> {
    blocking(move || {
        let c = ctx(&ws, repo.as_deref())?;
        git::create_branch(&c.git, &c.repo, &name, from.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn git_tags(repo: Option<String>, ws: Ws) -> AppResult<Vec<String>> {
    blocking(move || {
        let c = ctx(&ws, repo.as_deref())?;
        git::tags(&c.git, &c.repo)
    })
    .await
}

#[tauri::command]
pub async fn git_diff(
    path: String,
    orig_path: Option<String>,
    staged: bool,
    conflicted: bool,
    repo: Option<String>,
    ws: Ws,
) -> AppResult<DiffContents> {
    blocking(move || {
        let c = ctx(&ws, repo.as_deref())?;
        let abs = git::checked_rel(&c.repo, &c.workspace, &path)?;
        if let Some(o) = &orig_path {
            // The old name of a rename may be outside the workspace sub-folder; it is only read
            // from git's object store, never from disk.
            git::checked_rel(&c.repo, &c.repo, o)?;
        }
        git::diff_contents(
            &c.git,
            &c.repo,
            &abs,
            &path,
            orig_path.as_deref(),
            staged,
            conflicted,
        )
    })
    .await
}

/// History for the Git Graph view (read-only).
#[tauri::command]
pub async fn git_log(skip: u32, limit: u32, repo: Option<String>, ws: Ws) -> AppResult<Log> {
    blocking(move || {
        let c = ctx(&ws, repo.as_deref())?;
        git::log(&c.git, &c.repo, skip, limit)
    })
    .await
}

/// Message and changed files of one commit (read-only).
#[tauri::command]
pub async fn git_commit_details(hash: String, repo: Option<String>, ws: Ws) -> AppResult<CommitDetails> {
    blocking(move || {
        let c = ctx(&ws, repo.as_deref())?;
        git::commit_details(&c.git, &c.repo, &hash)
    })
    .await
}

/// Stages one changed block of a file, or takes it back out (`staged`). The file is not written.
#[tauri::command]
pub async fn git_apply_block(
    path: String,
    orig_path: Option<String>,
    staged: bool,
    block: git::lines::Block,
    repo: Option<String>,
    ws: Ws,
) -> AppResult<()> {
    blocking(move || {
        let c = ctx(&ws, repo.as_deref())?;
        git::checked_rel(&c.repo, &c.workspace, &path)?;
        if let Some(o) = &orig_path {
            git::checked_rel(&c.repo, &c.repo, o)?;
        }
        git::lines::apply_block(&c.git, &c.repo, &path, orig_path.as_deref(), staged, &block)
    })
    .await
}

/// The staged text of a file (read-only); `known` is the version the editor already has.
#[tauri::command]
pub async fn git_base(path: String, known: Option<String>, repo: Option<String>, ws: Ws) -> AppResult<git::lines::Base> {
    blocking(move || {
        let c = ctx(&ws, repo.as_deref())?;
        git::checked_rel(&c.repo, &c.workspace, &path)?;
        git::lines::base(&c.git, &c.repo, &path, known.as_deref())
    })
    .await
}

/// The commits that changed one file (read-only).
#[tauri::command]
pub async fn git_file_log(path: String, skip: u32, limit: u32, repo: Option<String>, ws: Ws) -> AppResult<git::lines::FileLog> {
    blocking(move || {
        let c = ctx(&ws, repo.as_deref())?;
        git::checked_rel(&c.repo, &c.workspace, &path)?;
        git::lines::file_log(&c.git, &c.repo, &path, skip, limit)
    })
    .await
}

/// What one commit changed in one file (read-only, from Git's objects).
#[tauri::command]
pub async fn git_commit_diff(hash: String, path: String, orig_path: Option<String>, repo: Option<String>, ws: Ws) -> AppResult<DiffContents> {
    blocking(move || {
        let c = ctx(&ws, repo.as_deref())?;
        for p in std::iter::once(&path).chain(&orig_path) {
            git::checked_rel(&c.repo, &c.repo, p)?;
        }
        git::lines::commit_diff(&c.git, &c.repo, &hash, &path, orig_path.as_deref())
    })
    .await
}

/// Who last changed one line (read-only).
#[tauri::command]
pub async fn git_blame_line(path: String, line: u32, text: Option<String>, repo: Option<String>, ws: Ws) -> AppResult<Option<git::lines::LineAuthor>> {
    blocking(move || {
        let c = ctx(&ws, repo.as_deref())?;
        git::checked_rel(&c.repo, &c.workspace, &path)?;
        git::lines::blame_line(&c.git, &c.repo, &path, line, text.as_deref())
    })
    .await
}

/// Who last changed each line of a file (read-only).
#[tauri::command]
pub async fn git_blame_file(path: String, text: Option<String>, repo: Option<String>, ws: Ws) -> AppResult<Option<git::lines::FileAuthors>> {
    blocking(move || {
        let c = ctx(&ws, repo.as_deref())?;
        git::checked_rel(&c.repo, &c.workspace, &path)?;
        git::lines::blame_file(&c.git, &c.repo, &path, text.as_deref())
    })
    .await
}

/// Commits by message, author or id (read-only).
#[tauri::command]
pub async fn git_search_log(words: String, limit: u32, repo: Option<String>, ws: Ws) -> AppResult<Log> {
    blocking(move || {
        let c = ctx(&ws, repo.as_deref())?;
        git::search_log(&c.git, &c.repo, &words, limit)
    })
    .await
}

/// The GitHub account and the name this repository uses. Reads Git's settings only.
#[tauri::command]
pub async fn git_account(repo: Option<String>, ws: Ws) -> AppResult<RepoAccount> {
    blocking(move || {
        let c = ctx(&ws, repo.as_deref())?;
        account::read(&c.git, &c.repo)
    })
    .await
}

/// The accounts signed in with `gh`, and whether each may push to this repository.
#[tauri::command]
pub async fn github_accounts(repo: Option<String>, ws: Ws) -> AppResult<Option<Vec<Account>>> {
    blocking(move || {
        let c = ctx(&ws, repo.as_deref())?;
        let now = account::read(&c.git, &c.repo)?;
        github::accounts(&c.repo, &c.git.path_env, now.github.as_deref())
    })
    .await
}

/// Which account this repository pushes and pulls with. None: this computer's own choice.
#[tauri::command]
pub async fn git_account_choose(login: Option<String>, repo: Option<String>, ws: Ws) -> AppResult<RepoAccount> {
    blocking(move || {
        let c = ctx(&ws, repo.as_deref())?;
        let gh = crate::shell_env::which("gh", &c.git.path_env);
        account::choose(&c.git, &c.repo, gh.as_deref(), login.as_deref())?;
        account::read(&c.git, &c.repo)
    })
    .await
}

/// Who commits in this repository are by. Without a name: as everywhere on this computer.
#[tauri::command]
pub async fn git_identity(name: Option<String>, email: Option<String>, repo: Option<String>, ws: Ws) -> AppResult<RepoAccount> {
    blocking(move || {
        let c = ctx(&ws, repo.as_deref())?;
        account::identify(&c.git, &c.repo, name.as_deref().zip(email.as_deref()))?;
        account::read(&c.git, &c.repo)
    })
    .await
}

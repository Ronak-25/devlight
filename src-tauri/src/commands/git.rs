//! Source-control commands. Paths come from the WebView as repository-relative paths (as status
//! reported them) and are checked to stay inside the repository and the workspace. Nothing runs
//! without a user action except `git_status` (read-only, `--no-optional-locks`).

use std::path::PathBuf;

use serde::Serialize;

use super::blocking;
use crate::error::{AppError, AppResult};
use crate::git::{self, Branch, CommitDetails, CommitResult, DiffContents, Git, Log, RemoteResult, Status};
use crate::shell_env::login_path;
use crate::state::{Workspace, Ws};

struct Ctx {
    git: Git,
    repo: PathBuf,
    workspace: PathBuf,
}

fn ctx(ws: &Workspace) -> AppResult<Ctx> {
    let workspace = ws.roots()?.primary()?.to_path_buf();
    let git = Git::find(&login_path().path)?;
    let repo = git::repo_root(&git, &workspace)?
        .ok_or_else(|| AppError::Git("This folder is not in a Git repository.".into()))?;
    Ok(Ctx {
        git,
        repo,
        workspace,
    })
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

#[tauri::command]
pub async fn git_status(ws: Ws) -> AppResult<GitState> {
    blocking(move || {
        let workspace = ws.roots()?.primary()?.to_path_buf();
        let Ok(git) = Git::find(&login_path().path) else {
            return Ok(GitState::NoGit);
        };
        let Some(repo) = git::repo_root(&git, &workspace)? else {
            return Ok(GitState::NoRepo);
        };
        Ok(GitState::Repo {
            status: git::status(&git, &repo, &workspace)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn git_stage(paths: Vec<String>, ws: Ws) -> AppResult<()> {
    blocking(move || {
        let c = ctx(&ws)?;
        checked(&c, &paths)?;
        git::stage(&c.git, &c.repo, &paths)
    })
    .await
}

#[tauri::command]
pub async fn git_unstage(paths: Vec<String>, ws: Ws) -> AppResult<()> {
    blocking(move || {
        let c = ctx(&ws)?;
        checked(&c, &paths)?;
        git::unstage(&c.git, &c.repo, &paths)
    })
    .await
}

#[tauri::command]
pub async fn git_discard(paths: Vec<String>, ws: Ws) -> AppResult<()> {
    blocking(move || {
        let c = ctx(&ws)?;
        checked(&c, &paths)?;
        git::discard(&c.git, &c.repo, &paths)
    })
    .await
}

#[tauri::command]
pub async fn git_stash(message: Option<String>, ws: Ws) -> AppResult<()> {
    blocking(move || {
        let c = ctx(&ws)?;
        git::stash(&c.git, &c.repo, message.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn git_stash_pop(ws: Ws) -> AppResult<()> {
    blocking(move || {
        let c = ctx(&ws)?;
        git::stash_pop(&c.git, &c.repo)
    })
    .await
}

#[tauri::command]
pub async fn git_stash_count(ws: Ws) -> AppResult<usize> {
    blocking(move || {
        let c = ctx(&ws)?;
        git::stash_count(&c.git, &c.repo)
    })
    .await
}

#[tauri::command]
pub async fn git_undo_last_commit(ws: Ws) -> AppResult<()> {
    blocking(move || {
        let c = ctx(&ws)?;
        git::undo_last_commit(&c.git, &c.repo)
    })
    .await
}

#[tauri::command]
pub async fn git_commit(message: String, amend: bool, ws: Ws) -> AppResult<CommitResult> {
    blocking(move || {
        let c = ctx(&ws)?;
        git::commit(&c.git, &c.repo, &message, amend)
    })
    .await
}

#[tauri::command]
pub async fn git_push(ws: Ws) -> AppResult<RemoteResult> {
    blocking(move || {
        let c = ctx(&ws)?;
        let st = git::status(&c.git, &c.repo, &c.workspace)?;
        git::push(&c.git, &c.repo, &st.branch)
    })
    .await
}

#[tauri::command]
pub async fn git_pull(ws: Ws) -> AppResult<RemoteResult> {
    blocking(move || {
        let c = ctx(&ws)?;
        git::pull(&c.git, &c.repo)
    })
    .await
}

#[tauri::command]
pub async fn git_fetch(ws: Ws) -> AppResult<RemoteResult> {
    blocking(move || {
        let c = ctx(&ws)?;
        git::fetch(&c.git, &c.repo)
    })
    .await
}

#[tauri::command]
pub async fn git_branches(ws: Ws) -> AppResult<Vec<Branch>> {
    blocking(move || {
        let c = ctx(&ws)?;
        git::branches(&c.git, &c.repo)
    })
    .await
}

#[tauri::command]
/// `mode`: what to do with local changes that block the switch (stash, migrate or force).
pub async fn git_checkout(name: String, remote: bool, mode: Option<git::CheckoutMode>, ws: Ws) -> AppResult<()> {
    blocking(move || {
        let c = ctx(&ws)?;
        git::checkout(&c.git, &c.repo, &name, remote, mode)
    })
    .await
}

#[tauri::command]
/// `from`: create from this branch or tag instead of the current commit (Create Branch From…).
pub async fn git_create_branch(name: String, from: Option<String>, ws: Ws) -> AppResult<()> {
    blocking(move || {
        let c = ctx(&ws)?;
        git::create_branch(&c.git, &c.repo, &name, from.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn git_tags(ws: Ws) -> AppResult<Vec<String>> {
    blocking(move || {
        let c = ctx(&ws)?;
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
    ws: Ws,
) -> AppResult<DiffContents> {
    blocking(move || {
        let c = ctx(&ws)?;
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
pub async fn git_log(skip: u32, limit: u32, ws: Ws) -> AppResult<Log> {
    blocking(move || {
        let c = ctx(&ws)?;
        git::log(&c.git, &c.repo, skip, limit)
    })
    .await
}

/// Message and changed files of one commit (read-only).
#[tauri::command]
pub async fn git_commit_details(hash: String, ws: Ws) -> AppResult<CommitDetails> {
    blocking(move || {
        let c = ctx(&ws)?;
        git::commit_details(&c.git, &c.repo, &hash)
    })
    .await
}

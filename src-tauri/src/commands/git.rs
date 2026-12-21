//! Source-control commands. Paths come from the WebView as repository-relative paths (as status
//! reported them) and are checked to stay inside the repository and the workspace. Nothing runs
//! without a user action except `git_status` (read-only, `--no-optional-locks`).

use std::path::PathBuf;

use serde::Serialize;
use tauri::{AppHandle, Manager};

use super::blocking;
use crate::error::{AppError, AppResult};
use crate::git::{self, Branch, CommitDetails, CommitResult, DiffContents, Git, Log, RemoteResult, Status};
use crate::shell_env::login_path;
use crate::state::AppState;

struct Ctx {
    git: Git,
    repo: PathBuf,
    workspace: PathBuf,
}

fn ctx(app: &AppHandle) -> AppResult<Ctx> {
    let workspace = app.state::<AppState>().roots()?.primary()?.to_path_buf();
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
pub async fn git_status(app: AppHandle) -> AppResult<GitState> {
    blocking(move || {
        let workspace = app.state::<AppState>().roots()?.primary()?.to_path_buf();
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
pub async fn git_stage(paths: Vec<String>, app: AppHandle) -> AppResult<()> {
    blocking(move || {
        let c = ctx(&app)?;
        checked(&c, &paths)?;
        git::stage(&c.git, &c.repo, &paths)
    })
    .await
}

#[tauri::command]
pub async fn git_unstage(paths: Vec<String>, app: AppHandle) -> AppResult<()> {
    blocking(move || {
        let c = ctx(&app)?;
        checked(&c, &paths)?;
        git::unstage(&c.git, &c.repo, &paths)
    })
    .await
}

#[tauri::command]
pub async fn git_discard(paths: Vec<String>, app: AppHandle) -> AppResult<()> {
    blocking(move || {
        let c = ctx(&app)?;
        checked(&c, &paths)?;
        git::discard(&c.git, &c.repo, &paths)
    })
    .await
}

#[tauri::command]
pub async fn git_stash(message: Option<String>, app: AppHandle) -> AppResult<()> {
    blocking(move || {
        let c = ctx(&app)?;
        git::stash(&c.git, &c.repo, message.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn git_stash_pop(app: AppHandle) -> AppResult<()> {
    blocking(move || {
        let c = ctx(&app)?;
        git::stash_pop(&c.git, &c.repo)
    })
    .await
}

#[tauri::command]
pub async fn git_stash_count(app: AppHandle) -> AppResult<usize> {
    blocking(move || {
        let c = ctx(&app)?;
        git::stash_count(&c.git, &c.repo)
    })
    .await
}

#[tauri::command]
pub async fn git_undo_last_commit(app: AppHandle) -> AppResult<()> {
    blocking(move || {
        let c = ctx(&app)?;
        git::undo_last_commit(&c.git, &c.repo)
    })
    .await
}

#[tauri::command]
pub async fn git_commit(message: String, amend: bool, app: AppHandle) -> AppResult<CommitResult> {
    blocking(move || {
        let c = ctx(&app)?;
        git::commit(&c.git, &c.repo, &message, amend)
    })
    .await
}

#[tauri::command]
pub async fn git_push(app: AppHandle) -> AppResult<RemoteResult> {
    blocking(move || {
        let c = ctx(&app)?;
        let st = git::status(&c.git, &c.repo, &c.workspace)?;
        git::push(&c.git, &c.repo, &st.branch)
    })
    .await
}

#[tauri::command]
pub async fn git_pull(app: AppHandle) -> AppResult<RemoteResult> {
    blocking(move || {
        let c = ctx(&app)?;
        git::pull(&c.git, &c.repo)
    })
    .await
}

#[tauri::command]
pub async fn git_fetch(app: AppHandle) -> AppResult<RemoteResult> {
    blocking(move || {
        let c = ctx(&app)?;
        git::fetch(&c.git, &c.repo)
    })
    .await
}

#[tauri::command]
pub async fn git_branches(app: AppHandle) -> AppResult<Vec<Branch>> {
    blocking(move || {
        let c = ctx(&app)?;
        git::branches(&c.git, &c.repo)
    })
    .await
}

#[tauri::command]
pub async fn git_checkout(name: String, remote: bool, app: AppHandle) -> AppResult<()> {
    blocking(move || {
        let c = ctx(&app)?;
        git::checkout(&c.git, &c.repo, &name, remote)
    })
    .await
}

#[tauri::command]
pub async fn git_create_branch(name: String, app: AppHandle) -> AppResult<()> {
    blocking(move || {
        let c = ctx(&app)?;
        git::create_branch(&c.git, &c.repo, &name, None)
    })
    .await
}

#[tauri::command]
pub async fn git_diff(
    path: String,
    orig_path: Option<String>,
    staged: bool,
    conflicted: bool,
    app: AppHandle,
) -> AppResult<DiffContents> {
    blocking(move || {
        let c = ctx(&app)?;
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
pub async fn git_log(skip: u32, limit: u32, app: AppHandle) -> AppResult<Log> {
    blocking(move || {
        let c = ctx(&app)?;
        git::log(&c.git, &c.repo, skip, limit)
    })
    .await
}

/// Message and changed files of one commit (read-only).
#[tauri::command]
pub async fn git_commit_details(hash: String, app: AppHandle) -> AppResult<CommitDetails> {
    blocking(move || {
        let c = ctx(&app)?;
        git::commit_details(&c.git, &c.repo, &hash)
    })
    .await
}

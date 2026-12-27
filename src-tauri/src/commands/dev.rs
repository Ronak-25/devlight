//! Commands for everyday coding tools: file history and unsaved copies, `.editorconfig`, test
//! runs, the debugger, pull requests, and Claude Code. Except for keeping copies and reading
//! rules, each runs only on a click. Programs are chosen in Rust, never by the page.

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter, Manager};

use super::blocking;
use super::terminal::sink;
use crate::claude_changes::{self, Before, Change, Changes};
use crate::claude_code::{self, Chat};
use crate::debug::{self, Kind, Target};
use crate::editorconfig::{self, Rules};
use crate::error::{AppError, AppResult};
use crate::filesystem::versions::{Draft, Store, Version};
use crate::github::{self, PullRequests};
use crate::shell_env::{login_path, which};
use crate::state::{lock, Workspace, Ws};
use crate::testing::{self, Report};

pub const DEBUG_END_EVENT: &str = "debug-end";

fn data_dir(app: &AppHandle) -> AppResult<PathBuf> {
    app.path().app_data_dir().map_err(AppError::internal)
}

/// The project's store of versions and unsaved copies.
pub fn store(app: &AppHandle, ws: &Workspace) -> AppResult<Store> {
    let root = ws.root().ok_or(AppError::NoWorkspace)?;
    Ok(Store::new(&data_dir(app)?, &root))
}

/// A file that may be gone from the disk: its history and unsaved copy are still wanted.
fn inside(ws: &Workspace, path: &str) -> AppResult<PathBuf> {
    let roots = ws.roots()?;
    match roots.resolve_existing(Path::new(path)) {
        Ok(p) => Ok(p),
        Err(AppError::NotFound(_)) if roots.contains_lexically(Path::new(path)) => Ok(path.into()),
        Err(e) => Err(e),
    }
}

fn file_and_root(ws: &Workspace, path: &str) -> AppResult<(PathBuf, PathBuf)> {
    let roots = ws.roots()?;
    Ok((roots.resolve_existing(Path::new(path))?, roots.primary()?.to_path_buf()))
}

#[tauri::command]
pub async fn history_list(path: String, app: AppHandle, ws: Ws) -> AppResult<Vec<Version>> {
    blocking(move || Ok(store(&app, &ws)?.versions(&inside(&ws, &path)?))).await
}

#[tauri::command]
pub async fn history_read(path: String, id: i64, app: AppHandle, ws: Ws) -> AppResult<String> {
    blocking(move || store(&app, &ws)?.read(&inside(&ws, &path)?, id)).await
}

/// Keeps a copy of text that is not saved yet; `content: None` when it was saved or dropped.
#[tauri::command]
pub async fn draft_set(path: String, content: Option<String>, mtime_ms: i64, app: AppHandle, ws: Ws) -> AppResult<()> {
    blocking(move || {
        let s = store(&app, &ws)?;
        let file = inside(&ws, &path)?;
        match content {
            // By the path the editor knows it under.
            Some(content) => s.set_draft(&Draft { path: file.to_string_lossy().into_owned(), content, mtime_ms }),
            None => s.clear_draft(&file),
        }
    })
    .await
}

/// What was left unsaved the last time. Once per project opened, so old versions go here too.
#[tauri::command]
pub async fn draft_list(app: AppHandle, ws: Ws) -> AppResult<Vec<Draft>> {
    blocking(move || {
        let s = store(&app, &ws)?;
        let drafts = s.drafts().into_iter().filter(|d| inside(&ws, &d.path).is_ok()).collect();
        std::thread::spawn(move || s.tidy());
        Ok(drafts)
    })
    .await
}

/// The project's `.editorconfig` rules for a file. None: the project has none.
#[tauri::command]
pub async fn editor_rules(path: String, ws: Ws) -> AppResult<Option<Rules>> {
    blocking(move || {
        let (file, root) = file_and_root(&ws, &path)?;
        Ok(editorconfig::rules_for(&file, &root))
    })
    .await
}

/// Runs a file's tests, or the one named. One run at a time per project.
#[tauri::command]
pub async fn test_run(path: String, name: Option<String>, group: bool, app: AppHandle, ws: Ws) -> AppResult<Report> {
    blocking(move || {
        let (file, root) = file_and_root(&ws, &path)?;
        let env = &login_path().path;
        let dir = app.path().app_cache_dir().map_err(AppError::internal)?;
        std::fs::create_dir_all(&dir)?;
        let report = dir.join(format!("test-{}-{}.json", std::process::id(), ws.label.replace(|c: char| !c.is_ascii_alphanumeric(), "-")));
        let _ = std::fs::remove_file(&report);
        let plan = testing::plan(&file, &root, name.as_deref(), group, env, &report)?;
        ws.stop_run();
        let out = testing::run(&plan, env, |pid| ws.set_run(Some(pid)));
        ws.set_run(None);
        out
    })
    .await
}

/// Stops the running tests, or the build before debugging.
#[tauri::command]
pub async fn test_stop(ws: Ws) -> AppResult<()> {
    ws.stop_run();
    Ok(())
}

#[tauri::command]
pub async fn debug_start(kind: Kind, on_message: Channel<String>, app: AppHandle, ws: Ws) -> AppResult<u64> {
    blocking(move || {
        let root = ws.root().ok_or(AppError::NoWorkspace)?;
        let cmd = debug::adapter(kind, &root, &login_path().path)?;
        let label = ws.label.clone();
        ws.debug.start(
            cmd,
            move |m| {
                let _ = on_message.send(m);
            },
            move |e| {
                let _ = app.emit_to(label.as_str(), DEBUG_END_EVENT, e);
            },
        )
    })
    .await
}

#[tauri::command]
pub async fn debug_send(id: u64, message: String, ws: Ws) -> AppResult<()> {
    blocking(move || ws.debug.send(id, &message)).await
}

#[tauri::command]
pub async fn debug_stop(ws: Ws) -> AppResult<()> {
    ws.debug.stop();
    Ok(())
}

/// Builds the Rust package the file is in; gives its programs.
#[tauri::command]
pub async fn debug_build(path: String, ws: Ws) -> AppResult<Vec<Target>> {
    blocking(move || {
        let (file, root) = file_and_root(&ws, &path)?;
        ws.stop_run();
        let out = debug::build_rust(&file, &root, &login_path().path, |pid| ws.set_run(Some(pid)));
        ws.set_run(None);
        out
    })
    .await
}

#[tauri::command]
pub async fn github_list(repo: Option<String>, ws: Ws) -> AppResult<PullRequests> {
    blocking(move || github::list(&super::git::repo_dir(&ws, repo.as_deref())?, &login_path().path)).await
}

#[tauri::command]
pub async fn github_create(repo: Option<String>, title: String, body: String, head: String, base: String, draft: bool, ws: Ws) -> AppResult<String> {
    blocking(move || {
        let dir = super::git::repo_dir(&ws, repo.as_deref())?;
        github::create(&dir, &login_path().path, &title, &body, &head, &base, draft)
    })
    .await
}

#[tauri::command]
pub async fn github_checkout(repo: Option<String>, number: u64, ws: Ws) -> AppResult<()> {
    blocking(move || github::checkout(&super::git::repo_dir(&ws, repo.as_deref())?, &login_path().path, number)).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeCode {
    installed: bool,
    chats: Vec<Chat>,
}

/// Whether Claude Code is on this computer, and its chats about this project.
#[tauri::command]
pub async fn claude_code_info(app: AppHandle, ws: Ws) -> AppResult<ClaudeCode> {
    blocking(move || {
        let root = ws.root().ok_or(AppError::NoWorkspace)?;
        let home = app.path().home_dir().map_err(AppError::internal)?;
        Ok(ClaudeCode {
            installed: which("claude", &login_path().path).is_some(),
            chats: claude_code::chats(&claude_code::chats_dir(&home, &root)),
        })
    })
    .await
}

/// Starts Claude Code in the project's folder: a new chat, or `resume`, one from before.
/// `chat`: the id for a new one.
#[tauri::command]
pub async fn claude_code_start(
    resume: Option<String>,
    chat: Option<String>,
    remote: bool,
    prompt: Option<String>,
    cols: u16,
    rows: u16,
    on_data: Channel<InvokeResponseBody>,
    app: AppHandle,
    ws: Ws,
) -> AppResult<u32> {
    blocking(move || {
        let root = ws.root().ok_or(AppError::NoWorkspace)?;
        let env = &login_path().path;
        let program = which("claude", env).ok_or_else(|| AppError::NotFound("Claude Code (`claude` on the PATH)".into()))?;
        let settings = std::env::current_exe().ok().map(|exe| Ok::<_, AppError>(claude_changes::settings(&exe, &data_dir(&app)?, &root))).transpose()?;
        let args = claude_code::args(resume.as_deref(), chat.as_deref(), remote, settings.as_deref(), prompt.as_deref())?;
        ws.terminals.create_program(&program, &args, env, &root, cols, rows, sink(app, ws.label.clone(), on_data))
    })
    .await
}

fn changes(app: &AppHandle, ws: &Workspace) -> AppResult<Changes> {
    let root = ws.root().ok_or(AppError::NoWorkspace)?;
    Ok(Changes::new(&data_dir(app)?, &root))
}

/// The files Claude Code changed in the chats opened here, until they are kept or undone.
#[tauri::command]
pub async fn claude_changes_list(app: AppHandle, ws: Ws) -> AppResult<Vec<Change>> {
    blocking(move || Ok(changes(&app, &ws)?.list().into_iter().filter(|c| inside(&ws, &c.path).is_ok()).collect())).await
}

#[tauri::command]
pub async fn claude_changes_before(path: String, app: AppHandle, ws: Ws) -> AppResult<Before> {
    blocking(move || changes(&app, &ws)?.before(&inside(&ws, &path)?)).await
}

/// Kept or undone: `before` is what the file is compared with from now on; None: as it is now.
#[tauri::command]
pub async fn claude_changes_settle(path: String, before: Option<String>, live: bool, app: AppHandle, ws: Ws) -> AppResult<()> {
    blocking(move || changes(&app, &ws)?.settle(&inside(&ws, &path)?, before, live)).await
}

/// A Mac notification, when this project is not what the user is looking at. Says whether it was sent.
#[tauri::command]
pub async fn notify_user(title: String, body: String, app: AppHandle, state: tauri::State<'_, crate::state::AppState>, webview: tauri::Webview) -> AppResult<bool> {
    let page = webview.label();
    if super::tabs::in_view(&app, &state, page) {
        return Ok(false);
    }
    crate::notify::send(&app, page, &title, &body);
    Ok(true)
}

impl Workspace {
    fn set_run(&self, pid: Option<u32>) {
        if let Ok(mut r) = lock(&self.run) {
            *r = pid;
        }
    }

    pub fn stop_run(&self) {
        if let Some(pid) = lock(&self.run).ok().and_then(|mut r| r.take()) {
            crate::proc::kill_group(pid);
        }
    }
}

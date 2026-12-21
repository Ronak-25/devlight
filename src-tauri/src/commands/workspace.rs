use std::path::Path;
use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_dialog::DialogExt;

use crate::error::{AppError, AppResult};
use crate::filesystem::{now_ms, path_guard, path_string, watcher};
use crate::state::{lock, AppState, IndexSlot};
use crate::workspace::db::RecentProject;

/// Event emitted to the WebView when files change on disk.
pub const FS_CHANGED_EVENT: &str = "fs-changed";
/// Emitted when `.git` HEAD / index / refs change (commit, checkout, stage from a terminal…).
pub const GIT_CHANGED_EVENT: &str = "git-changed";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceDto {
    id: i64,
    root: String,
    name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct FsChanged {
    paths: Vec<String>,
}

/// Shows the native folder picker. The picker is driven from Rust, so the WebView cannot
/// authorise an arbitrary path by itself: a root is only ever added through a user choice.
#[tauri::command]
pub async fn pick_workspace(
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<Option<WorkspaceDto>> {
    let dialog_app = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        dialog_app
            .dialog()
            .file()
            .set_title("Open Folder")
            .blocking_pick_folder()
    })
    .await
    .map_err(AppError::internal)?;

    let Some(file_path) = picked else {
        return Ok(None);
    };
    let path = file_path
        .into_path()
        .map_err(|e| AppError::InvalidPath(e.to_string()))?;
    activate(&app, &state, &path).map(Some)
}

/// Opens the folder given on the command line, once. Returns `None` if there was none.
#[tauri::command]
pub async fn open_initial_folder(
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<Option<WorkspaceDto>> {
    let Some(path) = lock(&state.initial_folder)?.take() else {
        return Ok(None);
    };
    activate(&app, &state, &path).map(Some)
}

/// Re-opens a project from the recent list (whose entries only come from the picker).
#[tauri::command]
pub async fn open_recent_project(
    id: i64,
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<WorkspaceDto> {
    let project = state
        .db()?
        .get_recent(id)?
        .ok_or_else(|| AppError::NotFound("recent project".into()))?;
    activate(&app, &state, Path::new(&project.path))
}

#[tauri::command]
pub async fn close_workspace(state: State<'_, AppState>) -> AppResult<()> {
    deactivate(&state)
}

#[tauri::command]
pub async fn list_recent_projects(state: State<'_, AppState>) -> AppResult<Vec<RecentProject>> {
    state.db()?.list_recent()
}

#[tauri::command]
pub async fn remove_recent_project(id: i64, state: State<'_, AppState>) -> AppResult<()> {
    state.db()?.remove_recent(id)
}

fn deactivate(state: &AppState) -> AppResult<()> {
    // Terminals run inside the workspace; they do not outlive it.
    state.terminals.close_all();
    state.lsp.stop_all();
    lock(&state.watcher)?.take(); // dropping stops the watcher
    *lock(&state.index)? = IndexSlot::default();
    if let Some(c) = lock(&state.search)?.take() {
        c.store(true, std::sync::atomic::Ordering::Relaxed);
    }
    state.roots_mut()?.clear();
    Ok(())
}

fn activate(app: &AppHandle, state: &AppState, path: &Path) -> AppResult<WorkspaceDto> {
    let root = path_guard::canonicalize_dir(path)?;
    let root_str = path_string(&root)?;
    let name = root
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(&root_str)
        .to_owned();
    let id = state.db()?.touch_recent(&root_str, &name, now_ms())?;

    deactivate(state)?;
    let emitter = app.clone();
    let git_emitter = app.clone();
    let index = Arc::clone(&state.index);
    let w = watcher::start(
        root.clone(),
        move |paths| {
            if let Ok(mut slot) = index.lock() {
                if let Some(idx) = &slot.current {
                    if paths.iter().any(|p| idx.is_structural_change(p)) {
                        slot.dirty = true;
                    }
                }
            }
            let paths = paths
                .iter()
                .filter_map(|p| p.to_str().map(str::to_owned))
                .collect();
            if let Err(e) = emitter.emit(FS_CHANGED_EVENT, FsChanged { paths }) {
                log::warn!("could not emit fs change: {e}");
            }
        },
        move || {
            let _ = git_emitter.emit(GIT_CHANGED_EVENT, ());
        },
    );
    match w {
        Ok(w) => *lock(&state.watcher)? = Some(w),
        // The editor still works without live updates; report it in the log.
        Err(e) => log::warn!("file watching unavailable: {e}"),
    }
    state.roots_mut()?.set_single(root);
    log::info!("workspace opened (id {id})");
    Ok(WorkspaceDto {
        id,
        root: root_str,
        name,
    })
}

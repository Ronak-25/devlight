use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;

use crate::error::{AppError, AppResult};
use crate::filesystem::{now_ms, path_guard, path_string, watcher};
use crate::state::{lock, AppState, Workspace, Ws};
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
///
/// `new_window`: open the chosen folder in a new window (or bring forward the window that
/// already has it) and leave this window as it is; returns `None` then.
#[tauri::command]
pub async fn pick_workspace(
    new_window: Option<bool>,
    new_tab: Option<bool>,
    app: AppHandle,
    state: State<'_, AppState>,
    ws: Ws,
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
    if new_tab == Some(true) {
        super::tabs::open_in_tab(&app, &state, &ws.label, &path)?;
        return Ok(None);
    }
    if new_window == Some(true) {
        open_in_window(&app, &state, &path)?;
        return Ok(None);
    }
    activate(&app, &state, &ws, &path).map(Some)
}

/// Opens the folder this window was created for (or the one given on the command line), once.
/// Returns `None` if there was none.
#[tauri::command]
pub async fn open_initial_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    ws: Ws,
) -> AppResult<Option<WorkspaceDto>> {
    let Some(path) = lock(&ws.initial_folder)?.take() else {
        return Ok(None);
    };
    activate(&app, &state, &ws, &path).map(Some)
}

/// Re-opens a project from the recent list (whose entries only come from the picker).
/// `new_window`: as for `pick_workspace`; returns `None` then.
#[tauri::command]
pub async fn open_recent_project(
    id: i64,
    new_window: Option<bool>,
    new_tab: Option<bool>,
    app: AppHandle,
    state: State<'_, AppState>,
    ws: Ws,
) -> AppResult<Option<WorkspaceDto>> {
    let project = state
        .db()?
        .get_recent(id)?
        .ok_or_else(|| AppError::NotFound("recent project".into()))?;
    if new_tab == Some(true) {
        super::tabs::open_in_tab(&app, &state, &ws.label, Path::new(&project.path))?;
        return Ok(None);
    }
    if new_window == Some(true) {
        open_in_window(&app, &state, Path::new(&project.path))?;
        return Ok(None);
    }
    activate(&app, &state, &ws, Path::new(&project.path)).map(Some)
}

/// Clone Git Repository…: checks the URL, asks where to put the clone (native picker), clones
/// into a new folder there, then opens it: here when this window is empty, otherwise in a new
/// window (returns `None` then, and also when the picker was cancelled).
#[tauri::command]
pub async fn clone_repository(
    url: String,
    new_window: Option<bool>,
    new_tab: Option<bool>,
    app: AppHandle,
    state: State<'_, AppState>,
    ws: Ws,
) -> AppResult<Option<WorkspaceDto>> {
    crate::git::check_clone_url(&url)?;
    let dialog_app = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        dialog_app
            .dialog()
            .file()
            .set_title("Choose a Folder to Clone Into")
            .blocking_pick_folder()
    })
    .await
    .map_err(AppError::internal)?;
    let Some(picked) = picked else {
        return Ok(None);
    };
    let parent = picked
        .into_path()
        .map_err(|e| AppError::InvalidPath(e.to_string()))?;
    let parent = path_guard::canonicalize_dir(&parent)?;
    let target = super::blocking(move || {
        let git = crate::git::Git::find(&crate::shell_env::login_path().path)?;
        crate::git::clone(&git, &parent, &url)
    })
    .await?;
    if new_tab == Some(true) {
        super::tabs::open_in_tab(&app, &state, &ws.label, &target)?;
        return Ok(None);
    }
    if new_window == Some(true) {
        open_in_window(&app, &state, &target)?;
        return Ok(None);
    }
    activate(&app, &state, &ws, &target).map(Some)
}

/// Opens an empty window (File → New Window).
#[tauri::command]
pub async fn new_window(app: AppHandle, state: State<'_, AppState>) -> AppResult<()> {
    create_window(&app, &state, None)
}

/// Closes the page's folder; its project tab goes and the next one comes forward.
#[tauri::command]
pub async fn close_workspace(app: AppHandle, state: State<'_, AppState>, ws: Ws) -> AppResult<()> {
    ws.close()?;
    lock(&ws.initial_folder)?.take();
    super::tabs::on_closed(&app, &state, &ws.label)
}

#[tauri::command]
pub async fn list_recent_projects(state: State<'_, AppState>) -> AppResult<Vec<RecentProject>> {
    state.db()?.list_recent()
}

#[tauri::command]
pub async fn remove_recent_project(id: i64, state: State<'_, AppState>) -> AppResult<()> {
    state.db()?.remove_recent(id)
}

/// Brings forward the window that has `path` open, or opens it in a new window.
fn open_in_window(app: &AppHandle, state: &AppState, path: &Path) -> AppResult<()> {
    let root = path_guard::canonicalize_dir(path)?;
    let existing = state
        .workspaces()
        .into_iter()
        .find(|(_, w)| w.root().as_deref() == Some(root.as_path()));
    if let Some((label, _)) = existing {
        if let Some(window) = app.get_webview_window(&label) {
            let _ = window.unminimize();
            let _ = window.set_focus();
            return Ok(());
        }
    }
    create_window(app, state, Some(root))
}

static NEXT_WINDOW: AtomicU32 = AtomicU32::new(1);

/// A new window like the first one (same size and title bar), offset so it does not cover it.
/// With `folder`, the window opens that folder as soon as it loads.
fn create_window(app: &AppHandle, state: &AppState, folder: Option<PathBuf>) -> AppResult<()> {
    let mut config = app
        .config()
        .app
        .windows
        .first()
        .cloned()
        .ok_or_else(|| AppError::internal("no window configuration"))?;
    let label = format!("window-{}", NEXT_WINDOW.fetch_add(1, Ordering::Relaxed));
    config.label.clone_from(&label);
    state.workspace(&label);
    *lock(&state.workspace(&label).initial_folder)? = folder;
    let mut builder = WebviewWindowBuilder::from_config(app, &config).map_err(AppError::internal)?;
    // Cascade from the window in front, like VS Code.
    if let Some(front) = app
        .webview_windows()
        .values()
        .find(|w| w.is_focused().unwrap_or(false))
        .cloned()
    {
        if let (Ok(pos), Ok(scale)) = (front.outer_position(), front.scale_factor()) {
            let p = pos.to_logical::<f64>(scale);
            builder = builder.position(p.x + 28.0, p.y + 28.0);
        }
    }
    if let Err(e) = builder.build() {
        state.remove_workspace(&label);
        return Err(AppError::internal(e));
    }
    Ok(())
}

fn activate(app: &AppHandle, state: &AppState, ws: &Ws, path: &Path) -> AppResult<WorkspaceDto> {
    let root = path_guard::canonicalize_dir(path)?;
    let root_str = path_string(&root)?;
    let name = root
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(&root_str)
        .to_owned();
    let id = state.db()?.touch_recent(&root_str, &name, now_ms())?;

    ws.close()?;
    start_watching(app, &ws.label, &ws.arc(), &root);
    ws.roots_mut()?.set_single(root);
    log::info!("workspace opened (id {id}) in {}", ws.label);
    // Its tab (window title, saved session) follows.
    super::tabs::on_opened(app, state, &ws.label)?;
    Ok(WorkspaceDto {
        id,
        root: root_str,
        name,
    })
}

/// File and Git changes go to this page (project tab) only.
pub(crate) fn start_watching(app: &AppHandle, label: &str, ws: &Arc<Workspace>, root: &Path) {
    let emitter = app.clone();
    let git_emitter = app.clone();
    let target = label.to_owned();
    let git_target = label.to_owned();
    let index = Arc::clone(&ws.index);
    let w = watcher::start(
        root.to_path_buf(),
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
            if let Err(e) = emitter.emit_to(target.as_str(), FS_CHANGED_EVENT, FsChanged { paths }) {
                log::warn!("could not emit fs change: {e}");
            }
        },
        move || {
            let _ = git_emitter.emit_to(git_target.as_str(), GIT_CHANGED_EVENT, ());
        },
    );
    match w {
        Ok(w) => {
            if let Ok(mut slot) = lock(&ws.watcher) {
                *slot = Some(w);
            }
        }
        // The editor still works without live updates; report it in the log.
        Err(e) => log::warn!("file watching unavailable: {e}"),
    }
}

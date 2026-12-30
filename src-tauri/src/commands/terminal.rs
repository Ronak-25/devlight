//! Terminal, runtime and task commands.
//!
//! The WebView can start only the user's login shell (no program or arguments are accepted), in
//! a folder inside the open workspace. Run tasks are referenced by id; their command lines are
//! rebuilt in Rust (see `tasks`). Everything here starts from a user action in the UI.

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter};

use super::blocking;
use crate::error::{AppError, AppResult};
use crate::runtimes::{self, RuntimeReport};
use crate::shell_env;
use crate::state::{AppState, Workspace, Ws};
use crate::tasks::{self, Task};
use crate::terminal::{suggest, Sink};

pub const TERMINAL_EXIT_EVENT: &str = "terminal-exit";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TerminalExit {
    id: u32,
    code: Option<u32>,
}

pub(super) fn sink(app: AppHandle, label: String, channel: Channel<InvokeResponseBody>) -> impl FnOnce(u32) -> Sink {
    move |id| Sink {
        on_data: Box::new(move |bytes| {
            let _ = channel.send(InvokeResponseBody::Raw(bytes));
        }),
        on_exit: Box::new(move |code| {
            let _ = app.emit_to(label.as_str(), TERMINAL_EXIT_EVENT, TerminalExit { id, code });
        }),
    }
}

fn workspace_dir(state: &Workspace, cwd: Option<&str>) -> AppResult<PathBuf> {
    let roots = state.roots()?;
    match cwd {
        None => Ok(roots.primary()?.to_path_buf()),
        Some(p) => {
            let dir = roots.resolve_existing(Path::new(p))?;
            if dir.is_dir() {
                Ok(dir)
            } else {
                Err(AppError::InvalidPath("not a folder".into()))
            }
        }
    }
}

/// For a shell that says what is typed (`suggest`: the id it says it with). Without it the terminal
/// works all the same, so nothing here fails it.
fn shell_env_for(app: &AppHandle, suggest: Option<String>) -> Vec<(&'static str, std::ffi::OsString)> {
    use tauri::Manager;
    let Some((id, dir)) = suggest.zip(app.path().app_data_dir().ok()) else { return Vec::new() };
    suggest::env(&shell_env::user_shell(), &dir, &id).unwrap_or_else(|e| {
        log::warn!("command suggestions are off: {e}");
        Vec::new()
    })
}

/// Commands from the shell's history, the newest first, for suggestions.
#[tauri::command]
pub async fn terminal_history(state: Ws) -> AppResult<Vec<String>> {
    drop(state.roots()?);
    blocking(|| Ok(suggest::history(&shell_env::user_shell()))).await
}

/// `beside`: starts in the folder that terminal is in now, if it is one of the project's.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn terminal_create(
    cwd: Option<String>,
    beside: Option<u32>,
    cols: u16,
    rows: u16,
    suggest: Option<String>,
    on_data: Channel<InvokeResponseBody>,
    app: AppHandle,
    state: Ws,
) -> AppResult<u32> {
    let shared = beside
        .and_then(|id| state.terminals.cwd(id))
        .and_then(|p| workspace_dir(&state, p.to_str()).ok());
    let dir = match shared {
        Some(dir) => dir,
        None => workspace_dir(&state, cwd.as_deref())?,
    };
    state
        .terminals
        .create(&dir, cols, rows, None, &shell_env_for(&app, suggest), sink(app, state.label.clone(), on_data))
}

#[tauri::command]
pub async fn terminal_write(id: u32, data: String, state: Ws) -> AppResult<()> {
    state.terminals.write(id, data.as_bytes())
}

#[tauri::command]
pub async fn terminal_resize(
    id: u32,
    cols: u16,
    rows: u16,
    state: Ws,
) -> AppResult<()> {
    state.terminals.resize(id, cols, rows)
}

#[tauri::command]
pub async fn terminal_busy(id: u32, state: Ws) -> AppResult<bool> {
    state.terminals.is_busy(id)
}

/// A file a program printed, for a link: from the folder the terminal is in now, else from the
/// project's. `None` unless it is a file inside the project.
#[tauri::command]
pub async fn terminal_find_file(id: u32, path: String, state: Ws) -> AppResult<Option<String>> {
    blocking(move || {
        let roots = state.roots()?;
        let cwd = state.terminals.cwd(id);
        let root = roots.primary()?.to_path_buf();
        Ok(cwd
            .into_iter()
            .chain([root])
            .filter_map(|dir| roots.resolve_existing(&dir.join(&path)).ok())
            .find(|p| p.is_file())
            .and_then(|p| p.to_str().map(str::to_owned)))
    })
    .await
}

#[tauri::command]
pub async fn terminal_close(id: u32, ws: Ws) -> AppResult<()> {
    let ws = ws.arc();
    blocking(move || ws.terminals.close(id))
    .await
}

#[tauri::command]
pub async fn runtime_list(refresh: bool, app: AppHandle) -> AppResult<RuntimeReport> {
    blocking(move || {
        use tauri::Manager;
        let state = app.state::<AppState>();
        if refresh {
            state.db()?.runtime_clear()?;
        }
        let login = shell_env::login_path();
        Ok(runtimes::detect_all(login, |f| {
            if let Ok(db) = state.db() {
                f(&db);
            }
        }))
    })
    .await
}

fn guarded_file(state: &Workspace, file: Option<&str>) -> AppResult<Option<PathBuf>> {
    file.map(|f| state.roots()?.resolve_existing(Path::new(f)))
        .transpose()
}

#[tauri::command]
pub async fn task_list(file: Option<String>, state: Ws) -> AppResult<Vec<Task>> {
    let root = state.roots()?.primary()?.to_path_buf();
    let file = guarded_file(&state, file.as_deref())?;
    tasks::list(&root, file.as_deref())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskStarted {
    terminal_id: u32,
    label: String,
    command: String,
}

/// Runs a task by id in a new terminal (cwd = workspace root). The command is typed into the
/// shell, so it appears in the terminal exactly as it runs.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn task_run(
    task_id: String,
    file: Option<String>,
    cols: u16,
    rows: u16,
    suggest: Option<String>,
    on_data: Channel<InvokeResponseBody>,
    app: AppHandle,
    state: Ws,
) -> AppResult<TaskStarted> {
    let root = state.roots()?.primary()?.to_path_buf();
    let file = guarded_file(&state, file.as_deref())?;
    let task = tasks::resolve(&root, file.as_deref(), &task_id)?;
    let line = format!("{}\r", task.command);
    let id = state
        .terminals
        .create(&root, cols, rows, Some(line), &shell_env_for(&app, suggest), sink(app, state.label.clone(), on_data))?;
    Ok(TaskStarted {
        terminal_id: id,
        label: task.label,
        command: task.command,
    })
}

#[derive(Clone, serde::Serialize)]
struct TerminalIdle {
    id: u32,
    name: String,
}

/// `on`: the user looked away, so say when a command that runs now has ended.
#[tauri::command]
pub async fn terminal_watch(on: bool, app: AppHandle, state: Ws) -> AppResult<()> {
    if on {
        let label = state.label.clone();
        crate::terminal::TerminalManager::watch(&state.arc(), std::time::Duration::from_secs(2), move |id, name| {
            let _ = app.emit_to(label.as_str(), "terminal-idle", TerminalIdle { id, name });
        });
    } else {
        state.terminals.unwatch();
    }
    Ok(())
}

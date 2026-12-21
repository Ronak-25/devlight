//! Terminal, runtime and task commands.
//!
//! The WebView can start only the user's login shell (no program or arguments are accepted), in
//! a folder inside the open workspace. Run tasks are referenced by id; their command lines are
//! rebuilt in Rust (see `tasks`). Everything here starts from a user action in the UI.

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter, State};

use super::blocking;
use crate::error::{AppError, AppResult};
use crate::runtimes::{self, RuntimeReport};
use crate::shell_env;
use crate::state::AppState;
use crate::tasks::{self, Task};
use crate::terminal::Sink;

pub const TERMINAL_EXIT_EVENT: &str = "terminal-exit";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TerminalExit {
    id: u32,
    code: Option<u32>,
}

fn sink(app: AppHandle, channel: Channel<InvokeResponseBody>) -> impl FnOnce(u32) -> Sink {
    move |id| Sink {
        on_data: Box::new(move |bytes| {
            let _ = channel.send(InvokeResponseBody::Raw(bytes));
        }),
        on_exit: Box::new(move |code| {
            let _ = app.emit(TERMINAL_EXIT_EVENT, TerminalExit { id, code });
        }),
    }
}

fn workspace_dir(state: &AppState, cwd: Option<&str>) -> AppResult<PathBuf> {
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

#[tauri::command]
pub async fn terminal_create(
    cwd: Option<String>,
    cols: u16,
    rows: u16,
    on_data: Channel<InvokeResponseBody>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<u32> {
    let dir = workspace_dir(&state, cwd.as_deref())?;
    state
        .terminals
        .create(&dir, cols, rows, None, sink(app, on_data))
}

#[tauri::command]
pub async fn terminal_write(id: u32, data: String, state: State<'_, AppState>) -> AppResult<()> {
    state.terminals.write(id, data.as_bytes())
}

#[tauri::command]
pub async fn terminal_resize(
    id: u32,
    cols: u16,
    rows: u16,
    state: State<'_, AppState>,
) -> AppResult<()> {
    state.terminals.resize(id, cols, rows)
}

#[tauri::command]
pub async fn terminal_busy(id: u32, state: State<'_, AppState>) -> AppResult<bool> {
    state.terminals.is_busy(id)
}

#[tauri::command]
pub async fn terminal_close(id: u32, app: AppHandle) -> AppResult<()> {
    blocking(move || {
        use tauri::Manager;
        app.state::<AppState>().terminals.close(id)
    })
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

fn guarded_file(state: &AppState, file: Option<&str>) -> AppResult<Option<PathBuf>> {
    file.map(|f| state.roots()?.resolve_existing(Path::new(f)))
        .transpose()
}

#[tauri::command]
pub async fn task_list(file: Option<String>, state: State<'_, AppState>) -> AppResult<Vec<Task>> {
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
#[tauri::command]
pub async fn task_run(
    task_id: String,
    file: Option<String>,
    cols: u16,
    rows: u16,
    on_data: Channel<InvokeResponseBody>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<TaskStarted> {
    let root = state.roots()?.primary()?.to_path_buf();
    let file = guarded_file(&state, file.as_deref())?;
    let task = tasks::resolve(&root, file.as_deref(), &task_id)?;
    let line = format!("{}\r", task.command);
    let id = state
        .terminals
        .create(&root, cols, rows, Some(line), sink(app, on_data))?;
    Ok(TaskStarted {
        terminal_id: id,
        label: task.label,
        command: task.command,
    })
}

//! Language-server commands. The WebView chooses only *which* registered server to start (by
//! language) and for which folder inside the workspace; the program and arguments always come
//! from the registry (built-in defaults + the user's `language_servers.json`).

use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager, State};

use super::blocking;
use crate::error::{AppError, AppResult};
use crate::lsp::registry::{self, OVERRIDES_FILE};
use crate::lsp::{self, ExitInfo, InstanceStatus, Sink};
use crate::shell_env;
use crate::state::AppState;

pub const LSP_EXIT_EVENT: &str = "lsp-exit";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Resolution {
    /// None when no server is registered (or enabled) for the language.
    server_id: Option<String>,
    root: Option<String>,
    available: bool,
    /// Why it is unavailable, for the status bar.
    reason: Option<String>,
    initialization_options: Value,
    /// Where the user can configure servers.
    config_file: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LspExit {
    instance_id: u64,
    #[serde(flatten)]
    info: ExitInfo,
}

fn dirs(app: &AppHandle) -> AppResult<(PathBuf, PathBuf)> {
    let data = app.path().app_data_dir().map_err(AppError::internal)?;
    let cache = app.path().app_cache_dir().map_err(AppError::internal)?;
    Ok((data, cache))
}

#[tauri::command]
pub async fn lsp_resolve(
    language_id: String,
    path: String,
    app: AppHandle,
) -> AppResult<Resolution> {
    blocking(move || {
        let state = app.state::<AppState>();
        let (data_dir, cache_dir) = dirs(&app)?;
        let config_file = data_dir.join(OVERRIDES_FILE).to_string_lossy().into_owned();
        let (file, ws_root) = {
            let roots = state.roots()?;
            (
                roots.resolve_existing(Path::new(&path))?,
                roots.primary()?.to_path_buf(),
            )
        };
        let specs = registry::load(&data_dir)?;
        let Some((server_id, spec)) = registry::for_language(&specs, &language_id) else {
            return Ok(Resolution {
                server_id: None,
                root: None,
                available: false,
                reason: None,
                initialization_options: Value::Null,
                config_file,
            });
        };
        let root = registry::find_root(&file, &ws_root, &spec.root_markers);
        let login = shell_env::login_path();
        let (available, reason) = match lsp::plan(server_id, spec, &root, &login.path, &cache_dir) {
            Ok(_) => (true, None),
            Err(e) => (false, Some(format!("{}: {e}", spec.command))),
        };
        Ok(Resolution {
            server_id: Some(server_id.clone()),
            root: Some(root.to_string_lossy().into_owned()),
            available,
            reason,
            initialization_options: spec.initialization_options.clone(),
            config_file,
        })
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Started {
    instance_id: u64,
    already_running: bool,
}

#[tauri::command]
pub async fn lsp_start(
    server_id: String,
    root: String,
    on_message: Channel<String>,
    app: AppHandle,
) -> AppResult<Started> {
    blocking(move || {
        let state = app.state::<AppState>();
        let (data_dir, cache_dir) = dirs(&app)?;
        let root = {
            let roots = state.roots()?;
            let r = roots.resolve_existing(Path::new(&root))?;
            if !r.is_dir() {
                return Err(AppError::InvalidPath("not a folder".into()));
            }
            r
        };
        let specs = registry::load(&data_dir)?;
        let spec = specs
            .get(&server_id)
            .filter(|s| s.enabled)
            .ok_or_else(|| AppError::NotFound(format!("language server \"{server_id}\"")))?;
        let launch = lsp::plan(
            &server_id,
            spec,
            &root,
            &shell_env::login_path().path,
            &cache_dir,
        )?;
        let emitter = app.clone();
        let (id, existing) = state.lsp.start(launch, move |id| Sink {
            on_message: Box::new(move |m| {
                let _ = on_message.send(m);
            }),
            on_exit: Box::new(move |info| {
                let _ = emitter.emit(
                    LSP_EXIT_EVENT,
                    LspExit {
                        instance_id: id,
                        info,
                    },
                );
            }),
        })?;
        Ok(Started {
            instance_id: id,
            already_running: existing,
        })
    })
    .await
}

#[tauri::command]
pub async fn lsp_send(
    instance_id: u64,
    message: String,
    state: State<'_, AppState>,
) -> AppResult<()> {
    state.lsp.send(instance_id, &message)
}

#[tauri::command]
pub async fn lsp_doc_opened(instance_id: u64, state: State<'_, AppState>) -> AppResult<()> {
    state.lsp.doc_opened(instance_id)
}

#[tauri::command]
pub async fn lsp_doc_closed(instance_id: u64, state: State<'_, AppState>) -> AppResult<()> {
    state.lsp.doc_closed(instance_id)
}

#[tauri::command]
pub async fn lsp_status(state: State<'_, AppState>) -> AppResult<Vec<InstanceStatus>> {
    Ok(state.lsp.status())
}

#[tauri::command]
pub async fn lsp_stop(instance_id: u64, app: AppHandle) -> AppResult<()> {
    blocking(move || {
        app.state::<AppState>().lsp.stop(instance_id);
        Ok(())
    })
    .await
}

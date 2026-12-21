//! Resources panel. Reads process figures only when the panel asks (every 2 s while open).
use tauri::State;

use crate::error::AppResult;
use crate::resources::{Inputs, ResourceReport};
use crate::state::AppState;

#[tauri::command]
pub async fn resources_snapshot(state: State<'_, AppState>) -> AppResult<ResourceReport> {
    #[cfg(feature = "db")]
    let databases = state.databases.connected_ids().await;
    #[cfg(not(feature = "db"))]
    let databases = Vec::new();
    let inputs = Inputs {
        terminals: state.terminals.info()?,
        language_servers: state.lsp.status(),
        databases,
    };
    let sampler = state.resources.clone();
    tauri::async_runtime::spawn_blocking(move || sampler.report(&inputs))
        .await
        .map_err(crate::error::AppError::internal)
}

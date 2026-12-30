//! Thin `#[tauri::command]` layer. Validation and logic live in the domain modules.
//!
//! Commands that touch the disk are `async` so they run on the async runtime, never on the
//! main (UI) thread. Long-running work uses `spawn_blocking`.

#[cfg(feature = "ai")]
pub mod ai;
pub mod app;
pub mod checks;
pub mod claude_tab;
#[cfg(feature = "db")]
pub mod database;
pub mod dev;
pub mod export;
pub mod fs;
pub mod git;
pub mod http;
pub mod lsp;
pub mod markdown;
pub mod resources;
pub mod search;
pub mod settings;
pub mod tabs;
pub mod terminal;
pub mod tools;
pub mod update;
pub mod workspace;

use crate::error::{AppError, AppResult};

pub(crate) async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(AppError::internal)?
}

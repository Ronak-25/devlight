//! API testing tool commands. Nothing is set up until the first request is sent.

use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

use super::blocking;
use crate::error::{AppError, AppResult};
use crate::http::{self, HttpRequest, HttpResponse};

#[tauri::command]
pub async fn http_send(request: HttpRequest) -> AppResult<HttpResponse> {
    blocking(move || http::send(request)).await
}

/// Stops reading the response of request `id`; it then fails with "Request cancelled.".
#[tauri::command]
pub async fn http_cancel(id: u64) -> AppResult<()> {
    http::cancel(id);
    Ok(())
}

/// Picks a file to attach to a form-data body.
#[tauri::command]
pub async fn http_pick_file(app: AppHandle) -> AppResult<Option<String>> {
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog().file().set_title("Choose a File to Upload").blocking_pick_file()
    })
    .await
    .map_err(AppError::internal)?;
    Ok(picked.and_then(|p| p.into_path().ok()).map(|p| p.to_string_lossy().into_owned()))
}

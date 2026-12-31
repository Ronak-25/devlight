//! Small everyday helpers: pictures of Markdown documents, busy ports, files opened from outside,
//! and the `devlite` command.

use std::path::Path;

use tauri::State;

use super::blocking;
use crate::error::{AppError, AppResult};
use crate::ports::BusyPort;
use crate::state::{AppState, Ws};
use crate::share::{self, Share};
use crate::{images, opened, ports};

/// Keeps a pasted picture (base64) beside the document and gives its path from there.
#[tauri::command]
pub async fn image_save(doc: String, data: String, state: Ws) -> AppResult<String> {
    let roots = state.roots()?.as_slice().to_vec();
    blocking(move || images::save(&roots, Path::new(&doc), &data)).await
}

/// A picture on the web as a `data:` address. Only for a document whose reader asked for them.
#[tauri::command]
pub async fn image_fetch(url: String) -> AppResult<String> {
    blocking(move || images::fetch(&url)).await
}

#[tauri::command]
pub async fn ports_list() -> AppResult<Vec<BusyPort>> {
    blocking(ports::list).await
}

#[tauri::command]
pub async fn port_stop(port: u16, pid: u32, force: bool) -> AppResult<bool> {
    blocking(move || ports::stop(port, pid, force)).await
}

/// The files the user opened from outside in this project, once.
#[tauri::command]
pub async fn opened_files(app: State<'_, AppState>, state: Ws) -> AppResult<Vec<String>> {
    let root = state.root().ok_or(AppError::NoWorkspace)?;
    opened::take(&app, &root)
}

/// Installs the `devlite` command; gives the place it went to.
#[tauri::command]
pub async fn cli_install() -> AppResult<String> {
    blocking(|| opened::install_command().map(|p| p.to_string_lossy().into_owned())).await
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shares {
    shares: Vec<Share>,
    /// Public links can be made: `cloudflared` is installed.
    can_publish: bool,
}

#[tauri::command]
pub async fn port_shares() -> AppResult<Shares> {
    blocking(|| Ok(Shares { shares: share::list(), can_publish: share::tunnel_program().is_some() })).await
}

/// `public`: for anyone with the link. Otherwise for devices on the same network.
#[tauri::command]
pub async fn port_share(port: u16, public: bool) -> AppResult<Share> {
    blocking(move || share::start(port, public)).await
}

#[tauri::command]
pub async fn port_unshare(port: u16, public: bool) -> AppResult<()> {
    blocking(move || {
        share::stop(port, public);
        Ok(())
    })
    .await
}

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use tauri::ipc::Channel;
use tauri::State;

use super::blocking;
use crate::error::AppResult;
use crate::filesystem::index::{FileIndex, QuickOpenItem};
use crate::filesystem::search::{self, SearchEvent, SearchOptions};
use crate::state::{lock, AppState};

/// Fuzzy file search. Builds the index on first use (or after structural changes).
#[tauri::command]
pub async fn quick_open(
    query: String,
    limit: usize,
    state: State<'_, AppState>,
) -> AppResult<Vec<QuickOpenItem>> {
    let root = state.roots()?.primary()?.to_path_buf();
    let cached = {
        let slot = lock(&state.index)?;
        slot.current
            .as_ref()
            .filter(|i| !slot.dirty && i.root() == root)
            .cloned()
    };
    let index = match cached {
        Some(i) => i,
        None => {
            lock(&state.index)?.dirty = false;
            let build_root = root.clone();
            let started = std::time::Instant::now();
            let built = Arc::new(blocking(move || Ok(FileIndex::build(&build_root))).await?);
            log::info!("indexed {} files in {:?}", built.len(), started.elapsed());
            let mut slot = lock(&state.index)?;
            slot.current = Some(Arc::clone(&built));
            built
        }
    };
    let limit = limit.clamp(1, 200);
    blocking(move || Ok(index.query(&query, limit))).await
}

/// Streams results over `on_event`. Starting a search cancels the previous one.
#[tauri::command]
pub async fn search_text(
    options: SearchOptions,
    on_event: Channel<SearchEvent>,
    state: State<'_, AppState>,
) -> AppResult<()> {
    let root = state.roots()?.primary()?.to_path_buf();
    let cancel = Arc::new(AtomicBool::new(false));
    if let Some(prev) = lock(&state.search)?.replace(Arc::clone(&cancel)) {
        prev.store(true, Ordering::Relaxed);
    }
    blocking(move || {
        search::run(&root, &options, &cancel, &mut |event| {
            if on_event.send(event).is_err() {
                cancel.store(true, Ordering::Relaxed); // the WebView went away
            }
        });
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn cancel_search(state: State<'_, AppState>) -> AppResult<()> {
    if let Some(c) = lock(&state.search)?.take() {
        c.store(true, Ordering::Relaxed);
    }
    Ok(())
}

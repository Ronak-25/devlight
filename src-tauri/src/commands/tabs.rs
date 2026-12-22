//! Project tabs: several projects in one window, like browser tabs.
//!
//! Every tab is a page (webview) of its own, so each project keeps its own Explorer, editors,
//! terminals, Git state and language servers exactly as a window did before; the backend already
//! keys a project by page label (`Ws`). Switching tabs shows one page and hides the others.
//!
//! Lightweight by design: a tab restored at startup is only a name until it is first shown (no
//! page, no watcher); a tab in the background has its file watching stopped and rescans once
//! when it comes back. Nothing here polls.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use serde::{Deserialize, Serialize};
use tauri::webview::{Color, WebviewBuilder};
use tauri::{AppHandle, Emitter, LogicalPosition, Manager, State, WebviewUrl};

use crate::error::{AppError, AppResult};
use crate::filesystem::{path_guard, path_string};
use crate::state::{lock, AppState, CloseChain, CloseThen, WindowTabs};

pub const TABS_CHANGED_EVENT: &str = "project-tabs-changed";
pub const CLOSE_CHECK_EVENT: &str = "close-check";
pub const OPEN_INITIAL_EVENT: &str = "open-initial";
pub const RESUMED_EVENT: &str = "project-resumed";
const SESSION_KEY: &str = "session.projectTabs";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TabDto {
    label: String,
    name: String,
    root: String,
    active: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TabsDto {
    tabs: Vec<TabDto>,
    /// The page asking: lets it tell which tab is its own.
    me: String,
    /// The window's Claude tab.
    claude: super::claude_tab::ClaudeDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CloseCheck {
    reason: &'static str,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct SavedTabs {
    roots: Vec<String>,
    active: Option<usize>,
}

static NEXT_PAGE: AtomicU32 = AtomicU32::new(2);

fn display_name(path: &Path) -> String {
    path.file_name()
        .and_then(|n| n.to_str())
        .map_or_else(|| path.to_string_lossy().into_owned(), str::to_owned)
}

/// The window a page belongs to (also for pages not created yet).
pub fn window_of(app: &AppHandle, state: &AppState, page: &str) -> String {
    if let Some(w) = app.get_webview(page) {
        return w.window().label().to_owned();
    }
    lock(&state.tabs)
        .ok()
        .and_then(|t| {
            t.iter()
                .find(|(_, w)| w.order.iter().any(|l| l == page))
                .map(|(l, _)| l.clone())
        })
        .unwrap_or_else(|| page.to_owned())
}

pub(crate) fn with_tabs<T>(state: &AppState, window: &str, f: impl FnOnce(&mut WindowTabs) -> T) -> AppResult<T> {
    let mut all = lock(&state.tabs)?;
    let tabs = all.entry(window.to_owned()).or_insert_with(|| WindowTabs {
        pages: vec![window.to_owned()],
        ..WindowTabs::default()
    });
    Ok(f(tabs))
}

fn snapshot(state: &AppState, window: &str) -> AppResult<WindowTabs> {
    with_tabs(state, window, |t| t.clone())
}

fn dto(state: &AppState, tabs: &WindowTabs, me: &str) -> TabsDto {
    TabsDto {
        tabs: tabs
            .order
            .iter()
            .map(|label| {
                let folder = state.workspace(label).folder().unwrap_or_default();
                TabDto {
                    label: label.clone(),
                    name: display_name(&folder),
                    root: folder.to_string_lossy().into_owned(),
                    active: tabs.active.as_deref() == Some(label),
                }
            })
            .collect(),
        me: me.to_owned(),
        claude: super::claude_tab::dto(&tabs.claude),
    }
}

/// Tells every page of the window, updates the title, and remembers the main window's tabs.
pub(crate) fn broadcast(app: &AppHandle, state: &AppState, window: &str) -> AppResult<()> {
    let tabs = snapshot(state, window)?;
    for page in &tabs.pages {
        let _ = app.emit_to(page.as_str(), TABS_CHANGED_EVENT, dto(state, &tabs, page));
    }
    if let Some(w) = app.get_window(window) {
        let title = tabs
            .active
            .as_deref()
            .and_then(|a| state.workspace(a).folder())
            .map_or_else(|| "DevLite".to_owned(), |f| format!("{} — DevLite", display_name(&f)));
        let _ = w.set_title(&title);
    }
    if window == "main" {
        save_session(state, &tabs);
    }
    Ok(())
}

fn save_session(state: &AppState, tabs: &WindowTabs) {
    let roots: Vec<String> = tabs
        .order
        .iter()
        .filter_map(|l| state.workspace(l).folder())
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    let active = tabs.active.as_ref().and_then(|a| tabs.order.iter().position(|l| l == a));
    let saved = SavedTabs { roots, active };
    if let (Ok(json), Ok(db)) = (serde_json::to_string(&saved), state.db()) {
        if let Err(e) = db.kv_set(SESSION_KEY, &json) {
            log::warn!("could not save the project tabs: {e}");
        }
    }
}

/// At startup: the main window's tabs from last time. Only the active one opens (in the main
/// page); the others are names until clicked. `cli`: a folder given on the command line, which
/// opens (as a new tab, or the existing one) and becomes active.
pub fn restore_session(state: &AppState, cli: Option<PathBuf>) -> AppResult<()> {
    let saved: SavedTabs = state
        .db()?
        .kv_get(SESSION_KEY)?
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let mut roots: Vec<PathBuf> = saved
        .roots
        .iter()
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .collect();
    let mut active = saved
        .active
        .and_then(|i| saved.roots.get(i))
        .and_then(|r| roots.iter().position(|p| p.to_string_lossy() == r.as_str()));
    if let Some(cli) = cli.and_then(|p| path_guard::canonicalize_dir(&p).ok()) {
        active = Some(roots.iter().position(|p| *p == cli).unwrap_or_else(|| {
            roots.push(cli);
            roots.len() - 1
        }));
    }
    if roots.is_empty() {
        return Ok(());
    }
    let active = active.unwrap_or(0).min(roots.len() - 1);
    let mut order = Vec::with_capacity(roots.len());
    for (i, root) in roots.into_iter().enumerate() {
        let label = if i == active {
            "main".to_owned()
        } else {
            format!("main-p{}", NEXT_PAGE.fetch_add(1, Ordering::Relaxed))
        };
        *lock(&state.workspace(&label).initial_folder)? = Some(root);
        order.push(label);
    }
    with_tabs(state, "main", |t| {
        t.order = order;
        t.active = Some("main".to_owned());
    })
}

/// A page opened a folder: it becomes (or stays) a tab, and the active one.
pub fn on_opened(app: &AppHandle, state: &AppState, page: &str) -> AppResult<()> {
    let window = window_of(app, state, page);
    with_tabs(state, &window, |t| {
        if !t.order.iter().any(|l| l == page) {
            let at = t
                .active
                .as_ref()
                .and_then(|a| t.order.iter().position(|l| l == a))
                .map_or(t.order.len(), |i| i + 1);
            t.order.insert(at, page.to_owned());
        }
        t.active = Some(page.to_owned());
    })?;
    // A folder opened while the Claude tab was in front (File > Open Folder): the folder shows.
    super::claude_tab::deactivate(app, state, &window)?;
    broadcast(app, state, &window)
}

/// A page closed its folder: its tab goes. The next tab comes forward; a page of its own is
/// closed, the window's first page stays (hidden, ready for the next tab, or as the welcome page).
pub fn on_closed(app: &AppHandle, state: &AppState, page: &str) -> AppResult<()> {
    let window = window_of(app, state, page);
    let next = with_tabs(state, &window, |t| {
        let i = t.order.iter().position(|l| l == page)?;
        t.order.remove(i);
        if t.active.as_deref() != Some(page) {
            return t.active.clone();
        }
        let next = t.order.get(i).or_else(|| t.order.get(i.wrapping_sub(1))).cloned();
        t.active.clone_from(&next);
        next
    })?;
    match next {
        Some(next) => show(app, state, &window, &next)?,
        // No tab left: the window's first page shows its welcome screen.
        None => {
            if page != window {
                show_page(app, state, &window, &window)?;
            }
        }
    }
    if page != window {
        drop_page(app, state, &window, page);
    }
    broadcast(app, state, &window)
}

fn drop_page(app: &AppHandle, state: &AppState, window: &str, page: &str) {
    let _ = with_tabs(state, window, |t| {
        t.pages.retain(|l| l != page);
        t.ready.retain(|l| l != page);
    });
    if let Some(ws) = state.remove_workspace(page) {
        std::thread::spawn(move || {
            let _ = ws.close();
        });
    }
    if let Some(w) = app.get_webview(page) {
        let _ = w.close();
    }
}

/// Makes `page` the active tab of `window`, creating its page if needed.
fn show(app: &AppHandle, state: &AppState, window: &str, page: &str) -> AppResult<()> {
    with_tabs(state, window, |t| t.active = Some(page.to_owned()))?;
    if app.get_webview(page).is_none() {
        create_page(app, state, window, page)?;
        // It comes to the front when it has loaded (`project_page_ready`), so the old page
        // stays on screen meanwhile instead of a blank one.
        return Ok(());
    }
    show_page(app, state, window, page)
}

/// Shows `page`, hides the window's other pages, and moves file watching to it.
fn show_page(app: &AppHandle, state: &AppState, window: &str, page: &str) -> AppResult<()> {
    let tabs = snapshot(state, window)?;
    if let Some(w) = app.get_webview(page) {
        let _ = w.show();
        let _ = w.set_focus();
    }
    for other in tabs.pages.iter().filter(|l| *l != page) {
        if let Some(w) = app.get_webview(other) {
            let _ = w.hide();
        }
        pause(state, other);
    }
    resume(app, state, page);
    Ok(())
}

fn create_page(app: &AppHandle, state: &AppState, window: &str, page: &str) -> AppResult<()> {
    let win = app
        .get_window(window)
        .ok_or_else(|| AppError::NotFound("window".into()))?;
    let scale = win.scale_factor().map_err(AppError::internal)?;
    let size = win.inner_size().map_err(AppError::internal)?.to_logical::<f64>(scale);
    let builder = WebviewBuilder::new(page, WebviewUrl::App("index.html".into()))
        .auto_resize()
        .background_color(Color(0x1b, 0x1d, 0x21, 0xff));
    let webview = win
        .add_child(builder, LogicalPosition::new(0.0, 0.0), size)
        .map_err(AppError::internal)?;
    let _ = webview.hide();
    with_tabs(state, window, |t| {
        if !t.pages.iter().any(|l| l == page) {
            t.pages.push(page.to_owned());
        }
    })?;
    Ok(())
}

fn pause(state: &AppState, page: &str) {
    let ws = state.workspace(page);
    if ws.root().is_none() {
        return;
    }
    let stopped = lock(&ws.watcher).map(|mut w| w.take().is_some()).unwrap_or(false);
    if stopped {
        ws.paused.store(true, Ordering::Relaxed);
    }
}

fn resume(app: &AppHandle, state: &AppState, page: &str) {
    let ws = state.workspace(page);
    if !ws.paused.swap(false, Ordering::Relaxed) {
        return;
    }
    let Some(root) = ws.root() else { return };
    super::workspace::start_watching(app, page, &ws, &root);
    if let Ok(mut slot) = lock(&ws.index) {
        slot.dirty = true;
    }
    // Changes made while it was in the background: one rescan.
    let _ = app.emit_to(page, RESUMED_EVENT, ());
}

/// Opens `path` as a tab of the calling page's window: the tab that has it already comes
/// forward (in any window); otherwise a new tab, reusing the window's spare page if it has one.
pub fn open_in_tab(app: &AppHandle, state: &AppState, from: &str, path: &Path) -> AppResult<()> {
    let root = path_guard::canonicalize_dir(path)?;
    path_string(&root)?;
    let window = window_of(app, state, from);

    let existing = {
        let all = lock(&state.tabs)?;
        all.iter().find_map(|(w, t)| {
            t.order
                .iter()
                .find(|l| state.workspace(l).folder().as_deref() == Some(root.as_path()))
                .map(|l| (w.clone(), l.clone()))
        })
    };
    if let Some((w, label)) = existing {
        super::claude_tab::deactivate(app, state, &w)?;
        show(app, state, &w, &label)?;
        if let Some(win) = app.get_window(&w) {
            let _ = win.unminimize();
            let _ = win.set_focus();
        }
        return broadcast(app, state, &w);
    }

    let tabs = snapshot(state, &window)?;
    let spare = tabs
        .pages
        .iter()
        .find(|l| !tabs.order.contains(l) && state.workspace(l).folder().is_none())
        .cloned();
    let label = spare
        .clone()
        .unwrap_or_else(|| format!("{window}-p{}", NEXT_PAGE.fetch_add(1, Ordering::Relaxed)));
    *lock(&state.workspace(&label).initial_folder)? = Some(root);
    with_tabs(state, &window, |t| {
        let at = t
            .active
            .as_ref()
            .and_then(|a| t.order.iter().position(|l| l == a))
            .map_or(t.order.len(), |i| i + 1);
        t.order.insert(at, label.clone());
    })?;
    super::claude_tab::deactivate(app, state, &window)?;
    show(app, state, &window, &label)?;
    if spare.is_some() {
        // The spare page has loaded already: tell it to open its folder.
        let _ = app.emit_to(label.as_str(), OPEN_INITIAL_EVENT, ());
    }
    broadcast(app, state, &window)
}

// ---- Closing windows and quitting ---------------------------------------------------------------

/// Asks the next page of the chain to settle its unsaved work, or finishes.
fn advance(app: &AppHandle, state: &AppState) {
    loop {
        let step = {
            let Ok(mut chain) = lock(&state.closing) else { return };
            let Some(c) = chain.as_mut() else { return };
            match c.pending.pop_front() {
                Some(page) => Ok((page, c.then.clone())),
                None => Err(chain.take().map(|c| c.then)),
            }
        };
        match step {
            Ok((page, then)) => {
                let ready = lock(&state.tabs)
                    .map(|t| t.values().any(|w| w.ready.contains(&page)))
                    .unwrap_or(false);
                // A page that never loaded has nothing to save.
                if !ready || app.get_webview(&page).is_none() {
                    continue;
                }
                let reason = if then == CloseThen::Quit { "quit" } else { "window" };
                if app.emit_to(page.as_str(), CLOSE_CHECK_EVENT, CloseCheck { reason }).is_err() {
                    continue;
                }
                return;
            }
            Err(Some(CloseThen::DestroyWindow(w))) => {
                if let Some(win) = app.get_window(&w) {
                    let _ = win.destroy();
                }
                return;
            }
            Err(Some(CloseThen::Quit)) => {
                app.exit(0);
                return;
            }
            Err(None) => return,
        }
    }
}

fn pages_of(state: &AppState, window: &str) -> Vec<String> {
    let tabs = snapshot(state, window).unwrap_or_default();
    // The active page first, so the project in front is asked first.
    let mut pages: Vec<String> = tabs.active.iter().cloned().collect();
    pages.extend(tabs.pages.iter().filter(|l| Some(*l) != tabs.active.as_ref()).cloned());
    pages
}

/// The window's close button: every project tab settles its unsaved work, then it closes.
pub fn start_window_close(app: &AppHandle, window: &str) {
    let state = app.state::<AppState>();
    let pending: VecDeque<String> = pages_of(&state, window).into();
    if let Ok(mut c) = lock(&state.closing) {
        *c = Some(CloseChain {
            pending,
            then: CloseThen::DestroyWindow(window.to_owned()),
        });
    }
    advance(app, &state);
}

/// Quit: every page of every window, the front window first, then the app exits.
pub fn start_quit(app: &AppHandle, front: Option<&str>) {
    let state = app.state::<AppState>();
    let mut windows: Vec<String> = app.webview_windows().into_keys().collect();
    windows.sort_by_key(|w| Some(w.as_str()) != front);
    let pending: VecDeque<String> = windows.iter().flat_map(|w| pages_of(&state, w)).collect();
    if let Ok(mut c) = lock(&state.closing) {
        *c = Some(CloseChain {
            pending,
            then: CloseThen::Quit,
        });
    }
    advance(app, &state);
}

/// The active page of the window in front (where menu commands go).
pub fn front_page(app: &AppHandle) -> Option<String> {
    let windows = app.webview_windows();
    let window = windows
        .iter()
        .find(|(_, w)| w.is_focused().unwrap_or(false))
        .or_else(|| windows.iter().next())
        .map(|(label, _)| label.clone())?;
    let state = app.state::<AppState>();
    let active = snapshot(&state, &window).ok().and_then(|t| t.active);
    Some(active.filter(|a| app.get_webview(a).is_some()).unwrap_or(window))
}

/// A window is gone: so are the projects of all its tabs.
pub fn on_window_destroyed(state: &AppState, window: &str) {
    let tabs = lock(&state.tabs).ok().and_then(|mut t| t.remove(window));
    let mut labels: Vec<String> = vec![window.to_owned()];
    if let Some(t) = tabs {
        labels.extend(t.pages);
        labels.extend(t.order);
    }
    labels.sort();
    labels.dedup();
    for label in labels {
        if let Some(ws) = state.remove_workspace(&label) {
            std::thread::spawn(move || {
                if let Err(e) = ws.close() {
                    log::warn!("closing the project of {label}: {e}");
                }
            });
        }
    }
}

// ---- Commands ----------------------------------------------------------------------------------

#[tauri::command]
pub async fn project_tabs(app: AppHandle, state: State<'_, AppState>, webview: tauri::Webview) -> AppResult<TabsDto> {
    let window = window_of(&app, &state, webview.label());
    let tabs = snapshot(&state, &window)?;
    Ok(dto(&state, &tabs, webview.label()))
}

/// The page has loaded. A page created for a tab comes to the front now, if still wanted.
#[tauri::command]
pub async fn project_page_ready(app: AppHandle, state: State<'_, AppState>, webview: tauri::Webview) -> AppResult<()> {
    let page = webview.label().to_owned();
    let window = window_of(&app, &state, &page);
    let active = with_tabs(&state, &window, |t| {
        if !t.pages.contains(&page) {
            t.pages.push(page.clone());
        }
        if !t.ready.contains(&page) {
            t.ready.push(page.clone());
        }
        t.active.clone()
    })?;
    if active.as_deref() == Some(page.as_str()) && page != window {
        show_page(&app, &state, &window, &page)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn project_tab_switch(label: String, app: AppHandle, state: State<'_, AppState>, webview: tauri::Webview) -> AppResult<()> {
    let window = window_of(&app, &state, webview.label());
    if !snapshot(&state, &window)?.order.contains(&label) {
        return Err(AppError::NotFound("project tab".into()));
    }
    super::claude_tab::deactivate(&app, &state, &window)?;
    show(&app, &state, &window, &label)?;
    broadcast(&app, &state, &window)
}

/// Moves a tab to a new place in the strip (drag and drop).
#[tauri::command]
pub async fn project_tab_move(label: String, to: usize, app: AppHandle, state: State<'_, AppState>, webview: tauri::Webview) -> AppResult<()> {
    let window = window_of(&app, &state, webview.label());
    with_tabs(&state, &window, |t| {
        if let Some(i) = t.order.iter().position(|l| *l == label) {
            let tab = t.order.remove(i);
            t.order.insert(to.min(t.order.len()), tab);
        }
    })?;
    broadcast(&app, &state, &window)
}

/// The × of a tab. A tab never shown closes at once; a page asks itself first (unsaved files,
/// running terminals) and closes its folder, which removes the tab.
#[tauri::command]
pub async fn project_tab_close(label: String, app: AppHandle, state: State<'_, AppState>, webview: tauri::Webview) -> AppResult<()> {
    let window = window_of(&app, &state, webview.label());
    if !snapshot(&state, &window)?.order.contains(&label) {
        return Ok(());
    }
    let loaded = app.get_webview(&label).is_some()
        && snapshot(&state, &window)?.ready.contains(&label);
    if !loaded {
        if label == window {
            // The first page has not loaded yet: just forget its folder.
            lock(&state.workspace(&label).initial_folder)?.take();
        }
        return on_closed(&app, &state, &label);
    }
    app.emit_to(label.as_str(), CLOSE_CHECK_EVENT, CloseCheck { reason: "tab" })
        .map_err(AppError::internal)
}

/// A page needs the user (unsaved changes): bring its tab to the front.
#[tauri::command]
pub async fn project_show_self(app: AppHandle, state: State<'_, AppState>, webview: tauri::Webview) -> AppResult<()> {
    let page = webview.label().to_owned();
    let window = window_of(&app, &state, &page);
    if snapshot(&state, &window)?.order.contains(&page) {
        super::claude_tab::deactivate(&app, &state, &window)?;
        show(&app, &state, &window, &page)?;
        broadcast(&app, &state, &window)?;
    }
    if let Some(w) = app.get_window(&window) {
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
    Ok(())
}

/// The answer of a page asked to settle its unsaved work for a window close or quit.
#[tauri::command]
pub async fn close_check_reply(ok: bool, app: AppHandle, state: State<'_, AppState>) -> AppResult<()> {
    if !ok {
        lock(&state.closing)?.take();
        return Ok(());
    }
    advance(&app, &state);
    Ok(())
}

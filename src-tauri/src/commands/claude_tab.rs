//! The Claude tab: the official claude.ai site in a webview of its own, beside the project tabs.
//!
//! It is loaded like a browser tab. DevLite adds no script to it, and it cannot call DevLite's
//! commands: Tauri refuses IPC from a remote origin unless a capability names that origin under
//! `remote`, and DevLite's capability names none. Its cookies and storage live in a WebKit data
//! store of their own (macOS 14 and later; older versions use the default store), so the sign-in
//! survives restarts and is kept apart from DevLite's own pages.
//!
//! Lightweight: the webview is created the first time the tab is opened (never at startup),
//! hidden while a project tab is in front (WebKit then throttles the page), and destroyed when
//! the tab is closed, which ends its WebKit processes. Nothing polls: the only request DevLite
//! itself makes is one reachability check when the tab opens or is retried.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::webview::{
    Color, DownloadEvent, NewWindowFeatures, NewWindowResponse, PageLoadEvent, PermissionKind,
    PermissionResponse, WebviewBuilder,
};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, State, Url, WebviewUrl, Wry};

use super::tabs;
use crate::error::{AppError, AppResult};
use crate::state::{lock, AppState, ClaudeTab};

/// Where the tab starts.
pub const HOME: &str = "https://claude.ai/new";
/// A download of the Claude tab finished (or failed).
pub const DOWNLOAD_EVENT: &str = "claude-download";
/// The WebKit data store of the Claude tab. The same id every run, so the sign-in persists.
const PROFILE: [u8; 16] = *b"devlite.claude.1";
/// Sites of the Claude tab itself. Any other site opened from it goes to the default browser.
const OWN_SITES: [&str; 3] = ["claude.ai", "claude.com", "anthropic.com"];

/// The label of a window's Claude webview.
pub fn label(window: &str) -> String {
    format!("{window}--claude")
}

/// The Claude tab, as the pages of the window see it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeDto {
    open: bool,
    active: bool,
    error: Option<String>,
}

pub fn dto(tab: &ClaudeTab) -> ClaudeDto {
    ClaudeDto {
        open: tab.open,
        active: tab.active,
        error: tab.error.clone(),
    }
}

/// Where the tab sits: its distance from each edge of the window, in logical pixels. The page
/// measures it (under the top bar, above the status bar); the window's size does the rest.
#[derive(Debug, Clone, Copy, Default, PartialEq, Deserialize)]
pub struct Insets {
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
    pub left: f64,
}

impl Insets {
    fn checked(self) -> AppResult<Self> {
        let ok = |v: f64| v.is_finite() && (0.0..=4000.0).contains(&v);
        if [self.top, self.right, self.bottom, self.left].into_iter().all(ok) {
            Ok(self)
        } else {
            Err(AppError::Unsupported("the Claude tab's position is out of range".into()))
        }
    }
}

/// Whether a URL is one of the Claude tab's own sites (https only).
pub fn is_own_site(url: &Url) -> bool {
    url.scheme() == "https"
        && url.host_str().is_some_and(|host| {
            OWN_SITES.iter().any(|site| {
                host == *site || host.strip_suffix(site).is_some_and(|rest| rest.ends_with('.'))
            })
        })
}

/// Whether the webview may load a URL. WebKit asks for every frame, so the pages that claude.ai
/// embeds (its sign-in checks, payments) must load too: web URLs are allowed, as in a browser.
/// `javascript:` runs in the page's own origin, as in a browser. A mail link goes to the mail
/// app; other schemes (apps on this Mac, local files) are refused.
fn may_load(url: &Url) -> bool {
    match url.scheme() {
        "https" | "http" | "about" | "blob" | "data" | "javascript" => true,
        "mailto" => {
            open_outside(url.as_str());
            false
        }
        other => {
            log::info!("Claude tab: refused a {other}: link");
            false
        }
    }
}

/// What to do with a link or script that asks for a new window.
#[derive(Debug, PartialEq, Eq)]
enum NewWindow {
    /// A window of its own that shares the tab's sign-in: Claude's own pages, and sign-in or
    /// connection pop-ups (sized by the page), which talk back to the page that opened them.
    Popup,
    /// The default browser.
    Browser,
    Refuse,
}

fn new_window(url: &Url, popup_sized: bool) -> NewWindow {
    if is_own_site(url) || url.as_str() == "about:blank" {
        NewWindow::Popup
    } else if !matches!(url.scheme(), "https" | "http" | "mailto") {
        NewWindow::Refuse
    } else if popup_sized {
        NewWindow::Popup
    } else {
        NewWindow::Browser
    }
}

fn open_outside(url: &str) {
    let url = url.to_owned();
    std::thread::spawn(move || {
        if let Err(e) = super::markdown::open_in_browser(&url) {
            log::warn!("Claude tab: could not open a link in the browser: {e}");
        }
    });
}

/// Held while the tab's state and its view's visibility change together. Commands run in
/// parallel (a menu closing over the tab and a project switch arrive at once), so without it a
/// "show again" could land after the switch hid the tab. Never taken on the main thread.
static VISIBILITY: Mutex<()> = Mutex::new(());

fn visibility() -> std::sync::MutexGuard<'static, ()> {
    VISIBILITY.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Downloads in progress: their URL and the file they are saved to.
static DOWNLOADS: LazyLock<Mutex<HashMap<String, PathBuf>>> = LazyLock::new(Mutex::default);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadDone {
    name: String,
    ok: bool,
}

fn on_download(webview: &tauri::Webview, event: DownloadEvent<'_>) -> bool {
    match event {
        // WebKit has already picked a free name in ~/Downloads.
        DownloadEvent::Requested { url, destination } => {
            if let Ok(mut d) = DOWNLOADS.lock() {
                d.insert(url.to_string(), destination.clone());
            }
            true
        }
        DownloadEvent::Finished { url, success, .. } => {
            let path = DOWNLOADS.lock().ok().and_then(|mut d| d.remove(url.as_str()));
            let name = path
                .as_deref()
                .and_then(|p| p.file_name())
                .map_or_else(|| "the file".to_owned(), |n| n.to_string_lossy().into_owned());
            if !success {
                log::warn!("Claude tab: a download failed");
            }
            let window = webview.window().label().to_owned();
            let app = webview.app_handle();
            let state = app.state::<AppState>();
            for page in pages_of(&state, &window) {
                let done = DownloadDone { name: name.clone(), ok: success };
                let _ = app.emit_to(page.as_str(), DOWNLOAD_EVENT, done);
            }
            true
        }
        _ => true,
    }
}

fn pages_of(state: &AppState, window: &str) -> Vec<String> {
    lock(&state.tabs)
        .ok()
        .and_then(|t| t.get(window).map(|w| w.awake_pages(window).cloned().collect()))
        .unwrap_or_else(|| vec![window.to_owned()])
}

/// One request: can claude.ai be reached? `None` if it can (any answer below 500 counts: a
/// page that asks a program to prove it is a browser is up). Otherwise the message to show.
fn reachability() -> Option<String> {
    use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
    let tls = TlsConfig::builder()
        .provider(TlsProvider::NativeTls)
        .root_certs(RootCerts::PlatformVerifier)
        .build();
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .timeout_global(Some(Duration::from_secs(12)))
        .user_agent("DevLite")
        .tls_config(tls)
        .build()
        .into();
    match agent.head("https://claude.ai/").call() {
        Ok(response) if response.status().as_u16() >= 500 => Some(format!(
            "claude.ai is not available right now (HTTP {}). Try again in a moment.",
            response.status().as_u16()
        )),
        Ok(_) => None,
        Err(ureq::Error::Timeout(_)) => Some(
            "claude.ai did not answer in time. Check your internet connection, then try again.".into(),
        ),
        Err(e) => {
            log::info!("Claude tab: claude.ai unreachable: {e}");
            Some("DevLite could not reach claude.ai. Check your internet connection, then try again.".into())
        }
    }
}

/// Checks in the background; a failure replaces the page with a message and Retry.
fn check(app: &AppHandle, window: &str) {
    let app = app.clone();
    let window = window.to_owned();
    std::thread::spawn(move || {
        let Some(problem) = reachability() else { return };
        let state = app.state::<AppState>();
        let _shown = visibility();
        let still_open = tabs::with_tabs(&state, &window, |t| {
            if t.claude.open {
                t.claude.error = Some(problem);
            }
            t.claude.open
        });
        if still_open.unwrap_or(false) {
            if let Some(w) = app.get_webview(&label(&window)) {
                let _ = w.hide();
            }
            let _ = tabs::broadcast(&app, &state, &window);
        }
    });
}

fn create(app: &AppHandle, window: &str, insets: Insets) -> AppResult<()> {
    let win = app
        .get_window(window)
        .ok_or_else(|| AppError::NotFound("window".into()))?;
    let url: Url = HOME.parse().map_err(AppError::internal)?;
    let builder = WebviewBuilder::<Wry>::new(label(window), WebviewUrl::External(url))
        .background_color(Color(0x1b, 0x1d, 0x21, 0xff))
        .profile_identifier(PROFILE)
        // Files dropped on the page go to claude.ai (attachments), not to DevLite.
        .disable_drag_drop_handler()
        .background_throttling(BackgroundThrottlingPolicy::Suspend)
        .on_navigation(may_load)
        .on_new_window(|url, features: NewWindowFeatures| {
            match new_window(&url, features.size().is_some()) {
                NewWindow::Popup => NewWindowResponse::Allow,
                NewWindow::Browser => {
                    open_outside(url.as_str());
                    NewWindowResponse::Deny
                }
                NewWindow::Refuse => NewWindowResponse::Deny,
            }
        })
        .on_download(|webview, event| on_download(&webview, event))
        .on_page_load(|webview, payload| {
            if payload.event() == PageLoadEvent::Started {
                let host = payload.url().host_str().unwrap_or("").to_owned();
                log::info!("Claude tab ({}): page load started ({host})", webview.label());
            }
        })
        // DevLite asks macOS for no microphone or camera access, so voice and video are
        // declined here rather than failing inside WebKit.
        .on_permission_request(|_, kind| match kind {
            PermissionKind::Microphone | PermissionKind::Camera => PermissionResponse::Deny,
            _ => PermissionResponse::Default,
        });
    let (position, size) = bounds(&win, insets)?;
    win.add_child(builder, position, size).map_err(AppError::internal)?;
    log::info!("Claude tab: created in window {window}");
    Ok(())
}

fn bounds(win: &tauri::Window, insets: Insets) -> AppResult<(LogicalPosition<f64>, LogicalSize<f64>)> {
    let scale = win.scale_factor().map_err(AppError::internal)?;
    let size = win.inner_size().map_err(AppError::internal)?.to_logical::<f64>(scale);
    let width = (size.width - insets.left - insets.right).max(1.0);
    let height = (size.height - insets.top - insets.bottom).max(1.0);
    Ok((LogicalPosition::new(insets.left, insets.top), LogicalSize::new(width, height)))
}

/// Puts the webview where the page measured, for the window's current size.
fn place(app: &AppHandle, window: &str, insets: Insets) {
    let (Some(win), Some(webview)) = (app.get_window(window), app.get_webview(&label(window))) else {
        return;
    };
    if let Ok((position, size)) = bounds(&win, insets) {
        let _ = webview.set_position(position);
        let _ = webview.set_size(size);
    }
}

/// Puts the tab's view above the project pages. A project opened after the tab was created
/// has its page added above it; moving the view to the front again (AppKit's `addSubview` on
/// a view the window already holds) keeps the tab visible. It keeps its page and its state.
fn bring_forward(app: &AppHandle, window: &str) {
    if let (Some(win), Some(webview)) = (app.get_window(window), app.get_webview(&label(window))) {
        if let Err(e) = webview.reparent(&win) {
            log::warn!("Claude tab: could not bring it to the front: {e}");
        }
    }
}

/// The window was resized: the tab keeps its distance from the edges.
pub fn on_resized(app: &AppHandle, window: &str) {
    if app.get_webview(&label(window)).is_none() {
        return;
    }
    let state = app.state::<AppState>();
    if let Ok(insets) = tabs::with_tabs(&state, window, |t| t.claude.insets) {
        place(app, window, insets);
    }
}

/// A project tab comes to the front: the Claude tab steps back (hidden, kept as it is).
pub fn deactivate(app: &AppHandle, state: &AppState, window: &str) -> AppResult<()> {
    let _shown = visibility();
    let was_active = tabs::with_tabs(state, window, |t| std::mem::replace(&mut t.claude.active, false))?;
    if was_active {
        if let Some(w) = app.get_webview(&label(window)) {
            let _ = w.hide();
        }
    }
    Ok(())
}

fn open(app: &AppHandle, state: &AppState, window: &str, insets: Insets) -> AppResult<()> {
    let insets = insets.checked()?;
    let shown = visibility();
    let first = app.get_webview(&label(window)).is_none();
    let error = tabs::with_tabs(state, window, |t| {
        t.claude.open = true;
        t.claude.active = true;
        t.claude.insets = insets;
        if first {
            t.claude.error = None;
        }
        t.claude.error.clone()
    })?;
    if first {
        create(app, window, insets)?;
        check(app, window);
    } else {
        place(app, window, insets);
        bring_forward(app, window);
    }
    if error.is_none() {
        if let Some(w) = app.get_webview(&label(window)) {
            let _ = w.show();
            let _ = w.set_focus();
        }
    }
    drop(shown);
    tabs::broadcast(app, state, window)
}

fn close(app: &AppHandle, state: &AppState, window: &str) -> AppResult<()> {
    let shown = visibility();
    let active = tabs::with_tabs(state, window, |t| {
        let insets = t.claude.insets;
        t.claude = ClaudeTab { insets, ..ClaudeTab::default() };
        t.active.clone()
    })?;
    if let Some(w) = app.get_webview(&label(window)) {
        let _ = w.close();
        log::info!("Claude tab: closed in window {window}");
    }
    drop(shown);
    // The keyboard goes back to the project in front (or the welcome page).
    if let Some(page) = app.get_webview(active.as_deref().unwrap_or(window)) {
        let _ = page.set_focus();
    }
    tabs::broadcast(app, state, window)
}

// ---- Commands ----------------------------------------------------------------------------------

/// Opens the Claude tab of the calling page's window (creating it the first time) and brings it
/// to the front. `insets`: where it goes, measured by the page.
#[tauri::command]
pub async fn claude_tab_open(insets: Insets, app: AppHandle, state: State<'_, AppState>, webview: tauri::Webview) -> AppResult<()> {
    let window = tabs::window_of(&app, &state, webview.label());
    open(&app, &state, &window, insets)
}

/// The × of the Claude tab: its webview goes, with its WebKit processes. The sign-in stays.
#[tauri::command]
pub async fn claude_tab_close(app: AppHandle, state: State<'_, AppState>, webview: tauri::Webview) -> AppResult<()> {
    let window = tabs::window_of(&app, &state, webview.label());
    close(&app, &state, &window)
}

/// Retry / Reload: loads the page again (Claude's home if it was on another site) and checks
/// the connection again.
#[tauri::command]
pub async fn claude_tab_reload(app: AppHandle, state: State<'_, AppState>, webview: tauri::Webview) -> AppResult<()> {
    let window = tabs::window_of(&app, &state, webview.label());
    let Some(page) = app.get_webview(&label(&window)) else {
        return Ok(());
    };
    let shown = visibility();
    let active = tabs::with_tabs(&state, &window, |t| {
        t.claude.error = None;
        t.claude.active
    })?;
    let home: Url = HOME.parse().map_err(AppError::internal)?;
    match page.url() {
        Ok(url) if is_own_site(&url) => page.reload().map_err(AppError::internal)?,
        _ => page.navigate(home).map_err(AppError::internal)?,
    }
    if active {
        let _ = page.show();
        let _ = page.set_focus();
    }
    drop(shown);
    check(&app, &window);
    tabs::broadcast(&app, &state, &window)
}

/// The Claude tab steps back (it stays loaded) and the page behind it comes forward: the
/// Welcome tab, when no project is open (a project tab switches with `project_tab_switch`).
#[tauri::command]
pub async fn claude_tab_hide(app: AppHandle, state: State<'_, AppState>, webview: tauri::Webview) -> AppResult<()> {
    let window = tabs::window_of(&app, &state, webview.label());
    deactivate(&app, &state, &window)?;
    let active = tabs::with_tabs(&state, &window, |t| t.active.clone())?;
    if let Some(page) = app.get_webview(active.as_deref().unwrap_or(&window)) {
        let _ = page.set_focus();
    }
    tabs::broadcast(&app, &state, &window)
}

/// A menu or dialog of the page opens over the Claude tab. The tab is a native view drawn
/// above the page, so it steps aside while that is open, then comes back as it was.
#[tauri::command]
pub async fn claude_tab_cover(covered: bool, app: AppHandle, state: State<'_, AppState>, webview: tauri::Webview) -> AppResult<()> {
    let window = tabs::window_of(&app, &state, webview.label());
    let _shown = visibility();
    let showing = tabs::with_tabs(&state, &window, |t| t.claude.active && t.claude.error.is_none())?;
    if let (true, Some(page)) = (showing, app.get_webview(&label(&window))) {
        if covered {
            let _ = page.hide();
        } else {
            let _ = page.show();
            let _ = page.set_focus();
        }
    }
    Ok(())
}

/// Opens the page the tab shows (or Claude's home) in the default browser.
#[tauri::command]
pub async fn claude_tab_open_in_browser(app: AppHandle, state: State<'_, AppState>, webview: tauri::Webview) -> AppResult<()> {
    let window = tabs::window_of(&app, &state, webview.label());
    let url = app
        .get_webview(&label(&window))
        .and_then(|w| w.url().ok())
        .filter(is_own_site)
        .map_or_else(|| HOME.to_owned(), |u| u.to_string());
    super::blocking(move || super::markdown::open_in_browser(&url)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(s: &str) -> Url {
        s.parse().unwrap()
    }

    #[test]
    fn own_sites() {
        assert!(is_own_site(&url("https://claude.ai/new")));
        assert!(is_own_site(&url("https://www.anthropic.com/legal")));
        assert!(is_own_site(&url("https://support.claude.com/x")));
        assert!(!is_own_site(&url("http://claude.ai/")), "https only");
        assert!(!is_own_site(&url("https://evilclaude.ai/")));
        assert!(!is_own_site(&url("https://claude.ai.evil.com/")));
        assert!(!is_own_site(&url("https://example.com/?claude.ai")));
    }

    #[test]
    fn what_loads_in_the_tab() {
        assert!(may_load(&url("https://claude.ai/chat/1")));
        assert!(may_load(&url("https://challenges.cloudflare.com/x")), "frames claude.ai embeds");
        assert!(may_load(&url("about:blank")));
        assert!(may_load(&url("blob:https://claude.ai/123")));
        assert!(!may_load(&url("file:///etc/passwd")));
        assert!(!may_load(&url("vscode://open")));
        assert!(may_load(&url("javascript:void(0)")), "the page's own script, as in a browser");
    }

    #[test]
    fn new_windows() {
        assert_eq!(new_window(&url("https://claude.ai/chat/1"), false), NewWindow::Popup);
        assert_eq!(new_window(&url("about:blank"), true), NewWindow::Popup);
        assert_eq!(new_window(&url("https://accounts.example.com/oauth"), true), NewWindow::Popup);
        assert_eq!(new_window(&url("https://github.com/a/b"), false), NewWindow::Browser);
        assert_eq!(new_window(&url("file:///tmp/x"), true), NewWindow::Refuse);
        assert_eq!(new_window(&url("vscode://x"), false), NewWindow::Refuse);
    }

    #[test]
    fn insets_are_checked() {
        let ok = Insets { top: 40.0, right: 0.0, bottom: 24.0, left: 0.0 };
        assert!(ok.checked().is_ok());
        assert!(Insets { top: -1.0, ..ok }.checked().is_err());
        assert!(Insets { bottom: f64::NAN, ..ok }.checked().is_err());
        assert!(Insets { left: 1e9, ..ok }.checked().is_err());
    }

    #[test]
    fn labels() {
        assert_eq!(label("main"), "main--claude");
        assert_eq!(label("window-2"), "window-2--claude");
    }
}

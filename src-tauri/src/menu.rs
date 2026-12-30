//! Native application menu (macOS).
//!
//! The default Tauri menu binds ⌘W to "Close Window" and ⌘Z to the WebView's native undo,
//! which would bypass the editor. This menu keeps only items that are safe for a code editor
//! and routes Quit through the frontend so unsaved changes are handled first.

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{App, AppHandle, Emitter, Manager};

/// File → Open Folder… (in the front window; a window with a project opens it in a new one).
pub const OPEN_FOLDER_EVENT: &str = "menu-open-folder";

/// DevLite → Settings… (⌘,), in the project tab in front.
pub const SETTINGS_EVENT: &str = "menu-settings";

pub fn install(app: &App) -> tauri::Result<()> {
    if !cfg!(target_os = "macos") {
        return Ok(());
    }
    let h = app.handle();
    let quit = MenuItem::with_id(h, "quit", "Quit DevLite", true, Some("CmdOrCtrl+Q"))?;
    let settings = MenuItem::with_id(h, "settings", "Settings…", true, Some("CmdOrCtrl+,"))?;
    let app_menu = Submenu::with_items(
        h,
        "DevLite",
        true,
        &[
            &PredefinedMenuItem::about(h, None, None)?,
            &PredefinedMenuItem::separator(h)?,
            &settings,
            &PredefinedMenuItem::separator(h)?,
            &PredefinedMenuItem::hide(h, None)?,
            &PredefinedMenuItem::hide_others(h, None)?,
            &PredefinedMenuItem::show_all(h, None)?,
            &PredefinedMenuItem::separator(h)?,
            &quit,
        ],
    )?;
    let new_window = MenuItem::with_id(h, "new-window", "New Window", true, Some("CmdOrCtrl+Shift+N"))?;
    let open_folder = MenuItem::with_id(h, "open-folder", "Open Folder…", true, Some("CmdOrCtrl+O"))?;
    let file = Submenu::with_items(
        h,
        "File",
        true,
        &[&new_window, &PredefinedMenuItem::separator(h)?, &open_folder],
    )?;
    let edit = Submenu::with_items(
        h,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::cut(h, None)?,
            &PredefinedMenuItem::copy(h, None)?,
            &PredefinedMenuItem::paste(h, None)?,
            &PredefinedMenuItem::select_all(h, None)?,
        ],
    )?;
    let window = Submenu::with_items(
        h,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(h, None)?,
            &PredefinedMenuItem::fullscreen(h, None)?,
        ],
    )?;
    app.set_menu(Menu::with_items(h, &[&app_menu, &file, &edit, &window])?)?;
    app.on_menu_event(|app, event| match event.id().as_ref() {
        // One window at a time (see `quit_app`), starting with the one in front.
        // Every project tab of every window settles its unsaved work, the front one first.
        "quit" => {
            crate::commands::update::keep_running();
            crate::commands::tabs::start_quit(app, front_window(app).as_deref());
        }
        "new-window" => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let state = app.state::<crate::state::AppState>();
                if let Err(e) = crate::commands::workspace::new_window(app.clone(), state).await {
                    log::warn!("could not open a window: {e}");
                }
            });
        }
        "settings" => {
            if let Some(page) = crate::commands::tabs::front_page(app) {
                let _ = app.emit_to(page.as_str(), SETTINGS_EVENT, ());
            }
        }
        "open-folder" => {
            // To the project tab in front, which opens the folder as a new tab.
            if let Some(page) = crate::commands::tabs::front_page(app) {
                let _ = app.emit_to(page.as_str(), OPEN_FOLDER_EVENT, ());
            }
        }
        _ => {}
    });
    Ok(())
}

/// The focused window, or any window if none has focus.
fn front_window(app: &AppHandle) -> Option<String> {
    let windows = app.webview_windows();
    windows
        .iter()
        .find(|(_, w)| w.is_focused().unwrap_or(false))
        .or_else(|| windows.iter().next())
        .map(|(label, _)| label.clone())
}

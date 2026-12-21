//! Native application menu (macOS).
//!
//! The default Tauri menu binds ⌘W to "Close Window" and ⌘Z to the WebView's native undo,
//! which would bypass the editor. This menu keeps only items that are safe for a code editor
//! and routes Quit through the frontend so unsaved changes are handled first.

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{App, Emitter};

pub const QUIT_REQUESTED_EVENT: &str = "menu-quit";

pub fn install(app: &App) -> tauri::Result<()> {
    if !cfg!(target_os = "macos") {
        return Ok(());
    }
    let h = app.handle();
    let quit = MenuItem::with_id(h, "quit", "Quit DevLite", true, Some("CmdOrCtrl+Q"))?;
    let app_menu = Submenu::with_items(
        h,
        "DevLite",
        true,
        &[
            &PredefinedMenuItem::about(h, None, None)?,
            &PredefinedMenuItem::separator(h)?,
            &PredefinedMenuItem::hide(h, None)?,
            &PredefinedMenuItem::hide_others(h, None)?,
            &PredefinedMenuItem::show_all(h, None)?,
            &PredefinedMenuItem::separator(h)?,
            &quit,
        ],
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
    app.set_menu(Menu::with_items(h, &[&app_menu, &edit, &window])?)?;
    app.on_menu_event(|app, event| {
        if event.id() == "quit" {
            if let Err(e) = app.emit(QUIT_REQUESTED_EVENT, ()) {
                log::warn!("could not forward quit request: {e}");
                app.exit(0);
            }
        }
    });
    Ok(())
}

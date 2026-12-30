//! Files that leave DevLite: a document as PDF, and rows or text the user saves. The place is always
//! chosen in the system's own dialog.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

use super::blocking;
use crate::error::{AppError, AppResult};

const MAX_TEXT_BYTES: usize = 100 * 1024 * 1024;

/// A name for the dialog: no folders, nothing the system refuses.
fn file_name(name: &str) -> String {
    let clean: String = name.chars().map(|c| if c.is_control() || "/\\:".contains(c) { '-' } else { c }).take(120).collect();
    let clean = clean.trim().trim_start_matches('.');
    if clean.is_empty() { "Untitled".into() } else { clean.to_owned() }
}

fn ask_where(app: &AppHandle, title: &str, name: &str, kind: &str, ext: &str) -> AppResult<Option<PathBuf>> {
    let picked = app.dialog().file().set_title(title).set_file_name(file_name(name)).add_filter(kind, &[ext]).blocking_save_file();
    picked.map(|p| p.into_path().map_err(|e| AppError::InvalidPath(e.to_string()))).transpose()
}

/// Saves `content` where the user says. `None`: they changed their mind.
#[tauri::command]
pub async fn save_text_as(name: String, content: String, app: AppHandle) -> AppResult<Option<String>> {
    if content.len() > MAX_TEXT_BYTES {
        return Err(AppError::Unsupported("This is too large to save (over 100 MB)".into()));
    }
    blocking(move || {
        let ext = Path::new(&name).extension().and_then(|e| e.to_str()).unwrap_or("txt").to_owned();
        let Some(path) = ask_where(&app, "Save As", &name, &ext.to_uppercase(), &ext)? else {
            return Ok(None);
        };
        std::fs::write(&path, content)?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
}

/// Where the PDF goes, before the page is made ready to print. `None`: the user changed their mind.
#[tauri::command]
pub async fn pdf_choose(name: String, app: AppHandle) -> AppResult<Option<String>> {
    if !cfg!(target_os = "macos") {
        return Err(AppError::Unsupported("PDF export works on a Mac for now".into()));
    }
    blocking(move || {
        let path = ask_where(&app, "Export as PDF", &name, "PDF", "pdf")?;
        if let (Some(p), Ok(mut chosen)) = (&path, CHOSEN.lock()) {
            *chosen = Some(p.clone());
        }
        Ok(path.map(|p| p.to_string_lossy().into_owned()))
    })
    .await
}

/// The last place chosen: the page cannot name one of its own.
static CHOSEN: std::sync::Mutex<Option<PathBuf>> = std::sync::Mutex::new(None);

/// Prints the page as it is now (its print styles show only the document) to the chosen place.
#[tauri::command]
pub async fn pdf_write(webview: tauri::Webview) -> AppResult<()> {
    let target = CHOSEN.lock().ok().and_then(|mut c| c.take()).ok_or_else(|| AppError::NotFound("place for the PDF".into()))?;
    blocking(move || write_pdf(&webview, &target)).await
}

pub fn write_pdf(webview: &tauri::Webview, target: &Path) -> AppResult<()> {
    // Printed beside it first: the old file stays until the new one is whole.
    let part = std::env::temp_dir().join(format!("devlite-{}-{}.pdf", std::process::id(), crate::filesystem::now_ms()));
    let done = print(webview, &part).and_then(|()| wait_for(&part, Duration::from_secs(60))).and_then(|()| {
        std::fs::copy(&part, target)?;
        Ok(())
    });
    let _ = std::fs::remove_file(&part);
    done
}

/// Printing goes on by itself; a PDF is whole once it ends with its end mark.
fn wait_for(path: &Path, limit: Duration) -> AppResult<()> {
    let began = Instant::now();
    while began.elapsed() < limit {
        if std::fs::read(path).is_ok_and(|b| b[b.len().saturating_sub(32)..].windows(5).any(|w| w == b"%%EOF")) {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Err(AppError::Internal("the PDF could not be made".into()))
}

#[cfg(target_os = "macos")]
fn print(webview: &tauri::Webview, path: &Path) -> AppResult<()> {
    let path = crate::filesystem::path_string(path)?;
    webview.with_webview(move |w| print_view(w.inner(), w.ns_window(), &path)).map_err(AppError::internal)
}

#[cfg(not(target_os = "macos"))]
fn print(_: &tauri::Webview, _: &Path) -> AppResult<()> {
    Err(AppError::Unsupported("PDF export works on a Mac for now".into()))
}

#[cfg(target_os = "macos")]
fn print_view(view: *mut std::ffi::c_void, window: *mut std::ffi::c_void, path: &str) {
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, Sel};
    use objc2::{class, msg_send};
    use objc2_foundation::{NSRect, NSString};
    const MARGIN: f64 = 45.0;
    // SAFETY: Tauri hands out its live WKWebView and window, on the main thread; these are the
    // documented AppKit printing methods, with their documented types.
    unsafe {
        let (Some(view), Some(window)) = (view.cast::<AnyObject>().as_ref(), window.cast::<AnyObject>().as_ref()) else {
            return;
        };
        let shared: Retained<AnyObject> = msg_send![class!(NSPrintInfo), sharedPrintInfo];
        let info: Retained<AnyObject> = msg_send![&*shared, copy];
        let () = msg_send![&*info, setTopMargin: MARGIN];
        let () = msg_send![&*info, setBottomMargin: MARGIN];
        let () = msg_send![&*info, setLeftMargin: MARGIN];
        let () = msg_send![&*info, setRightMargin: MARGIN];
        let () = msg_send![&*info, setHorizontallyCentered: false];
        let () = msg_send![&*info, setVerticallyCentered: false];
        // NSPrintSaveJob and NSPrintJobSavingURL, by their values.
        let () = msg_send![&*info, setJobDisposition: &*NSString::from_str("NSPrintSaveJob")];
        let url: Retained<AnyObject> = msg_send![class!(NSURL), fileURLWithPath: &*NSString::from_str(path)];
        let settings: Retained<AnyObject> = msg_send![&*info, dictionary];
        let () = msg_send![&*settings, setObject: &*url, forKey: &*NSString::from_str("NSJobSavingURL")];
        let job: Retained<AnyObject> = msg_send![view, printOperationWithPrintInfo: &*info];
        let () = msg_send![&*job, setShowsPrintPanel: false];
        let () = msg_send![&*job, setShowsProgressPanel: false];
        // Without a size of its own, WebKit's printing view gives empty pages.
        let bounds: NSRect = msg_send![view, bounds];
        let printed: Option<Retained<AnyObject>> = msg_send![&*job, view];
        if let Some(p) = printed {
            let () = msg_send![&*p, setFrame: bounds];
        }
        let nobody: Option<&AnyObject> = None;
        let nothing: Option<Sel> = None;
        let () = msg_send![
            &*job,
            runOperationModalForWindow: window,
            delegate: nobody,
            didRunSelector: nothing,
            contextInfo: std::ptr::null_mut::<std::ffi::c_void>()
        ];
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_for_the_dialog() {
        assert_eq!(file_name("notes.pdf"), "notes.pdf");
        assert_eq!(file_name("../a:b.csv"), "-a-b.csv");
        assert_eq!(file_name(" .. "), "Untitled");
    }

    #[test]
    fn waits_until_the_pdf_is_whole() {
        let tmp = tempfile::tempdir().unwrap();
        let f = tmp.path().join("a.pdf");
        std::fs::write(&f, "%PDF-1.4 half").unwrap();
        assert!(wait_for(&f, Duration::from_millis(150)).is_err());
        std::fs::write(&f, "%PDF-1.4 all\n%%EOF\n").unwrap();
        assert!(wait_for(&f, Duration::from_millis(150)).is_ok());
    }
}

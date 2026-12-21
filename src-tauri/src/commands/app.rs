use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::error::{AppError, AppResult};
use crate::perf;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    version: &'static str,
    platform: &'static str,
    arch: &'static str,
}

#[tauri::command]
pub fn app_info() -> AppInfo {
    AppInfo {
        version: env!("CARGO_PKG_VERSION"),
        platform: std::env::consts::OS,
        arch: std::env::consts::ARCH,
    }
}

/// Called by the frontend after its first paint. Prints a marker parsed by `scripts/bench`.
/// With `DEVLITE_BENCH_EXIT=1` the app exits right after, for repeatable startup measurement.
#[tauri::command]
pub fn mark_ready(app: AppHandle) {
    let Some(ms) = perf::take_ready_marker() else {
        return;
    };
    println!("DEVLITE_READY_MS={ms}");
    log::info!("first paint after {ms} ms");
    if std::env::var_os("DEVLITE_BENCH_EXIT").is_some() {
        app.exit(0);
        return;
    }
    if let Some(spec) = perf::bench_workload() {
        start_bench_workload(&app, &spec);
    }
}

/// Hands the workload spec to the frontend. The spec is parsed and re-serialized, so only a JSON
/// value (never arbitrary script) reaches the WebView. On any error the app reports it and exits,
/// so the benchmark script does not wait forever.
fn start_bench_workload(app: &AppHandle, spec: &std::path::Path) {
    let parsed = std::fs::read_to_string(spec)
        .map_err(|e| e.to_string())
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).map_err(|e| e.to_string()));
    let result = parsed.and_then(|v| {
        let window = app
            .get_webview_window("main")
            .ok_or_else(|| "main window not found".to_string())?;
        window
            .eval(format!("window.__devliteBench && window.__devliteBench({v})"))
            .map_err(|e| e.to_string())
    });
    if let Err(e) = result {
        println!(
            "DEVLITE_BENCH {}",
            serde_json::json!({ "event": "error", "message": e })
        );
        app.exit(1);
    }
}

/// One line of benchmark output (JSON from the workload), parsed by `scripts/bench/measure.py`.
/// Refused unless the app was started with a workload.
#[tauri::command]
pub fn bench_log(line: String) -> AppResult<()> {
    if perf::bench_workload().is_none() {
        return Err(AppError::Unsupported("no benchmark workload is running".into()));
    }
    println!("DEVLITE_BENCH {}", line.replace(['\n', '\r'], " "));
    Ok(())
}

/// Quit, step by step: the calling window has handled its unsaved changes, so it closes and
/// the next window is asked to do the same. The app exits after the last one. Cancelling in
/// any window stops the quit there.
#[tauri::command]
pub fn quit_app(app: AppHandle, window: tauri::WebviewWindow) {
    let next = app
        .webview_windows()
        .into_iter()
        .find(|(label, _)| label != window.label());
    match next {
        None => app.exit(0),
        Some((label, w)) => {
            let _ = w.set_focus();
            if let Err(e) = app.emit_to(label.as_str(), crate::menu::QUIT_REQUESTED_EVENT, ()) {
                log::warn!("could not forward quit request: {e}");
                app.exit(0);
                return;
            }
            let _ = window.destroy();
        }
    }
}

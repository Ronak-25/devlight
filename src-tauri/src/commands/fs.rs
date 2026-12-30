use std::path::{Path, PathBuf};

use super::blocking;
use crate::error::{AppError, AppResult};
use crate::filesystem::files::{self, FileContent, FileStat, LineEnding};
use crate::filesystem::listing::{self, DirEntry};
use crate::filesystem::path_string;
use crate::state::{Workspace, Ws};

fn guard(state: &Workspace, path: &str) -> AppResult<PathBuf> {
    state.roots()?.resolve_existing(Path::new(path))
}

#[tauri::command]
pub async fn list_dir(path: String, state: Ws) -> AppResult<Vec<DirEntry>> {
    let dir = guard(&state, &path)?;
    blocking(move || listing::list_dir(&dir)).await
}

/// Largest image the viewer opens.
const MAX_IMAGE_BYTES: u64 = 50 * 1024 * 1024;

/// Raw bytes of an image for the image viewer (sent as binary, not JSON).
#[tauri::command]
pub async fn read_image_file(path: String, state: Ws) -> AppResult<tauri::ipc::Response> {
    let file = guard(&state, &path)?;
    blocking(move || {
        let size = std::fs::metadata(&file)?.len();
        if size > MAX_IMAGE_BYTES {
            return Err(AppError::Unsupported(format!(
                "image is too large to show ({} MB, limit {} MB)",
                size / 1_048_576,
                MAX_IMAGE_BYTES / 1_048_576
            )));
        }
        Ok(tauri::ipc::Response::new(std::fs::read(&file)?))
    })
    .await
}

/// One sheet of an Excel workbook, as text. `None`: a text file with an Excel name.
#[tauri::command]
pub async fn excel_read(path: String, sheet: Option<usize>, state: Ws) -> AppResult<Option<crate::excel::Sheet>> {
    let file = guard(&state, &path)?;
    blocking(move || crate::excel::read(&file, sheet)).await
}

#[tauri::command]
pub async fn read_text_file(path: String, state: Ws) -> AppResult<FileContent> {
    let file = guard(&state, &path)?;
    blocking(move || files::read_text(&file)).await
}

#[tauri::command]
pub async fn write_text_file(
    path: String,
    content: String,
    line_ending: LineEnding,
    bom: bool,
    expected_mtime_ms: Option<i64>,
    app: tauri::AppHandle,
    state: Ws,
) -> AppResult<FileStat> {
    let file = match guard(&state, &path) {
        Ok(f) => f,
        // Saving a file that was deleted on disk: re-validate as a new entry in its parent.
        Err(AppError::NotFound(_)) => {
            let p = Path::new(&path);
            let (parent, name) = (p.parent(), p.file_name().and_then(|n| n.to_str()));
            match (parent, name) {
                (Some(parent), Some(name)) => state.roots()?.resolve_new(parent, name)?,
                _ => return Err(AppError::InvalidPath("invalid file path".into())),
            }
        }
        Err(e) => return Err(e),
    };
    let store = super::dev::store(&app, &state).ok();
    blocking(move || {
        // For the file's history: what is there now, unless it is large.
        let before = store.as_ref().and_then(|_| {
            let small = std::fs::metadata(&file).is_ok_and(|m| m.len() <= 1024 * 1024);
            small.then(|| files::read_text(&file).ok()).flatten()
        });
        let stat = files::write_text(&file, &content, line_ending, bom, expected_mtime_ms)?;
        if let Some(s) = store {
            let before = before.map(|b| b.content.replace("\r\n", "\n"));
            // The file is saved: that its history could not be kept is not a failure to save.
            if let Err(e) = s.record(&file, before.as_deref(), &content) {
                log::warn!("could not keep a version: {e}");
            }
        }
        Ok(stat)
    })
    .await
}

/// Stat that tolerates deleted files (returns `exists: false`) but still refuses paths
/// outside the workspace.
#[tauri::command]
pub async fn stat_path(path: String, state: Ws) -> AppResult<FileStat> {
    match guard(&state, &path) {
        Ok(p) => Ok(files::stat(&p)),
        Err(AppError::NotFound(_)) if state.roots()?.contains_lexically(Path::new(&path)) => {
            Ok(files::stat(Path::new(&path)))
        }
        Err(e) => Err(e),
    }
}

#[tauri::command]
pub async fn create_file(
    parent: String,
    name: String,
    state: Ws,
) -> AppResult<String> {
    let target = state.roots()?.resolve_new(Path::new(&parent), &name)?;
    files::create_file(&target)?;
    path_string(&target)
}

#[tauri::command]
pub async fn create_dir(
    parent: String,
    name: String,
    state: Ws,
) -> AppResult<String> {
    let target = state.roots()?.resolve_new(Path::new(&parent), &name)?;
    files::create_dir(&target)?;
    path_string(&target)
}

/// Renames an entry within its directory. Returns the new path.
#[tauri::command]
pub async fn rename_path(
    path: String,
    new_name: String,
    state: Ws,
) -> AppResult<String> {
    let roots = state.roots()?;
    let from = roots.resolve_existing(Path::new(&path))?;
    if roots.is_root(&from) {
        return Err(AppError::InvalidPath(
            "cannot rename the workspace folder".into(),
        ));
    }
    let parent = from
        .parent()
        .ok_or_else(|| AppError::InvalidPath("no parent".into()))?;
    let to = roots.resolve_new(parent, &new_name)?;
    drop(roots);
    files::rename(&from, &to)?;
    path_string(&to)
}

/// Shows a file or folder of the project in the Finder (or the system's own file manager).
#[tauri::command]
pub async fn reveal_path(path: String, state: Ws) -> AppResult<()> {
    let target = state.roots()?.resolve_existing(Path::new(&path))?;
    blocking(move || {
        #[cfg(target_os = "macos")]
        let mut cmd = {
            let mut c = std::process::Command::new("/usr/bin/open");
            c.arg("-R").arg(&target);
            c
        };
        #[cfg(windows)]
        let mut cmd = {
            let mut c = std::process::Command::new("explorer.exe");
            let mut select = std::ffi::OsString::from("/select,");
            select.push(&target);
            c.arg(select);
            c
        };
        #[cfg(all(unix, not(target_os = "macos")))]
        let mut cmd = {
            let mut c = std::process::Command::new("xdg-open");
            c.arg(target.parent().unwrap_or(&target));
            c
        };
        let status = cmd.stdin(std::process::Stdio::null()).status()?;
        // (Explorer reports failure even when it worked.)
        if status.success() || cfg!(windows) {
            Ok(())
        } else {
            Err(AppError::Internal("the system could not show the file".into()))
        }
    })
    .await
}

/// Moves an entry to the OS trash.
#[tauri::command]
pub async fn delete_path(path: String, state: Ws) -> AppResult<()> {
    let target = {
        let roots = state.roots()?;
        let t = roots.resolve_existing(Path::new(&path))?;
        if roots.is_root(&t) {
            return Err(AppError::InvalidPath(
                "cannot delete the workspace folder".into(),
            ));
        }
        t
    };
    blocking(move || files::move_to_trash(&target)).await
}

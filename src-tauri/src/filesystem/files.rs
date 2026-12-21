//! Reading, saving and basic file operations. Callers pass paths already validated by the path guard.

use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::excludes::TEMP_MARKER;
use super::{mtime_ms, path_string};
use crate::error::{AppError, AppResult};

/// Files above this open read-only.
pub const READONLY_THRESHOLD: u64 = 20 * 1024 * 1024;
/// Files above this are refused (use the terminal).
pub const MAX_OPEN_SIZE: u64 = 100 * 1024 * 1024;
const BINARY_SNIFF_BYTES: usize = 8 * 1024;
const UTF8_BOM: &[u8] = b"\xEF\xBB\xBF";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LineEnding {
    Lf,
    Crlf,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileContent {
    pub path: String,
    pub content: String,
    pub mtime_ms: i64,
    pub size: u64,
    pub readonly: bool,
    pub line_ending: LineEnding,
    pub bom: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileStat {
    pub exists: bool,
    pub is_dir: bool,
    pub mtime_ms: i64,
    pub size: u64,
}

pub fn stat(path: &Path) -> FileStat {
    match fs::metadata(path) {
        Ok(m) => FileStat {
            exists: true,
            is_dir: m.is_dir(),
            mtime_ms: mtime_ms(&m),
            size: m.len(),
        },
        Err(_) => FileStat {
            exists: false,
            is_dir: false,
            mtime_ms: 0,
            size: 0,
        },
    }
}

pub fn read_text(path: &Path) -> AppResult<FileContent> {
    let meta = fs::metadata(path)?;
    if !meta.is_file() {
        return Err(AppError::InvalidPath("not a file".into()));
    }
    if meta.len() > MAX_OPEN_SIZE {
        return Err(AppError::Unsupported(format!(
            "file is too large to open ({} MB, limit {} MB)",
            meta.len() / 1_048_576,
            MAX_OPEN_SIZE / 1_048_576
        )));
    }
    let mut bytes = fs::read(path)?;
    if bytes[..bytes.len().min(BINARY_SNIFF_BYTES)].contains(&0) {
        return Err(AppError::Unsupported("binary file".into()));
    }
    let bom = bytes.starts_with(UTF8_BOM);
    if bom {
        bytes.drain(..UTF8_BOM.len());
    }
    let content = String::from_utf8(bytes)
        .map_err(|_| AppError::Unsupported("file is not valid UTF-8".into()))?;
    let line_ending = detect_line_ending(&content);
    Ok(FileContent {
        path: path_string(path)?,
        content,
        mtime_ms: mtime_ms(&meta),
        size: meta.len(),
        readonly: meta.len() > READONLY_THRESHOLD || meta.permissions().readonly(),
        line_ending,
        bom,
    })
}

pub fn detect_line_ending(text: &str) -> LineEnding {
    match text.find('\n') {
        Some(i) if i > 0 && text.as_bytes()[i - 1] == b'\r' => LineEnding::Crlf,
        _ => LineEnding::Lf,
    }
}

/// Atomically replaces `path` with `content` (which uses `\n` line breaks).
///
/// If `expected_mtime_ms` is given and the file changed on disk since then, returns `Conflict`.
/// Writes to a temp file in the same directory, fsyncs, copies permissions, then renames.
pub fn write_text(
    path: &Path,
    content: &str,
    line_ending: LineEnding,
    bom: bool,
    expected_mtime_ms: Option<i64>,
) -> AppResult<FileStat> {
    // A missing file is only (re)created when the caller does not expect an existing version
    // (e.g. the user chose to save a file that was deleted on disk).
    let meta = match fs::metadata(path) {
        Ok(m) if !m.is_file() => return Err(AppError::InvalidPath("not a file".into())),
        Ok(m) => Some(m),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound && expected_mtime_ms.is_none() => None,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(AppError::Conflict),
        Err(e) => return Err(e.into()),
    };
    if let (Some(expected), Some(m)) = (expected_mtime_ms, &meta) {
        if expected != mtime_ms(m) {
            return Err(AppError::Conflict);
        }
    }
    let converted;
    let body = match line_ending {
        LineEnding::Lf => content,
        LineEnding::Crlf => {
            converted = content.replace('\n', "\r\n");
            &converted
        }
    };
    let tmp = temp_path_for(path)?;
    let result = (|| -> AppResult<()> {
        let mut f = File::create_new(&tmp)?;
        if bom {
            f.write_all(UTF8_BOM)?;
        }
        f.write_all(body.as_bytes())?;
        f.sync_all()?;
        if let Some(m) = &meta {
            fs::set_permissions(&tmp, m.permissions())?;
        }
        fs::rename(&tmp, path)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result?;
    Ok(stat(path))
}

fn temp_path_for(path: &Path) -> AppResult<PathBuf> {
    let parent = path
        .parent()
        .ok_or_else(|| AppError::InvalidPath("file has no parent".into()))?;
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("file");
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.subsec_nanos());
    Ok(parent.join(format!(
        ".{name}{TEMP_MARKER}{}-{nanos}.tmp",
        std::process::id()
    )))
}

pub fn create_file(path: &Path) -> AppResult<()> {
    File::create_new(path)
        .map(|_| ())
        .map_err(|e| already_exists_or(e, path))
}

pub fn create_dir(path: &Path) -> AppResult<()> {
    fs::create_dir(path).map_err(|e| already_exists_or(e, path))
}

/// Renames within the same directory. `to` must not exist.
pub fn rename(from: &Path, to: &Path) -> AppResult<()> {
    // A case-only rename on a case-insensitive FS sees `to` as existing: allow it only when
    // `to` is literally the same file as `from`.
    if fs::symlink_metadata(to).is_ok() && !is_same_file(from, to) {
        return Err(AppError::AlreadyExists(display_name(to)));
    }
    fs::rename(from, to)?;
    Ok(())
}

/// Moves to the OS trash (recoverable) instead of deleting permanently.
pub fn move_to_trash(path: &Path) -> AppResult<()> {
    trash::delete(path).map_err(|e| AppError::Internal(format!("could not move to trash: {e}")))
}

#[cfg(unix)]
fn is_same_file(a: &Path, b: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    match (fs::symlink_metadata(a), fs::symlink_metadata(b)) {
        (Ok(x), Ok(y)) => x.dev() == y.dev() && x.ino() == y.ino(),
        _ => false,
    }
}

#[cfg(not(unix))]
fn is_same_file(a: &Path, b: &Path) -> bool {
    // Windows file systems are case-insensitive: same parent + same lowercase name is the same file.
    a.parent() == b.parent()
        && a.file_name().map(|n| n.to_string_lossy().to_lowercase())
            == b.file_name().map(|n| n.to_string_lossy().to_lowercase())
}

fn already_exists_or(e: std::io::Error, path: &Path) -> AppError {
    if e.kind() == std::io::ErrorKind::AlreadyExists {
        AppError::AlreadyExists(display_name(path))
    } else {
        AppError::Io(e)
    }
}

fn display_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp() -> tempfile::TempDir {
        tempfile::TempDir::new().unwrap()
    }

    #[test]
    fn reads_utf8_and_detects_crlf_and_bom() {
        let d = tmp();
        let p = d.path().join("a.txt");
        fs::write(&p, b"\xEF\xBB\xBFone\r\ntwo\r\n").unwrap();
        let f = read_text(&p).unwrap();
        assert_eq!(f.content, "one\r\ntwo\r\n");
        assert!(f.bom);
        assert_eq!(f.line_ending, LineEnding::Crlf);
        assert!(!f.readonly);
    }

    #[test]
    fn rejects_binary_and_invalid_utf8() {
        let d = tmp();
        let bin = d.path().join("b.bin");
        fs::write(&bin, [1u8, 2, 0, 3]).unwrap();
        assert!(matches!(
            read_text(&bin).unwrap_err(),
            AppError::Unsupported(_)
        ));
        let latin = d.path().join("l.txt");
        fs::write(&latin, [0x66, 0x6f, 0xe9]).unwrap();
        assert!(matches!(
            read_text(&latin).unwrap_err(),
            AppError::Unsupported(_)
        ));
        assert!(matches!(
            read_text(d.path()).unwrap_err(),
            AppError::InvalidPath(_)
        ));
    }

    #[test]
    fn writes_atomically_preserving_line_endings_and_bom() {
        let d = tmp();
        let p = d.path().join("a.txt");
        fs::write(&p, "x").unwrap();
        write_text(&p, "a\nb\n", LineEnding::Crlf, true, None).unwrap();
        assert_eq!(fs::read(&p).unwrap(), b"\xEF\xBB\xBFa\r\nb\r\n");
        // No temp files left behind.
        assert_eq!(fs::read_dir(d.path()).unwrap().count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn write_preserves_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let d = tmp();
        let p = d.path().join("run.sh");
        fs::write(&p, "#!/bin/sh").unwrap();
        fs::set_permissions(&p, fs::Permissions::from_mode(0o755)).unwrap();
        write_text(&p, "#!/bin/sh\necho hi\n", LineEnding::Lf, false, None).unwrap();
        assert_eq!(
            fs::metadata(&p).unwrap().permissions().mode() & 0o777,
            0o755
        );
    }

    #[test]
    fn detects_conflicts() {
        let d = tmp();
        let p = d.path().join("a.txt");
        fs::write(&p, "x").unwrap();
        let m = stat(&p).mtime_ms;
        assert!(matches!(
            write_text(&p, "y", LineEnding::Lf, false, Some(m - 5000)).unwrap_err(),
            AppError::Conflict
        ));
        let s = write_text(&p, "y", LineEnding::Lf, false, Some(m)).unwrap();
        assert!(s.exists);
        assert_eq!(fs::read_to_string(&p).unwrap(), "y");
    }

    #[test]
    fn recreates_deleted_file_only_when_forced() {
        let d = tmp();
        let p = d.path().join("gone.txt");
        assert!(matches!(
            write_text(&p, "x", LineEnding::Lf, false, Some(1)).unwrap_err(),
            AppError::Conflict
        ));
        write_text(&p, "x", LineEnding::Lf, false, None).unwrap();
        assert_eq!(fs::read_to_string(&p).unwrap(), "x");
    }

    #[test]
    fn create_and_rename() {
        let d = tmp();
        let a = d.path().join("a.txt");
        create_file(&a).unwrap();
        assert!(matches!(
            create_file(&a).unwrap_err(),
            AppError::AlreadyExists(_)
        ));
        create_dir(&d.path().join("dir")).unwrap();
        let b = d.path().join("b.txt");
        rename(&a, &b).unwrap();
        assert!(b.exists() && !a.exists());
        fs::write(&a, "").unwrap();
        assert!(matches!(
            rename(&a, &b).unwrap_err(),
            AppError::AlreadyExists(_)
        ));
        // Case-only rename is allowed.
        rename(&b, &d.path().join("B.txt")).unwrap();
    }
}

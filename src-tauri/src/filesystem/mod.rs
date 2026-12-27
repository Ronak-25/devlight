//! Filesystem access. Every path coming from the WebView must pass through `path_guard`.

pub mod excludes;
pub mod files;
pub mod fuzzy;
pub mod index;
pub mod listing;
pub mod path_guard;
pub mod search;
pub mod versions;
pub mod watcher;

use std::time::{SystemTime, UNIX_EPOCH};

/// Milliseconds since the Unix epoch for a file's modification time (0 if unavailable).
pub fn mtime_ms(meta: &std::fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

/// Converts a path to a `String` for IPC. Non-UTF-8 paths are rejected rather than mangled.
pub fn path_string(path: &std::path::Path) -> crate::error::AppResult<String> {
    path.to_str()
        .map(str::to_owned)
        .ok_or_else(|| crate::error::AppError::Unsupported("path is not valid UTF-8".into()))
}

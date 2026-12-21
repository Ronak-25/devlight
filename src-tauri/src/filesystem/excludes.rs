//! Directories and files hidden from the explorer, the watcher, quick-open and search.
//! (Configurable per workspace in a later phase.)

use std::path::Path;

pub const EXCLUDED_NAMES: &[&str] = &[
    ".git",
    "node_modules",
    "dist",
    "build",
    "coverage",
    "target",
    ".next",
    ".nuxt",
    ".svelte-kit",
    ".venv",
    "venv",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".gradle",
    ".idea",
    ".DS_Store",
];

/// Marker used in the names of DevLite's own temporary files (atomic saves).
pub const TEMP_MARKER: &str = ".devlite-save-";

pub fn is_excluded_name(name: &str) -> bool {
    EXCLUDED_NAMES.contains(&name) || name.contains(TEMP_MARKER)
}

/// True if any component of `path` below `root` is excluded.
pub fn is_excluded_path(root: &Path, path: &Path) -> bool {
    let Ok(rel) = path.strip_prefix(root) else {
        return false;
    };
    rel.components()
        .any(|c| c.as_os_str().to_str().is_some_and(is_excluded_name))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_excluded_components() {
        let root = Path::new("/ws");
        assert!(is_excluded_path(
            root,
            Path::new("/ws/node_modules/react/index.js")
        ));
        assert!(is_excluded_path(root, Path::new("/ws/a/.git/HEAD")));
        assert!(is_excluded_path(
            root,
            Path::new("/ws/src/.main.rs.devlite-save-1.tmp")
        ));
        assert!(!is_excluded_path(root, Path::new("/ws/src/build.rs")));
        assert!(!is_excluded_path(root, Path::new("/ws/src/main.rs")));
    }
}

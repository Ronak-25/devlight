//! Validates that paths requested by the frontend stay inside an authorised workspace root.
//!
//! Rules:
//! - Paths must be absolute.
//! - Existing paths are canonicalised (symlinks and `..` resolved) and must start with an
//!   authorised root. A symlink inside the workspace pointing outside it is rejected.
//! - New paths are built from a validated existing parent directory plus a single validated
//!   file name, so they cannot escape either.
//! - Roots themselves must already be canonical (see `canonicalize_dir`).

use std::path::{Path, PathBuf};

use crate::error::{AppError, AppResult};

const MAX_NAME_BYTES: usize = 255;

/// Canonicalises a directory chosen by the user (e.g. via the native folder dialog).
pub fn canonicalize_dir(path: &Path) -> AppResult<PathBuf> {
    let canonical = canonicalize(path)?;
    if !canonical.is_dir() {
        return Err(AppError::InvalidPath("not a directory".into()));
    }
    Ok(canonical)
}

/// Resolves an existing path and checks that it is inside one of `roots`.
pub fn resolve_existing(roots: &[PathBuf], requested: &Path) -> AppResult<PathBuf> {
    if roots.is_empty() {
        return Err(AppError::NoWorkspace);
    }
    let canonical = canonicalize(requested)?;
    if roots.iter().any(|root| canonical.starts_with(root)) {
        Ok(canonical)
    } else {
        Err(AppError::PathOutsideWorkspace)
    }
}

/// Builds the path for a new entry `name` inside the existing directory `parent`.
pub fn resolve_new(roots: &[PathBuf], parent: &Path, name: &str) -> AppResult<PathBuf> {
    validate_file_name(name)?;
    let parent = resolve_existing(roots, parent)?;
    if !parent.is_dir() {
        return Err(AppError::InvalidPath("parent is not a directory".into()));
    }
    Ok(parent.join(name))
}

/// A single path component that is safe to create on every supported platform we target.
pub fn validate_file_name(name: &str) -> AppResult<()> {
    let invalid = |why: &str| Err(AppError::InvalidPath(why.to_owned()));
    if name.is_empty() || name.trim().is_empty() {
        return invalid("name is empty");
    }
    if name == "." || name == ".." {
        return invalid("name cannot be '.' or '..'");
    }
    if name.len() > MAX_NAME_BYTES {
        return invalid("name is too long");
    }
    if name.contains(['/', '\\', '\0']) {
        return invalid("name cannot contain path separators or NUL");
    }
    if cfg!(windows) {
        if name.contains(['<', '>', ':', '"', '|', '?', '*']) || name.chars().any(char::is_control)
        {
            return invalid("name contains characters not allowed on Windows");
        }
        if name.ends_with(['.', ' ']) {
            return invalid("name cannot end with '.' or space on Windows");
        }
        let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
        const RESERVED: [&str; 22] = [
            "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7",
            "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
        ];
        if RESERVED.contains(&stem.as_str()) {
            return invalid("name is reserved on Windows");
        }
    }
    Ok(())
}

fn canonicalize(path: &Path) -> AppResult<PathBuf> {
    if path.as_os_str().is_empty() {
        return Err(AppError::InvalidPath("path is empty".into()));
    }
    if !path.is_absolute() {
        return Err(AppError::InvalidPath("path must be absolute".into()));
    }
    dunce::canonicalize(path).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => AppError::NotFound("path does not exist".into()),
        _ => AppError::Io(e),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::TempDir;

    struct Fixture {
        _tmp: TempDir,
        root: PathBuf,
        outside: PathBuf,
    }

    fn fixture() -> Fixture {
        let tmp = TempDir::new().unwrap();
        let base = dunce::canonicalize(tmp.path()).unwrap();
        let root = base.join("ws");
        let outside = base.join("outside");
        fs::create_dir_all(root.join("src")).unwrap();
        fs::create_dir_all(&outside).unwrap();
        fs::write(root.join("src/main.rs"), "fn main() {}").unwrap();
        fs::write(outside.join("secret.txt"), "secret").unwrap();
        Fixture {
            _tmp: tmp,
            root,
            outside,
        }
    }

    #[test]
    fn accepts_paths_inside_root() {
        let f = fixture();
        let roots = vec![canonicalize_dir(&f.root).unwrap()];
        let p = resolve_existing(&roots, &f.root.join("src/main.rs")).unwrap();
        assert!(p.ends_with("src/main.rs"));
        assert!(resolve_existing(&roots, &f.root).is_ok());
    }

    #[test]
    fn rejects_paths_outside_root() {
        let f = fixture();
        let roots = vec![canonicalize_dir(&f.root).unwrap()];
        let err = resolve_existing(&roots, &f.outside.join("secret.txt")).unwrap_err();
        assert!(matches!(err, AppError::PathOutsideWorkspace));
    }

    #[test]
    fn rejects_dot_dot_escape() {
        let f = fixture();
        let roots = vec![canonicalize_dir(&f.root).unwrap()];
        let sneaky = f.root.join("src/../../outside/secret.txt");
        assert!(matches!(
            resolve_existing(&roots, &sneaky).unwrap_err(),
            AppError::PathOutsideWorkspace
        ));
    }

    #[test]
    fn rejects_sibling_with_shared_prefix() {
        // "/tmp/ws-evil" must not be accepted for root "/tmp/ws".
        let f = fixture();
        let evil = f.root.with_file_name("ws-evil");
        fs::create_dir_all(&evil).unwrap();
        let roots = vec![canonicalize_dir(&f.root).unwrap()];
        assert!(matches!(
            resolve_existing(&roots, &evil).unwrap_err(),
            AppError::PathOutsideWorkspace
        ));
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlink_escape() {
        let f = fixture();
        std::os::unix::fs::symlink(&f.outside, f.root.join("link")).unwrap();
        let roots = vec![canonicalize_dir(&f.root).unwrap()];
        let err = resolve_existing(&roots, &f.root.join("link/secret.txt")).unwrap_err();
        assert!(matches!(err, AppError::PathOutsideWorkspace));
    }

    #[test]
    fn rejects_relative_empty_and_missing_paths() {
        let f = fixture();
        let roots = vec![canonicalize_dir(&f.root).unwrap()];
        assert!(matches!(
            resolve_existing(&roots, Path::new("src/main.rs")).unwrap_err(),
            AppError::InvalidPath(_)
        ));
        assert!(matches!(
            resolve_existing(&roots, Path::new("")).unwrap_err(),
            AppError::InvalidPath(_)
        ));
        assert!(matches!(
            resolve_existing(&roots, &f.root.join("nope")).unwrap_err(),
            AppError::NotFound(_)
        ));
    }

    #[test]
    fn requires_an_open_workspace() {
        let f = fixture();
        assert!(matches!(
            resolve_existing(&[], &f.root).unwrap_err(),
            AppError::NoWorkspace
        ));
    }

    #[test]
    fn resolve_new_validates_parent_and_name() {
        let f = fixture();
        let roots = vec![canonicalize_dir(&f.root).unwrap()];
        let p = resolve_new(&roots, &f.root.join("src"), "lib.rs").unwrap();
        assert!(p.ends_with("src/lib.rs"));
        for bad in ["", " ", ".", "..", "a/b", "a\\b", "x\0y"] {
            assert!(
                resolve_new(&roots, &f.root, bad).is_err(),
                "accepted {bad:?}"
            );
        }
        assert!(matches!(
            resolve_new(&roots, &f.outside, "x.txt").unwrap_err(),
            AppError::PathOutsideWorkspace
        ));
        assert!(resolve_new(&roots, &f.root.join("src/main.rs"), "x").is_err());
        assert!(resolve_new(&roots, &f.root, &"a".repeat(256)).is_err());
    }

    #[test]
    fn canonicalize_dir_rejects_files() {
        let f = fixture();
        assert!(canonicalize_dir(&f.root.join("src/main.rs")).is_err());
    }
}

//! Single-directory listing for the explorer (one level, on demand; never a full-tree walk).

use std::fs;
use std::path::Path;

use serde::Serialize;

use super::excludes::is_excluded_name;
use super::path_string;
use crate::error::AppResult;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum EntryKind {
    File,
    Dir,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    pub name: String,
    pub path: String,
    pub kind: EntryKind,
    pub is_symlink: bool,
}

/// Lists `dir` (already validated by the path guard). Directories first, then case-insensitive by name.
pub fn list_dir(dir: &Path) -> AppResult<Vec<DirEntry>> {
    let mut out = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        }; // skip non-UTF-8 names
        if is_excluded_name(&name) {
            continue;
        }
        let file_type = entry.file_type()?;
        let is_symlink = file_type.is_symlink();
        // Follow symlinks for the kind; a broken link is shown as a file.
        let is_dir = if is_symlink {
            fs::metadata(entry.path()).is_ok_and(|m| m.is_dir())
        } else {
            file_type.is_dir()
        };
        out.push(DirEntry {
            path: path_string(&entry.path())?,
            name,
            kind: if is_dir {
                EntryKind::Dir
            } else {
                EntryKind::File
            },
            is_symlink,
        });
    }
    out.sort_by(|a, b| {
        (a.kind != EntryKind::Dir)
            .cmp(&(b.kind != EntryKind::Dir))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_sorted_and_filtered() {
        let tmp = tempfile::TempDir::new().unwrap();
        let r = tmp.path();
        fs::create_dir(r.join("src")).unwrap();
        fs::create_dir(r.join("node_modules")).unwrap();
        fs::create_dir(r.join("Assets")).unwrap();
        fs::write(r.join("b.txt"), "").unwrap();
        fs::write(r.join("A.md"), "").unwrap();
        fs::write(r.join(".env"), "").unwrap();
        let names: Vec<_> = list_dir(r).unwrap().into_iter().map(|e| e.name).collect();
        assert_eq!(names, vec!["Assets", "src", ".env", "A.md", "b.txt"]);
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_dirs_are_dirs() {
        let tmp = tempfile::TempDir::new().unwrap();
        fs::create_dir(tmp.path().join("real")).unwrap();
        std::os::unix::fs::symlink(tmp.path().join("real"), tmp.path().join("link")).unwrap();
        std::os::unix::fs::symlink(tmp.path().join("missing"), tmp.path().join("broken")).unwrap();
        let entries = list_dir(tmp.path()).unwrap();
        let link = entries.iter().find(|e| e.name == "link").unwrap();
        assert!(link.is_symlink && link.kind == EntryKind::Dir);
        assert_eq!(
            entries.iter().find(|e| e.name == "broken").unwrap().kind,
            EntryKind::File
        );
    }
}

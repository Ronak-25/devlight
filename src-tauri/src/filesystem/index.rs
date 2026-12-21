//! Lazily built list of workspace files for quick-open. Built on first use, rebuilt only after
//! the watcher reports a file being added or removed (not on content edits).

use std::path::{Path, PathBuf};

use serde::Serialize;

use super::excludes::is_excluded_name;
use super::fuzzy::{fuzzy_match, prepare_query};

pub const MAX_INDEXED_FILES: usize = 300_000;

pub struct FileIndex {
    root: PathBuf,
    /// Sorted, '/'-separated paths relative to `root`.
    files: Vec<String>,
    pub truncated: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickOpenItem {
    pub path: String,
    pub rel_path: String,
    pub score: i64,
    pub positions: Vec<u32>,
}

/// Walker shared by the index and content search: respects .gitignore (even outside git repos)
/// and the built-in excludes, includes dotfiles, does not follow symlinks.
pub fn workspace_walker(root: &Path) -> ignore::WalkBuilder {
    let mut b = ignore::WalkBuilder::new(root);
    b.hidden(false)
        .require_git(false)
        .follow_links(false)
        .filter_entry(|e| e.file_name().to_str().is_none_or(|n| !is_excluded_name(n)));
    b
}

impl FileIndex {
    pub fn build(root: &Path) -> Self {
        let mut files = Vec::new();
        let mut truncated = false;
        for entry in workspace_walker(root).build().flatten() {
            if !entry.file_type().is_some_and(|t| t.is_file()) {
                continue;
            }
            let Ok(rel) = entry.path().strip_prefix(root) else {
                continue;
            };
            let Some(rel) = rel.to_str() else { continue };
            if files.len() >= MAX_INDEXED_FILES {
                truncated = true;
                break;
            }
            files.push(rel.replace('\\', "/"));
        }
        files.sort_unstable();
        Self {
            root: root.to_path_buf(),
            files,
            truncated,
        }
    }

    pub fn len(&self) -> usize {
        self.files.len()
    }

    pub fn is_empty(&self) -> bool {
        self.files.is_empty()
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn contains(&self, path: &Path) -> bool {
        path.strip_prefix(&self.root)
            .ok()
            .and_then(Path::to_str)
            .is_some_and(|rel| {
                self.files
                    .binary_search_by(|f| f.as_str().cmp(&rel.replace('\\', "/")))
                    .is_ok()
            })
    }

    /// True if a change at `path` could alter the file list (anything except editing a known file).
    pub fn is_structural_change(&self, path: &Path) -> bool {
        !(path.is_file() && self.contains(path))
    }

    pub fn query(&self, query: &str, limit: usize) -> Vec<QuickOpenItem> {
        let q = prepare_query(query);
        let mut scored: Vec<(i64, usize, Vec<u32>)> = self
            .files
            .iter()
            .enumerate()
            .filter_map(|(i, f)| fuzzy_match(&q, f).map(|m| (m.score, i, m.positions)))
            .collect();
        // Highest score first; ties: shorter path, then alphabetical (index order).
        scored.sort_unstable_by(|a, b| {
            b.0.cmp(&a.0)
                .then(self.files[a.1].len().cmp(&self.files[b.1].len()))
                .then(a.1.cmp(&b.1))
        });
        scored
            .into_iter()
            .take(limit)
            .map(|(score, i, positions)| {
                let rel = &self.files[i];
                QuickOpenItem {
                    path: self.root.join(rel).to_string_lossy().into_owned(),
                    rel_path: rel.clone(),
                    score,
                    positions,
                }
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn indexes_respecting_ignores() {
        let tmp = tempfile::TempDir::new().unwrap();
        let r = tmp.path();
        fs::create_dir_all(r.join("src/app")).unwrap();
        fs::create_dir_all(r.join("node_modules/x")).unwrap();
        fs::create_dir_all(r.join("logs")).unwrap();
        fs::write(r.join("src/app/App.tsx"), "").unwrap();
        fs::write(r.join("src/main.ts"), "").unwrap();
        fs::write(r.join("node_modules/x/index.js"), "").unwrap();
        fs::write(r.join("logs/a.log"), "").unwrap();
        fs::write(r.join(".gitignore"), "logs/\n").unwrap();
        let idx = FileIndex::build(r);
        let rels: Vec<_> = idx.query("", 100).into_iter().map(|i| i.rel_path).collect();
        assert_eq!(rels, vec![".gitignore", "src/main.ts", "src/app/App.tsx"]);
        assert_eq!(idx.query("app", 10)[0].rel_path, "src/app/App.tsx");
        assert!(idx.contains(&r.join("src/main.ts")));
        assert!(!idx.is_structural_change(&r.join("src/main.ts")));
        assert!(idx.is_structural_change(&r.join("src/new.ts")));
    }
}

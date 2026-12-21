use std::path::{Path, PathBuf};

use crate::error::AppResult;
use crate::filesystem::path_guard;

/// Folders the user explicitly opened. Only paths inside these are reachable from the WebView.
#[derive(Debug, Default)]
pub struct WorkspaceRoots {
    roots: Vec<PathBuf>,
}

impl WorkspaceRoots {
    /// Replaces the authorised roots with a single canonical root (MVP: one workspace per window).
    pub fn set_single(&mut self, canonical_root: PathBuf) {
        self.roots = vec![canonical_root];
    }

    pub fn clear(&mut self) {
        self.roots.clear();
    }

    pub fn as_slice(&self) -> &[PathBuf] {
        &self.roots
    }

    pub fn resolve_existing(&self, requested: &Path) -> AppResult<PathBuf> {
        path_guard::resolve_existing(&self.roots, requested)
    }

    /// The single root (MVP), or `NoWorkspace`.
    pub fn primary(&self) -> AppResult<&Path> {
        self.roots
            .first()
            .map(PathBuf::as_path)
            .ok_or(crate::error::AppError::NoWorkspace)
    }

    pub fn is_root(&self, path: &Path) -> bool {
        self.roots.iter().any(|r| r == path)
    }

    /// Lexical containment check for paths that may no longer exist (e.g. a deleted open file).
    pub fn contains_lexically(&self, path: &Path) -> bool {
        path.is_absolute()
            && !path
                .components()
                .any(|c| matches!(c, std::path::Component::ParentDir))
            && self.roots.iter().any(|r| path.starts_with(r))
    }

    pub fn resolve_new(&self, parent: &Path, name: &str) -> AppResult<PathBuf> {
        path_guard::resolve_new(&self.roots, parent, name)
    }
}

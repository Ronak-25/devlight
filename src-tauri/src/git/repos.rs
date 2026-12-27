//! The repositories of a project: the one the folder is in, and those in its sub-folders (a
//! folder that holds `backend` and `frontend`, each its own repository). Only directory listings
//! and small files are read; no git command runs for the ones found below the folder.

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;

use super::{repo_root, Git};
use crate::error::{AppError, AppResult};
use crate::filesystem::excludes::EXCLUDED_NAMES;

/// Folders below the project's that are looked into. A repository found is not searched further.
const MAX_DEPTH: usize = 3;
const MAX_DIRS: usize = 2000;
pub const MAX_REPOS: usize = 50;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Repo {
    pub root: String,
    /// The path below the project's folder, or the folder's own name.
    pub name: String,
    /// The checked-out branch; None when HEAD is detached.
    pub branch: Option<String>,
}

/// The folder with HEAD and the refs: `.git` itself, or where a `.git` file points (submodules,
/// worktrees). None when `dir` is not the top of a repository.
fn git_dir(dir: &Path) -> Option<PathBuf> {
    let dot = dir.join(".git");
    let meta = fs::metadata(&dot).ok()?;
    let found = if meta.is_dir() {
        dot
    } else if meta.len() < 4096 {
        let text = fs::read_to_string(&dot).ok()?;
        dir.join(text.trim().strip_prefix("gitdir:")?.trim())
    } else {
        return None;
    };
    found.join("HEAD").is_file().then_some(found)
}

fn branch(dir: &Path) -> Option<String> {
    let head = fs::read_to_string(git_dir(dir)?.join("HEAD")).ok()?;
    head.trim().strip_prefix("ref: refs/heads/").map(str::to_string)
}

/// Repositories below `workspace`, by path. `workspace` itself is not one of them.
fn below(workspace: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let mut level = vec![workspace.to_path_buf()];
    let mut read = 0;
    for _ in 0..MAX_DEPTH {
        let mut next = Vec::new();
        for dir in level {
            if read == MAX_DIRS {
                break;
            }
            read += 1;
            let Ok(entries) = fs::read_dir(&dir) else { continue };
            for e in entries.flatten() {
                let name = e.file_name();
                let name = name.to_string_lossy();
                // Not through links: they can lead outside the project, or in circles.
                if name.starts_with('.') || EXCLUDED_NAMES.contains(&name.as_ref()) || !e.file_type().is_ok_and(|t| t.is_dir()) {
                    continue;
                }
                let path = e.path();
                if git_dir(&path).is_some() {
                    found.push(path);
                } else {
                    next.push(path);
                }
            }
        }
        level = next;
    }
    found.sort();
    found
}

pub fn list(git: &Git, workspace: &Path) -> AppResult<Vec<Repo>> {
    let own = repo_root(git, workspace)?;
    let repo = |root: &Path| Repo {
        name: match root.strip_prefix(workspace) {
            Ok(rel) if !rel.as_os_str().is_empty() => rel.to_string_lossy().replace('\\', "/"),
            _ => root.file_name().unwrap_or(root.as_os_str()).to_string_lossy().into_owned(),
        },
        branch: branch(root),
        root: root.to_string_lossy().into_owned(),
    };
    let mut out: Vec<Repo> = own.iter().map(|r| repo(r)).collect();
    out.extend(below(workspace).iter().map(|r| repo(r)));
    out.truncate(MAX_REPOS);
    Ok(out)
}

/// The repository to work on: `wanted` (one that [`list`] named), or the one the project's folder
/// is in. None when it is no longer there. One outside the project is refused.
pub fn resolve(git: &Git, workspace: &Path, wanted: Option<&str>) -> AppResult<Option<PathBuf>> {
    let Some(wanted) = wanted else {
        return repo_root(git, workspace);
    };
    let Ok(path) = dunce::canonicalize(wanted) else {
        return Ok(None);
    };
    let dir = if path.starts_with(workspace) {
        path.as_path()
    } else if workspace.starts_with(&path) {
        workspace
    } else {
        return Err(AppError::PathOutsideWorkspace);
    };
    // Git looks upwards: with a broken `.git` here it would answer with another repository.
    Ok(repo_root(git, dir)?.filter(|r| *r == path))
}

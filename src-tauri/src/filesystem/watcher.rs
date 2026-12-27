//! Recursive workspace watcher (FSEvents on macOS, inotify on Linux, ReadDirectoryChangesW on
//! Windows) with debouncing. Excluded directories are filtered here so their churn
//! (e.g. `npm install`) never reaches the WebView.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::time::Duration;

use notify_debouncer_mini::notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{new_debouncer, DebounceEventResult, DebouncedEventBatch, Debouncer};

use super::excludes::is_excluded_path;
use crate::error::{AppError, AppResult};

const DEBOUNCE: Duration = Duration::from_millis(150);

/// Stops watching when dropped.
pub struct WorkspaceWatcher {
    _debouncer: Debouncer<RecommendedWatcher>,
}

pub fn start(
    root: PathBuf,
    on_change: impl Fn(Vec<PathBuf>) + Send + 'static,
    on_git_change: impl Fn() + Send + 'static,
) -> AppResult<WorkspaceWatcher> {
    let filter_root = root.clone();
    let mut debouncer = new_debouncer(DEBOUNCE, move |res: DebounceEventResult| match res {
        Ok(DebouncedEventBatch::Events(events)) => {
            if events
                .iter()
                .any(|e| is_git_metadata(&filter_root, &e.path))
            {
                on_git_change();
            }
            let paths = relevant_paths(&filter_root, events.into_iter().map(|e| e.path));
            if !paths.is_empty() {
                on_change(paths);
            }
        }
        // Events were dropped by the OS: report the root so everything is refreshed.
        // (Also any future batch kind: treat it conservatively.)
        Ok(_) => on_change(vec![filter_root.clone()]),
        Err(e) => log::warn!("file watcher error: {e}"),
    })
    .map_err(AppError::internal)?;
    debouncer
        .watcher()
        .watch(&root, RecursiveMode::Recursive)
        .map_err(AppError::internal)?;
    Ok(WorkspaceWatcher {
        _debouncer: debouncer,
    })
}

/// Changes in a `.git` that alter what Source Control shows: HEAD, the index, refs, merge state.
/// The project's own, or that of a repository in one of its folders.
/// Lock files and objects are ignored (they churn during every git command).
pub fn is_git_metadata(root: &Path, path: &Path) -> bool {
    let Ok(rel) = path.strip_prefix(root) else {
        return false;
    };
    let rel = rel.to_string_lossy();
    let Some((dir, rel)) = rel
        .strip_prefix(".git/")
        .map(|r| ("", r))
        .or_else(|| rel.split_once("/.git/"))
    else {
        return false;
    };
    if rel.ends_with(".lock") || (!dir.is_empty() && is_excluded_path(root, &root.join(dir))) {
        return false;
    }
    // Submodules and worktrees keep theirs in a folder of this one.
    let nested = rel.starts_with("modules/") || rel.starts_with("worktrees/");
    let name = if nested { rel.rsplit('/').next().unwrap_or(rel) } else { rel };
    matches!(
        name,
        "HEAD"
            | "index"
            | "packed-refs"
            | "MERGE_HEAD"
            | "ORIG_HEAD"
            | "FETCH_HEAD"
            | "CHERRY_PICK_HEAD"
            | "REVERT_HEAD"
    ) && !(nested && (rel.contains("/logs/") || rel.contains("/objects/")))
        || rel.starts_with("refs/")
        || nested && rel.contains("/refs/") && !rel.contains("/logs/")
        || rel.starts_with("rebase-merge")
        || rel.starts_with("rebase-apply")
}

/// Deduplicated, sorted, excluding ignored directories.
pub fn relevant_paths(root: &Path, paths: impl Iterator<Item = PathBuf>) -> Vec<PathBuf> {
    paths
        .filter(|p| p.starts_with(root) && !is_excluded_path(root, p))
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    #[test]
    fn filters_and_dedups() {
        let root = Path::new("/ws");
        let input = [
            "/ws/a.ts",
            "/ws/a.ts",
            "/ws/node_modules/x/y.js",
            "/other/z",
            "/ws/src/b.ts",
        ]
        .map(PathBuf::from);
        assert_eq!(
            relevant_paths(root, input.into_iter()),
            vec![PathBuf::from("/ws/a.ts"), PathBuf::from("/ws/src/b.ts")]
        );
    }

    #[test]
    fn git_metadata_filter() {
        let r = Path::new("/ws");
        for yes in [
            "/ws/.git/HEAD",
            "/ws/.git/index",
            "/ws/.git/refs/heads/main",
            "/ws/.git/MERGE_HEAD",
            "/ws/backend/.git/HEAD",
            "/ws/apps/web/.git/refs/heads/feature/x",
            "/ws/.git/modules/lib/HEAD",
            "/ws/.git/modules/lib/refs/heads/main",
            "/ws/.git/worktrees/w/HEAD",
        ] {
            assert!(is_git_metadata(r, Path::new(yes)), "{yes}");
        }
        for no in [
            "/ws/.git/index.lock",
            "/ws/.git/objects/ab/cd",
            "/ws/src/HEAD",
            "/ws/.git/logs/HEAD",
            "/ws/backend/.git/index.lock",
            "/ws/backend/.git/logs/HEAD",
            "/ws/node_modules/x/.git/HEAD",
            "/ws/.git/modules/lib/logs/HEAD",
            "/ws/.git/modules/lib/logs/refs/heads/main",
            "/ws/.github/HEAD",
        ] {
            assert!(!is_git_metadata(r, Path::new(no)), "{no}");
        }
    }

    #[test]
    fn reports_git_metadata_changes_from_the_cli() {
        let tmp = tempfile::TempDir::new().unwrap();
        let root = dunce::canonicalize(tmp.path()).unwrap();
        let git = |args: &[&str]| {
            let ok = std::process::Command::new("git")
                .args(args)
                .current_dir(&root)
                .output()
                .unwrap()
                .status
                .success();
            assert!(ok, "git {args:?}");
        };
        git(&["init", "-q", "-b", "main"]);
        std::fs::write(root.join("a.txt"), "a").unwrap();
        let (tx, rx) = mpsc::channel();
        let (ftx, frx) = mpsc::channel();
        let _w = start(
            root.clone(),
            move |p| {
                let _ = ftx.send(p);
            },
            move || {
                let _ = tx.send(());
            },
        )
        .unwrap();
        std::thread::sleep(Duration::from_millis(300));
        git(&["add", "a.txt"]); // writes .git/index
        assert!(
            rx.recv_timeout(Duration::from_secs(3)).is_ok(),
            "no git-changed after git add"
        );
        // .git paths never reach the explorer.
        while let Ok(batch) = frx.try_recv() {
            assert!(
                !batch.iter().any(|p| p.starts_with(root.join(".git"))),
                "{batch:?}"
            );
        }
    }

    #[test]
    fn reports_real_changes() {
        let tmp = tempfile::TempDir::new().unwrap();
        let root = dunce::canonicalize(tmp.path()).unwrap();
        std::fs::create_dir(root.join("node_modules")).unwrap();
        let (tx, rx) = mpsc::channel();
        let _w = start(
            root.clone(),
            move |p| {
                let _ = tx.send(p);
            },
            || {},
        )
        .unwrap();
        std::thread::sleep(Duration::from_millis(300));
        std::fs::write(root.join("node_modules/ignored.js"), "x").unwrap();
        std::fs::write(root.join("seen.txt"), "x").unwrap();
        let mut seen = Vec::new();
        while let Ok(batch) = rx.recv_timeout(Duration::from_secs(3)) {
            seen.extend(batch);
            if seen.iter().any(|p: &PathBuf| p.ends_with("seen.txt")) {
                break;
            }
        }
        assert!(seen.iter().any(|p| p.ends_with("seen.txt")), "{seen:?}");
        assert!(
            !seen
                .iter()
                .any(|p| p.starts_with(root.join("node_modules"))),
            "{seen:?}"
        );
    }
}

//! Files and folders given to DevLite from outside: a double-click in the Finder, a drop on the
//! Dock icon, or `devlite <path>` in a terminal. The user chose them there, so they open: a folder
//! as a project tab, a file in the project it belongs to.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager};

use crate::commands::tabs;
use crate::error::{AppError, AppResult};
use crate::filesystem::{path_guard, path_string};
use crate::shell_env;
use crate::state::{lock, AppState};

pub const OPEN_FILES_EVENT: &str = "open-files";

/// Given before the app was ready (macOS sends them first when they start it).
static EARLY: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

pub fn received(app: &AppHandle, paths: Vec<PathBuf>) {
    if app.try_state::<AppState>().is_none() {
        if let Ok(mut early) = lock(&EARLY) {
            early.extend(paths);
        }
        return;
    }
    let app = app.clone();
    // Not on the main thread: a new page waits for it.
    std::thread::spawn(move || {
        for path in paths {
            if let Err(e) = open(&app, &path) {
                log::warn!("could not open {}: {e}", path.display());
            }
        }
    });
}

/// What came before the app was ready.
pub fn early() -> Vec<PathBuf> {
    lock(&EARLY).map(|mut e| std::mem::take(&mut *e)).unwrap_or_default()
}

/// The folder to open for `path`, and the file in it, if it is one.
pub fn target(path: &Path, open: &[PathBuf], home: Option<&Path>) -> AppResult<(PathBuf, Option<PathBuf>)> {
    let path = dunce::canonicalize(path).map_err(|_| AppError::NotFound(path.to_string_lossy().into_owned()))?;
    if path.is_dir() {
        return Ok((path_guard::canonicalize_dir(&path)?, None));
    }
    let parent = path.parent().ok_or_else(|| AppError::InvalidPath("no folder".into()))?;
    // An open project that has it (the closest one), else its repository, else its own folder.
    let root = open
        .iter()
        .filter(|r| path.starts_with(r))
        .max_by_key(|r| r.components().count())
        .cloned()
        .or_else(|| {
            parent
                .ancestors()
                .take_while(|a| Some(*a) != home && a.parent().is_some())
                .find(|a| a.join(".git").exists())
                .map(Path::to_path_buf)
        })
        .unwrap_or_else(|| parent.to_path_buf());
    Ok((root, Some(path)))
}

fn home() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from).and_then(|h| dunce::canonicalize(h).ok())
}

/// Keeps `file` for the page of its project, which asks for it (`take`).
fn keep(state: &AppState, root: &Path, file: Option<PathBuf>) -> AppResult<()> {
    if let Some(file) = file {
        let file = path_string(&file)?;
        lock(&state.to_open)?.entry(root.to_path_buf()).or_default().push(file);
    }
    Ok(())
}

/// At startup: the folder to begin with; its file waits for the page.
pub fn first(state: &AppState, path: &Path) -> AppResult<PathBuf> {
    let (root, file) = target(path, &[], home().as_deref())?;
    keep(state, &root, file)?;
    Ok(root)
}

fn open(app: &AppHandle, path: &Path) -> AppResult<()> {
    let state = app.state::<AppState>();
    let folders: Vec<PathBuf> = state.workspaces().iter().filter_map(|(_, w)| w.folder()).collect();
    let (root, file) = target(path, &folders, home().as_deref())?;
    let has_file = file.is_some();
    // Before the page is asked for: one that loads quickly must find it.
    keep(&state, &root, file)?;
    let from = tabs::front_page(app).unwrap_or_else(|| "main".to_owned());
    tabs::open_in_tab(app, &state, &from, &root)?;
    if has_file {
        // A page that has the project already.
        for (label, ws) in state.workspaces() {
            if ws.root().as_deref() == Some(root.as_path()) {
                let _ = app.emit_to(label.as_str(), OPEN_FILES_EVENT, ());
            }
        }
    }
    Ok(())
}

pub fn take(state: &AppState, root: &Path) -> AppResult<Vec<String>> {
    Ok(lock(&state.to_open)?.remove(root).unwrap_or_default())
}

// ---- the `devlite` command -----------------------------------------------------------------------

const MARK: &str = "# Installed by DevLite";
const SCRIPT: &str = r#"#!/bin/sh
# Installed by DevLite: `devlite .` opens this folder, `devlite notes.md` a file.
for path in "$@"; do
  if [ ! -e "$path" ]; then
    echo "devlite: $path: no such file or folder" >&2
    exit 1
  fi
done
i=$#
while [ "$i" -gt 0 ]; do
  path=$1
  shift
  case $path in -*) path=./$path ;; esac
  set -- "$@" "$path"
  i=$((i - 1))
done
exec /usr/bin/open -b com.devlite.editor "$@"
"#;

/// Writes the command to the first usual folder that is on the user's PATH and may be written.
/// Someone else's `devlite` is left alone.
fn install_to(folders: &[PathBuf], path: &str) -> AppResult<PathBuf> {
    let on_path: Vec<&str> = path.split(shell_env::path_sep()).map(|p| p.trim_end_matches('/')).collect();
    for dir in folders.iter().filter(|d| d.is_dir() && on_path.iter().any(|p| Path::new(p) == d.as_path())) {
        let file = dir.join("devlite");
        if file.symlink_metadata().is_ok() && !std::fs::read_to_string(&file).is_ok_and(|t| t.contains(MARK)) {
            return Err(AppError::AlreadyExists(format!("{} is another program", file.display())));
        }
        if std::fs::write(&file, SCRIPT).is_err() {
            continue;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755))?;
        }
        return Ok(file);
    }
    Err(AppError::Unsupported(
        "No folder for it was found. Create ~/.local/bin, add it to your PATH, and try again.".into(),
    ))
}

pub fn install_command() -> AppResult<PathBuf> {
    if !cfg!(target_os = "macos") {
        return Err(AppError::Unsupported("Only on a Mac for now".into()));
    }
    let mut folders = vec![PathBuf::from("/opt/homebrew/bin"), PathBuf::from("/usr/local/bin")];
    if let Some(h) = std::env::var_os("HOME").map(PathBuf::from) {
        folders.extend([h.join(".local/bin"), h.join("bin")]);
    }
    install_to(&folders, &shell_env::login_path().path)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn a_file_opens_in_the_project_it_belongs_to() {
        let tmp = tempfile::tempdir().unwrap();
        let home = dunce::canonicalize(tmp.path()).unwrap();
        for d in ["shop/.git", "shop/docs", "shop/api/src", "Downloads", ".git"] {
            std::fs::create_dir_all(home.join(d)).unwrap();
        }
        for f in ["shop/docs/a.md", "shop/api/src/b.ts", "Downloads/c.md"] {
            std::fs::write(home.join(f), "x").unwrap();
        }
        let at = |f: &str, open: &[PathBuf]| target(&home.join(f), open, Some(&home)).unwrap();
        assert_eq!(at("shop/docs/a.md", &[]), (home.join("shop"), Some(home.join("shop/docs/a.md"))));
        // The closest open project wins; a repository in the home folder itself does not count.
        let open = [home.join("shop"), home.join("shop/api")];
        assert_eq!(at("shop/api/src/b.ts", &open).0, home.join("shop/api"));
        assert_eq!(at("Downloads/c.md", &[]).0, home.join("Downloads"));
        assert_eq!(at("shop/docs", &open), (home.join("shop/docs"), None));
        assert!(target(&home.join("gone.md"), &[], None).is_err());
    }

    #[test]
    fn installs_the_command_where_it_is_found() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = |n: &str| {
            let d = tmp.path().join(n);
            std::fs::create_dir_all(&d).unwrap();
            d
        };
        let (off, on) = (dir("off"), dir("on"));
        let path = format!("/usr/bin:{}", on.display());
        let folders = [off.clone(), on.clone()];
        let file = install_to(&folders, &path).unwrap();
        assert_eq!(file, on.join("devlite"));
        assert!(!off.join("devlite").exists());
        assert!(install_to(&folders, &path).is_ok(), "again, over its own");
        // A path that is not there is said, and nothing opens.
        let out = std::process::Command::new(&file).arg("/no such file").output().unwrap();
        assert!(!out.status.success() && String::from_utf8_lossy(&out.stderr).contains("/no such file"));
        std::fs::write(&file, "#!/bin/sh\necho mine\n").unwrap();
        assert!(install_to(&folders, &path).is_err());
        assert!(install_to(&folders, "/usr/bin").is_err());
    }
}

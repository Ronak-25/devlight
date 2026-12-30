use std::collections::HashMap;
use std::ops::Deref;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, MutexGuard, RwLock, RwLockReadGuard, RwLockWriteGuard};
use std::time::Instant;

use tauri::ipc::{CommandArg, CommandItem, InvokeError};
use tauri::Manager;

use crate::error::{AppError, AppResult};
use crate::filesystem::index::FileIndex;
use crate::filesystem::watcher::WorkspaceWatcher;
use crate::lsp::LspManager;
use crate::terminal::TerminalManager;
use crate::workspace::db::Database;
use crate::workspace::roots::WorkspaceRoots;

/// Quick-open index for the current workspace. `dirty` is set by the watcher on structural changes.
#[derive(Default)]
pub struct IndexSlot {
    pub current: Option<Arc<FileIndex>>,
    pub dirty: bool,
}

/// One window's project: its folder, file watcher, search, terminals and language servers.
/// Every window has its own, so several projects can be open at once (like VS Code windows).
#[derive(Default)]
pub struct Workspace {
    roots: RwLock<WorkspaceRoots>,
    pub watcher: Mutex<Option<WorkspaceWatcher>>,
    pub index: Arc<Mutex<IndexSlot>>,
    /// Cancellation flag of the running content search, if any.
    pub search: Mutex<Option<Arc<AtomicBool>>>,
    /// Folder this window opens at startup: `devlite <folder>` for the first window, or the
    /// folder the user chose to open in a new window. Taken once.
    pub initial_folder: Mutex<Option<PathBuf>>,
    pub terminals: TerminalManager,
    pub lsp: LspManager,
    pub debug: crate::debug::DebugManager,
    /// Process group of the running tests, or of a build before debugging.
    pub run: Mutex<Option<u32>>,
    /// File watching is stopped while this project's tab is in the background.
    pub paused: AtomicBool,
    pub sleep: Arc<Mutex<SleepTimer>>,
}

impl Workspace {
    pub fn roots(&self) -> AppResult<RwLockReadGuard<'_, WorkspaceRoots>> {
        self.roots.read().map_err(|_| poisoned())
    }

    pub fn roots_mut(&self) -> AppResult<RwLockWriteGuard<'_, WorkspaceRoots>> {
        self.roots.write().map_err(|_| poisoned())
    }

    /// Closes the project: terminals and language servers stop, the watcher and index go.
    pub fn close(&self) -> AppResult<()> {
        // Terminals run inside the workspace; they do not outlive it.
        self.terminals.close_all();
        self.lsp.stop_all();
        self.debug.stop();
        self.stop_run();
        lock(&self.watcher)?.take(); // dropping stops the watcher
        *lock(&self.index)? = IndexSlot::default();
        if let Some(c) = lock(&self.search)?.take() {
            c.store(true, std::sync::atomic::Ordering::Relaxed);
        }
        self.roots_mut()?.clear();
        self.paused.store(false, std::sync::atomic::Ordering::Relaxed);
        lock(&self.sleep)?.since = None;
        Ok(())
    }

    /// The open folder, if any.
    pub fn root(&self) -> Option<PathBuf> {
        self.roots().ok()?.primary().ok().map(std::path::Path::to_path_buf)
    }

    /// The open folder, or the one this page will open when it loads.
    pub fn folder(&self) -> Option<PathBuf> {
        self.root()
            .or_else(|| self.initial_folder.lock().ok()?.clone())
    }
}

/// How long a project's tab has been in the background, for putting it to sleep.
#[derive(Debug, Default)]
pub struct SleepTimer {
    /// When it went to the background, or was last asked; `None` while it is in front.
    pub since: Option<Instant>,
    /// A thread is waiting on this timer (one at most, however often the tab is switched).
    pub waiting: bool,
}

/// The project tabs of one window, in order. Each tab is a page (webview) of its own, keyed by
/// the page label; a page is created only when its tab is first shown. `pages` are the pages
/// that exist (the window's own first page always does, even with no project: then it is the
/// welcome page, or a spare one reused for the next tab).
#[derive(Debug, Default, Clone)]
pub struct WindowTabs {
    pub order: Vec<String>,
    pub active: Option<String>,
    pub pages: Vec<String>,
    /// Pages whose frontend has loaded and listens for events.
    pub ready: Vec<String>,
    /// The window's Claude tab (claude.ai in a webview of its own, not one of `pages`).
    pub claude: ClaudeTab,
    /// The window's first page is asleep: it cannot be closed, so it is only emptied.
    pub first_asleep: bool,
    /// The address it loads when it wakes.
    pub first_url: Option<tauri::Url>,
    /// The first page is loading again and comes to the front when it is ready.
    pub first_waking: bool,
}

impl WindowTabs {
    /// Takes a background tab's page away: the tab stays, as a name until it is shown again.
    /// `fresh`: the label its next page gets, as this one is still closing (the window's first
    /// page keeps its own). False, with nothing changed, if the tab is in front or gone.
    pub fn put_to_sleep(&mut self, window: &str, page: &str, fresh: &str) -> bool {
        if self.active.as_deref() == Some(page) || !self.ready.iter().any(|l| l == page) {
            return false;
        }
        let Some(i) = self.order.iter().position(|l| l == page) else {
            return false;
        };
        self.ready.retain(|l| l != page);
        if page == window {
            self.first_asleep = true;
        } else {
            fresh.clone_into(&mut self.order[i]);
            self.pages.retain(|l| l != page);
        }
        true
    }

    /// The first page is wanted again. True if it has to load.
    pub fn wake_first(&mut self) -> bool {
        let asleep = std::mem::take(&mut self.first_asleep);
        self.first_waking |= asleep;
        asleep
    }

    /// The pages that may be told something. Not a first page that sleeps: talking to it would
    /// start its web process again.
    pub fn awake_pages(&self, window: &str) -> impl Iterator<Item = &String> {
        let asleep = self.first_asleep.then(|| window.to_owned());
        self.pages.iter().filter(move |p| asleep.as_ref() != Some(*p))
    }
}

/// The Claude tab of a window. See `commands::claude_tab`.
#[derive(Debug, Default, Clone)]
pub struct ClaudeTab {
    /// In the tab strip: its webview exists.
    pub open: bool,
    /// In front of the project tabs.
    pub active: bool,
    /// Why claude.ai could not be loaded; the page shows it with Retry.
    pub error: Option<String>,
    /// Where it sits, measured by the page.
    pub insets: crate::commands::claude_tab::Insets,
}

/// Closing a window or quitting: each page in turn settles its unsaved work.
#[derive(Debug, Clone)]
pub struct CloseChain {
    pub pending: std::collections::VecDeque<String>,
    pub then: CloseThen,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CloseThen {
    DestroyWindow(String),
    Quit,
}

/// Process-wide state managed by Tauri.
pub struct AppState {
    db: Mutex<Database>,
    /// Each page's project, by page (webview) label.
    windows: Mutex<HashMap<String, Arc<Workspace>>>,
    /// Project tabs, by window label.
    pub tabs: Mutex<HashMap<String, WindowTabs>>,
    pub closing: Mutex<Option<CloseChain>>,
    /// Files given from outside (Finder, `devlite`), by project, until its page asks for them.
    pub to_open: Mutex<HashMap<PathBuf, Vec<String>>>,
    #[cfg(feature = "db")]
    pub databases: crate::database::DbManager,
    #[cfg(feature = "ai")]
    pub ai: crate::ai::AiManager,
    pub resources: std::sync::Arc<crate::resources::Sampler>,
}

impl AppState {
    pub fn new(db: Database) -> Self {
        Self {
            db: Mutex::new(db),
            windows: Mutex::new(HashMap::new()),
            tabs: Mutex::new(HashMap::new()),
            closing: Mutex::new(None),
            to_open: Mutex::default(),
            #[cfg(feature = "db")]
            databases: crate::database::DbManager::default(),
            #[cfg(feature = "ai")]
            ai: crate::ai::AiManager::default(),
            resources: std::sync::Arc::default(),
        }
    }

    pub fn db(&self) -> AppResult<MutexGuard<'_, Database>> {
        self.db.lock().map_err(|_| poisoned())
    }

    /// The project of the window with this label (created empty on first use).
    pub fn workspace(&self, label: &str) -> Arc<Workspace> {
        let mut map = self
            .windows
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        Arc::clone(map.entry(label.to_owned()).or_default())
    }

    /// Forgets a closed window's project; the caller closes it.
    pub fn remove_workspace(&self, label: &str) -> Option<Arc<Workspace>> {
        self.windows
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(label)
    }

    /// Gives a page a new, empty project that will open `folder`; the caller closes the old one.
    pub fn renew_workspace(&self, label: &str, folder: PathBuf) -> Option<Arc<Workspace>> {
        let fresh = Workspace {
            initial_folder: Mutex::new(Some(folder)),
            ..Workspace::default()
        };
        self.windows
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(label.to_owned(), Arc::new(fresh))
    }

    /// Every window's project, with its window label.
    pub fn workspaces(&self) -> Vec<(String, Arc<Workspace>)> {
        self.windows
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .iter()
            .map(|(l, w)| (l.clone(), Arc::clone(w)))
            .collect()
    }
}

/// The calling window's project, as a command argument: `ws: Ws`.
pub struct Ws {
    pub label: String,
    inner: Arc<Workspace>,
}

impl Ws {
    pub fn arc(&self) -> Arc<Workspace> {
        Arc::clone(&self.inner)
    }
}

impl Deref for Ws {
    type Target = Workspace;
    fn deref(&self) -> &Workspace {
        &self.inner
    }
}

impl<'de, R: tauri::Runtime> CommandArg<'de, R> for Ws {
    fn from_command(command: CommandItem<'de, R>) -> Result<Self, InvokeError> {
        let webview = command.message.webview_ref();
        let state = webview
            .try_state::<AppState>()
            .ok_or_else(|| InvokeError::from("DevLite is still starting"))?;
        let label = webview.label().to_owned();
        Ok(Ws {
            inner: state.workspace(&label),
            label,
        })
    }
}

pub fn poisoned() -> AppError {
    AppError::internal("internal lock poisoned")
}

pub fn lock<T>(m: &Mutex<T>) -> AppResult<MutexGuard<'_, T>> {
    m.lock().map_err(|_| poisoned())
}

#[cfg(test)]
mod tests {
    use super::WindowTabs;

    fn tabs() -> WindowTabs {
        let v = |l: &[&str]| l.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
        WindowTabs {
            order: v(&["main", "main-p2", "main-p3"]),
            active: Some("main-p3".into()),
            pages: v(&["main", "main-p2", "main-p3"]),
            ready: v(&["main", "main-p2", "main-p3"]),
            ..WindowTabs::default()
        }
    }

    #[test]
    fn a_background_tab_keeps_its_place_under_a_new_label() {
        let mut t = tabs();
        assert!(t.put_to_sleep("main", "main-p2", "main-p9"));
        assert_eq!(t.order, ["main", "main-p9", "main-p3"]);
        assert_eq!(t.pages, ["main", "main-p3"]);
        assert_eq!(t.ready, ["main", "main-p3"]);
        assert!(!t.first_asleep);
    }

    #[test]
    fn the_first_page_stays_and_wakes_once() {
        let mut t = tabs();
        assert!(t.put_to_sleep("main", "main", "main-p9"));
        assert_eq!(t.order, ["main", "main-p2", "main-p3"]);
        assert_eq!(t.pages.len(), 3);
        assert!(t.first_asleep);
        assert_eq!(t.awake_pages("main").collect::<Vec<_>>(), ["main-p2", "main-p3"]);
        assert!(!t.put_to_sleep("main", "main", "main-p9"), "already asleep");
        assert!(t.wake_first());
        assert!(t.first_waking);
        assert!(!t.wake_first(), "loading already");
    }

    #[test]
    fn the_tab_in_front_or_a_closed_one_does_not_sleep() {
        let mut t = tabs();
        assert!(!t.put_to_sleep("main", "main-p3", "main-p9"));
        assert!(!t.put_to_sleep("main", "gone", "main-p9"));
        assert_eq!(t.order, tabs().order);
        assert_eq!(t.ready, tabs().ready);
    }
}

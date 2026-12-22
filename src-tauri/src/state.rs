use std::collections::HashMap;
use std::ops::Deref;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, MutexGuard, RwLock, RwLockReadGuard, RwLockWriteGuard};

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
    /// File watching is stopped while this project's tab is in the background.
    pub paused: AtomicBool,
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
        lock(&self.watcher)?.take(); // dropping stops the watcher
        *lock(&self.index)? = IndexSlot::default();
        if let Some(c) = lock(&self.search)?.take() {
            c.store(true, std::sync::atomic::Ordering::Relaxed);
        }
        self.roots_mut()?.clear();
        self.paused.store(false, std::sync::atomic::Ordering::Relaxed);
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

use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, MutexGuard, RwLock, RwLockReadGuard, RwLockWriteGuard};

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

/// Process-wide state managed by Tauri.
pub struct AppState {
    db: Mutex<Database>,
    roots: RwLock<WorkspaceRoots>,
    pub watcher: Mutex<Option<WorkspaceWatcher>>,
    pub index: Arc<Mutex<IndexSlot>>,
    /// Cancellation flag of the running content search, if any.
    pub search: Mutex<Option<Arc<AtomicBool>>>,
    /// Folder passed on the command line (`devlite <folder>`), opened once at startup.
    pub initial_folder: Mutex<Option<std::path::PathBuf>>,
    pub terminals: TerminalManager,
    pub lsp: LspManager,
    #[cfg(feature = "db")]
    pub databases: crate::database::DbManager,
    pub resources: std::sync::Arc<crate::resources::Sampler>,
}

impl AppState {
    pub fn new(db: Database) -> Self {
        Self {
            db: Mutex::new(db),
            roots: RwLock::new(WorkspaceRoots::default()),
            watcher: Mutex::new(None),
            index: Arc::new(Mutex::new(IndexSlot::default())),
            search: Mutex::new(None),
            #[cfg(feature = "db")]
            databases: crate::database::DbManager::default(),
            resources: std::sync::Arc::default(),
            initial_folder: Mutex::new(None),
            terminals: TerminalManager::default(),
            lsp: LspManager::default(),
        }
    }

    pub fn db(&self) -> AppResult<MutexGuard<'_, Database>> {
        self.db.lock().map_err(|_| poisoned())
    }

    pub fn roots(&self) -> AppResult<RwLockReadGuard<'_, WorkspaceRoots>> {
        self.roots.read().map_err(|_| poisoned())
    }

    pub fn roots_mut(&self) -> AppResult<RwLockWriteGuard<'_, WorkspaceRoots>> {
        self.roots.write().map_err(|_| poisoned())
    }
}

pub fn poisoned() -> AppError {
    AppError::internal("internal lock poisoned")
}

pub fn lock<T>(m: &Mutex<T>) -> AppResult<MutexGuard<'_, T>> {
    m.lock().map_err(|_| poisoned())
}

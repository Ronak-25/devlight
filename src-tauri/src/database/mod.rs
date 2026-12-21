//! Database tools (Phase 8, Cargo feature `db`): PostgreSQL and MySQL through native async
//! drivers, SQLite files through rusqlite, MongoDB through the user's `mongosh`.
//!
//! - Connections are opened only on a user action (Connect, Test, Run) and kept until
//!   Disconnect, deletion or app exit. Nothing connects at startup.
//! - Passwords live in the OS keychain ([`secrets`]); they are never stored in SQLite, never
//!   returned to the WebView and never logged.
//! - Every query result is bounded: rows per result, characters per cell and total bytes
//!   ([`Limits`]). Rows past the limit are counted, not kept.

pub mod mongo;
mod mysql;
mod pg;
pub mod secrets;
mod sqlite;
#[cfg(test)]
mod tests;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;

use crate::error::{AppError, AppResult};

pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// After a cancel request, how long the query gets to stop before the connection is dropped.
const CANCEL_GRACE: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DbKind {
    Postgres,
    Mysql,
    Sqlite,
    Mongo,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum TlsMode {
    #[default]
    Disable,
    /// PostgreSQL only: TLS if the server offers it.
    Prefer,
    Require,
}

/// A saved connection, without its password.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionConfig {
    pub name: String,
    pub kind: DbKind,
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub user: String,
    #[serde(default)]
    pub database: String,
    /// SQLite: absolute path of the database file.
    #[serde(default)]
    pub path: String,
    /// MongoDB: extra URI options, e.g. `authSource=admin&replicaSet=rs0`.
    #[serde(default)]
    pub options: String,
    #[serde(default)]
    pub tls: TlsMode,
    #[serde(default)]
    pub read_only: bool,
    /// Whether a password is stored in the keychain (so listing never reads the keychain).
    #[serde(default)]
    pub has_password: bool,
}

fn bad(msg: impl Into<String>) -> AppError {
    AppError::Unsupported(msg.into())
}

fn check_text(label: &str, v: &str, max: usize) -> AppResult<()> {
    if v.chars().count() > max {
        return Err(bad(format!("{label} is too long (max {max} characters)")));
    }
    if v.chars().any(char::is_control) {
        return Err(bad(format!("{label} contains a control character")));
    }
    Ok(())
}

impl ConnectionConfig {
    pub fn default_port(&self) -> u16 {
        match self.kind {
            DbKind::Postgres => 5432,
            DbKind::Mysql => 3306,
            DbKind::Mongo => 27017,
            DbKind::Sqlite => 0,
        }
    }

    pub fn port(&self) -> u16 {
        self.port.unwrap_or_else(|| self.default_port())
    }

    /// Rejects anything a driver or URI could misread. Called before every save and connect.
    pub fn validate(&self) -> AppResult<()> {
        if self.name.trim().is_empty() {
            return Err(bad("Name is required"));
        }
        check_text("Name", &self.name, 100)?;
        check_text("User", &self.user, 128)?;
        check_text("Database", &self.database, 128)?;
        match self.kind {
            DbKind::Sqlite => {
                if self.path.is_empty() || !Path::new(&self.path).is_absolute() {
                    return Err(bad("Choose the SQLite database file"));
                }
                check_text("Path", &self.path, 4096)?;
                if self.tls != TlsMode::Disable {
                    return Err(bad("TLS does not apply to SQLite files"));
                }
            }
            DbKind::Postgres | DbKind::Mysql | DbKind::Mongo => {
                if self.host.is_empty() {
                    return Err(bad("Host is required"));
                }
                check_text("Host", &self.host, 255)?;
                // A host is a name or an address; anything else could change a Mongo URI.
                if !self.host.chars().all(|c| {
                    c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ':' | '[' | ']')
                }) {
                    return Err(bad(
                        "Host may contain only letters, digits, '.', '-', '_', ':' and brackets",
                    ));
                }
                if self.port == Some(0) {
                    return Err(bad("Port must be between 1 and 65535"));
                }
            }
        }
        if self.kind == DbKind::Mysql && self.tls == TlsMode::Prefer {
            return Err(bad("For MySQL choose TLS Disable or Require"));
        }
        if self.kind == DbKind::Mongo {
            if self.read_only {
                return Err(bad("Read-only mode is not available for MongoDB"));
            }
            if self
                .database
                .contains(['/', '\\', '.', ' ', '"', '$', '?', '#'])
            {
                return Err(bad(
                    "MongoDB database names cannot contain / \\ . space \" $ ? #",
                ));
            }
            check_text("Options", &self.options, 1000)?;
            if !self.options.is_empty()
                && !self.options.split('&').all(|kv| {
                    kv.split_once('=').is_some_and(|(k, v)| {
                        !k.is_empty()
                            && k.chars().all(|c| c.is_ascii_alphanumeric())
                            && v.chars().all(|c| {
                                c.is_ascii_alphanumeric()
                                    || matches!(c, '.' | '-' | '_' | ':' | ',')
                            })
                    })
                })
            {
                return Err(bad("Options must look like key=value&key2=value2"));
            }
        } else if !self.options.is_empty() {
            return Err(bad("Options apply only to MongoDB"));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedConnection {
    pub id: i64,
    #[serde(flatten)]
    pub config: ConnectionConfig,
}

// ---- Results ----------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct Limits {
    pub max_rows: usize,
    pub max_cell_chars: usize,
    pub max_bytes: usize,
    pub max_results: usize,
}

impl Limits {
    pub const MAX_ROWS_CAP: usize = 10_000;

    pub fn with_rows(rows: usize) -> Self {
        Self {
            max_rows: rows.clamp(1, Self::MAX_ROWS_CAP),
            max_cell_chars: 10_000,
            max_bytes: 64 * 1024 * 1024,
            max_results: 50,
        }
    }
}

/// One statement's outcome: a table of rows, or a command with an affected-row count.
#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ResultSet {
    pub columns: Vec<String>,
    /// `None` is SQL NULL. Values are the server's text form.
    pub rows: Vec<Vec<Option<String>>>,
    /// Rows the server returned, including those not kept.
    pub total_rows: u64,
    pub truncated: bool,
    pub affected: Option<u64>,
    /// Text output (MongoDB non-tabular results).
    pub message: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryOutput {
    pub results: Vec<ResultSet>,
    /// The error that stopped the script; results before it are kept.
    pub error: Option<String>,
    pub cancelled: bool,
    pub timed_out: bool,
    /// The connection was closed after this query (it broke, or did not stop after a cancel).
    pub disconnected: bool,
    pub elapsed_ms: u64,
}

/// Accumulates driver output within [`Limits`].
pub struct Collector {
    limits: Limits,
    sets: Vec<ResultSet>,
    open: bool,
    bytes: usize,
    dropped_sets: usize,
}

impl Collector {
    pub fn new(limits: Limits) -> Self {
        Self {
            limits,
            sets: Vec::new(),
            open: false,
            bytes: 0,
            dropped_sets: 0,
        }
    }

    fn room_for_set(&mut self) -> bool {
        if self.sets.len() >= self.limits.max_results {
            self.dropped_sets += 1;
            return false;
        }
        true
    }

    /// Starts a result with rows.
    pub fn begin(&mut self, columns: Vec<String>) {
        self.open = false;
        if !self.room_for_set() {
            return;
        }
        self.bytes += columns.iter().map(String::len).sum::<usize>();
        self.sets.push(ResultSet {
            columns,
            ..ResultSet::default()
        });
        self.open = true;
    }

    pub fn row(&mut self, cells: impl IntoIterator<Item = Option<String>>) {
        if !self.open {
            return;
        }
        let max_cell = self.limits.max_cell_chars;
        let over_bytes = self.bytes > self.limits.max_bytes;
        let Some(set) = self.sets.last_mut() else {
            return;
        };
        set.total_rows += 1;
        if set.rows.len() >= self.limits.max_rows || over_bytes {
            set.truncated = true;
            return;
        }
        let row: Vec<Option<String>> = cells
            .into_iter()
            .map(|c| c.map(|s| clip(s, max_cell)))
            .collect();
        self.bytes += row
            .iter()
            .map(|c| c.as_ref().map_or(1, |s| s.len() + 8))
            .sum::<usize>();
        set.rows.push(row);
    }

    /// The source has more rows than were read (a MongoDB cursor stopped at the limit).
    pub fn mark_more(&mut self) {
        if let Some(set) = self.sets.last_mut().filter(|_| self.open) {
            set.truncated = true;
        }
    }

    /// Ends the current result with rows.
    pub fn end(&mut self) {
        self.open = false;
    }

    /// A statement without rows (INSERT, CREATE, SET …).
    pub fn command(&mut self, affected: Option<u64>) {
        self.open = false;
        if self.room_for_set() {
            self.sets.push(ResultSet {
                affected,
                ..ResultSet::default()
            });
        }
    }

    pub fn message(&mut self, text: String) {
        self.open = false;
        if self.room_for_set() {
            let text = clip(text, self.limits.max_bytes.min(1024 * 1024));
            self.sets.push(ResultSet {
                message: Some(text),
                ..ResultSet::default()
            });
        }
    }

    /// Appends a finished result (from a collector filled on another thread).
    pub fn push_set(&mut self, set: ResultSet) {
        self.open = false;
        if self.room_for_set() {
            self.sets.push(set);
        }
    }

    pub fn limits(&self) -> Limits {
        self.limits
    }

    pub fn finish(mut self) -> Vec<ResultSet> {
        if self.dropped_sets > 0 {
            self.sets.push(ResultSet {
                message: Some(format!(
                    "{} more results were not kept (limit {})",
                    self.dropped_sets, self.limits.max_results
                )),
                ..ResultSet::default()
            });
        }
        self.sets
    }
}

/// Cuts `s` to `max` characters, marking the cut.
pub fn clip(mut s: String, max: usize) -> String {
    if s.len() > max {
        if let Some((i, _)) = s.char_indices().nth(max) {
            s.truncate(i);
            s.push('…');
        }
    }
    s
}

// ---- Sessions ---------------------------------------------------------------------------

enum Driver {
    Pg(pg::PgConn),
    My(mysql::MyConn),
    Lite(sqlite::LiteConn),
    Mongo(mongo::MongoConn),
}

/// Stops the running query from outside (without the connection lock).
#[derive(Clone)]
enum Canceller {
    Pg(Box<pg::PgCancel>),
    My(mysql::MyCancel),
    Lite(sqlite::LiteCancel),
    Mongo(Arc<AtomicBool>),
}

impl Canceller {
    async fn cancel(&self) {
        match self {
            Self::Pg(c) => c.cancel().await,
            Self::My(c) => c.cancel().await,
            Self::Lite(c) => c.cancel(),
            Self::Mongo(flag) => flag.store(true, Ordering::SeqCst),
        }
    }
}

struct Session {
    driver: Mutex<Driver>,
    canceller: Canceller,
    cancel_requested: AtomicBool,
    server_version: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectInfo {
    pub server_version: String,
    pub elapsed_ms: u64,
}

async fn open(cfg: &ConnectionConfig, password: Option<&str>) -> AppResult<Session> {
    cfg.validate()?;
    let (driver, canceller) = match cfg.kind {
        DbKind::Postgres => {
            let (c, cancel) = pg::PgConn::connect(cfg, password).await?;
            (Driver::Pg(c), Canceller::Pg(Box::new(cancel)))
        }
        DbKind::Mysql => {
            let (c, cancel) = mysql::MyConn::connect(cfg, password).await?;
            (Driver::My(c), Canceller::My(cancel))
        }
        DbKind::Sqlite => {
            let (c, cancel) = sqlite::LiteConn::open(cfg).await?;
            (Driver::Lite(c), Canceller::Lite(cancel))
        }
        DbKind::Mongo => {
            let flag = Arc::new(AtomicBool::new(false));
            let c = mongo::MongoConn::new(cfg, password, flag.clone()).await?;
            (Driver::Mongo(c), Canceller::Mongo(flag))
        }
    };
    let mut driver = driver;
    let server_version = match &mut driver {
        Driver::Pg(c) => c.version().await?,
        Driver::My(c) => c.version().await?,
        Driver::Lite(c) => c.version().await?,
        Driver::Mongo(c) => c.version().await?,
    };
    Ok(Session {
        driver: Mutex::new(driver),
        canceller,
        cancel_requested: AtomicBool::new(false),
        server_version,
    })
}

impl Driver {
    async fn run(&mut self, script: &str, out: &mut Collector) -> Result<(), String> {
        match self {
            Self::Pg(c) => c.run(script, out).await,
            Self::My(c) => c.run(script, out).await,
            Self::Lite(c) => c.run(script, out).await,
            Self::Mongo(c) => c.run(script, out).await,
        }
    }

    /// The connection can no longer be used (server closed it, or a query was abandoned).
    fn is_broken(&self) -> bool {
        match self {
            Self::Pg(c) => c.is_closed(),
            Self::My(_) | Self::Lite(_) | Self::Mongo(_) => false,
        }
    }

    async fn close(self) {
        match self {
            Self::My(c) => c.close().await,
            Self::Pg(_) | Self::Lite(_) | Self::Mongo(_) => {}
        }
    }
}

/// Open connections, keyed by saved connection id.
#[derive(Default)]
pub struct DbManager {
    sessions: Mutex<HashMap<i64, Arc<Session>>>,
    /// SQLite files the user picked in the native dialog during this run.
    picked_files: StdMutex<HashSet<PathBuf>>,
}

impl DbManager {
    pub fn allow_picked_file(&self, path: PathBuf) {
        if let Ok(mut set) = self.picked_files.lock() {
            set.insert(path);
        }
    }

    pub fn was_picked(&self, path: &Path) -> bool {
        self.picked_files.lock().is_ok_and(|s| s.contains(path))
    }

    /// Connects once and closes again: the "Test" button.
    pub async fn test(cfg: &ConnectionConfig, password: Option<&str>) -> AppResult<ConnectInfo> {
        let started = Instant::now();
        let session = tokio::time::timeout(CONNECT_TIMEOUT * 2, open(cfg, password))
            .await
            .map_err(|_| AppError::Db("connecting timed out".into()))??;
        let info = ConnectInfo {
            server_version: session.server_version.clone(),
            elapsed_ms: elapsed_ms(started),
        };
        session.driver.into_inner().close().await;
        Ok(info)
    }

    pub async fn connect(
        &self,
        id: i64,
        cfg: &ConnectionConfig,
        password: Option<&str>,
    ) -> AppResult<ConnectInfo> {
        let started = Instant::now();
        if let Some(s) = self.sessions.lock().await.get(&id) {
            return Ok(ConnectInfo {
                server_version: s.server_version.clone(),
                elapsed_ms: 0,
            });
        }
        let session = tokio::time::timeout(CONNECT_TIMEOUT * 2, open(cfg, password))
            .await
            .map_err(|_| AppError::Db("connecting timed out".into()))??;
        let info = ConnectInfo {
            server_version: session.server_version.clone(),
            elapsed_ms: elapsed_ms(started),
        };
        let mut sessions = self.sessions.lock().await;
        // A concurrent connect may have won; keep the first one.
        if let Some(existing) = sessions.get(&id) {
            let version = existing.server_version.clone();
            drop(sessions);
            session.driver.into_inner().close().await;
            return Ok(ConnectInfo {
                server_version: version,
                elapsed_ms: info.elapsed_ms,
            });
        }
        sessions.insert(id, Arc::new(session));
        Ok(info)
    }

    pub async fn is_connected(&self, id: i64) -> bool {
        self.sessions.lock().await.contains_key(&id)
    }

    pub async fn connected_ids(&self) -> Vec<i64> {
        self.sessions.lock().await.keys().copied().collect()
    }

    /// Closes the connection; a running query is cancelled first.
    pub async fn disconnect(&self, id: i64) {
        let session = self.sessions.lock().await.remove(&id);
        if let Some(session) = session {
            Self::shut(session).await;
        }
    }

    async fn shut(session: Arc<Session>) {
        session.canceller.cancel().await;
        // If a query still holds the driver, it ends when that query does.
        if let Ok(session) = Arc::try_unwrap(session) {
            session.driver.into_inner().close().await;
        }
    }

    pub async fn close_all(&self) {
        let all: Vec<_> = self.sessions.lock().await.drain().map(|(_, s)| s).collect();
        for s in all {
            Self::shut(s).await;
        }
    }

    pub async fn cancel(&self, id: i64) -> bool {
        let session = self.sessions.lock().await.get(&id).cloned();
        match session {
            Some(s) => {
                s.cancel_requested.store(true, Ordering::SeqCst);
                s.canceller.cancel().await;
                true
            }
            None => false,
        }
    }

    /// Runs a script on an open connection. One query at a time per connection.
    pub async fn run(
        &self,
        id: i64,
        script: &str,
        limits: Limits,
        timeout: Duration,
    ) -> AppResult<QueryOutput> {
        let session = self
            .sessions
            .lock()
            .await
            .get(&id)
            .cloned()
            .ok_or_else(|| bad("Not connected"))?;
        let mut driver = session
            .driver
            .try_lock()
            .map_err(|_| bad("A query is already running on this connection"))?;
        session.cancel_requested.store(false, Ordering::SeqCst);
        if let Canceller::Mongo(flag) = &session.canceller {
            flag.store(false, Ordering::SeqCst);
        }
        let started = Instant::now();
        let mut out = Collector::new(limits);
        let mut timed_out = false;
        let mut abandoned = false;
        let result = {
            let fut = driver.run(script, &mut out);
            tokio::pin!(fut);
            match tokio::time::timeout(timeout, &mut fut).await {
                Ok(r) => r,
                Err(_) => {
                    timed_out = true;
                    session.canceller.cancel().await;
                    match tokio::time::timeout(CANCEL_GRACE, &mut fut).await {
                        Ok(r) => r,
                        Err(_) => {
                            abandoned = true;
                            Err("the query did not stop after cancelling; the connection was closed".into())
                        }
                    }
                }
            }
        };
        let broken = abandoned || driver.is_broken();
        drop(driver);
        let cancelled = session.cancel_requested.swap(false, Ordering::SeqCst);
        if broken {
            self.sessions.lock().await.remove(&id);
        }
        let mut error = result.err();
        if timed_out && error.is_some() {
            error = Some(format!(
                "Stopped after {} s (time limit). {}",
                timeout.as_secs(),
                error.unwrap_or_default()
            ));
        }
        if broken && error.is_none() {
            error = Some("The connection was closed".into());
        }
        Ok(QueryOutput {
            results: out.finish(),
            error,
            cancelled,
            timed_out,
            disconnected: broken,
            elapsed_ms: elapsed_ms(started),
        })
    }
}

fn elapsed_ms(t: Instant) -> u64 {
    u64::try_from(t.elapsed().as_millis()).unwrap_or(u64::MAX)
}

//! SQLite database files through rusqlite (the same bundled SQLite as the app database).
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rusqlite::fallible_iterator::FallibleIterator;
use rusqlite::types::ValueRef;
use rusqlite::{Batch, Connection, InterruptHandle, OpenFlags};

use super::{Collector, ConnectionConfig};
use crate::error::{AppError, AppResult};

pub struct LiteConn {
    conn: Arc<Mutex<Connection>>,
}

#[derive(Clone)]
pub struct LiteCancel(Arc<InterruptHandle>);

impl LiteCancel {
    pub fn cancel(&self) {
        self.0.interrupt();
    }
}

/// Like the sqlite3 shell: integers and reals as numbers, text as is, blobs as hex.
fn text(v: ValueRef<'_>) -> Option<String> {
    Some(match v {
        ValueRef::Null => return None,
        ValueRef::Integer(i) => i.to_string(),
        ValueRef::Real(f) => format!("{f:?}"),
        ValueRef::Text(t) => String::from_utf8_lossy(t).into_owned(),
        ValueRef::Blob(b) => {
            let hex: String = b.iter().take(64).map(|x| format!("{x:02X}")).collect();
            format!(
                "x'{hex}'{}",
                if b.len() > 64 {
                    format!("… ({} bytes)", b.len())
                } else {
                    String::new()
                }
            )
        }
    })
}

fn lock(c: &Mutex<Connection>) -> Result<std::sync::MutexGuard<'_, Connection>, String> {
    c.lock().map_err(|_| "connection lock poisoned".to_string())
}

impl LiteConn {
    /// Opens an existing file; never creates one.
    pub async fn open(cfg: &ConnectionConfig) -> AppResult<(Self, LiteCancel)> {
        let path = PathBuf::from(&cfg.path);
        let read_only = cfg.read_only;
        let conn = tokio::task::spawn_blocking(move || -> AppResult<Connection> {
            if !path.is_file() {
                return Err(AppError::NotFound(path.display().to_string()));
            }
            let mode = if read_only {
                OpenFlags::SQLITE_OPEN_READ_ONLY
            } else {
                OpenFlags::SQLITE_OPEN_READ_WRITE
            };
            let conn = Connection::open_with_flags(&path, mode | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
            conn.busy_timeout(Duration::from_secs(5))?;
            // Fails here, not on the first query, if the file is not a database.
            conn.query_row("SELECT count(*) FROM sqlite_schema", [], |_| Ok(()))?;
            Ok(conn)
        })
        .await
        .map_err(AppError::internal)??;
        let cancel = LiteCancel(Arc::new(conn.get_interrupt_handle()));
        Ok((
            Self {
                conn: Arc::new(Mutex::new(conn)),
            },
            cancel,
        ))
    }

    pub async fn version(&mut self) -> AppResult<String> {
        Ok(format!("SQLite {}", rusqlite::version()))
    }

    pub async fn run(&mut self, script: &str, out: &mut Collector) -> Result<(), String> {
        let conn = self.conn.clone();
        let script = script.to_owned();
        let limits = out.limits();
        // The blocking task owns its own collector; results are merged afterwards.
        let (part, result) = tokio::task::spawn_blocking(move || {
            let mut part = Collector::new(limits);
            let r = run_blocking(&conn, &script, &mut part);
            (part, r)
        })
        .await
        .map_err(|e| e.to_string())?;
        for set in part.finish() {
            out.push_set(set);
        }
        result
    }
}

fn run_blocking(conn: &Mutex<Connection>, script: &str, out: &mut Collector) -> Result<(), String> {
    let conn = lock(conn)?;
    let mut batch = Batch::new(&conn, script);
    while let Some(mut stmt) = batch.next().map_err(|e| e.to_string())? {
        let n = stmt.column_count();
        if n > 0 {
            out.begin(stmt.column_names().map(str::to_owned).collect());
            let mut rows = stmt.raw_query();
            while let Some(row) = rows.next().map_err(|e| e.to_string())? {
                out.row((0..n).map(|i| row.get_ref(i).ok().and_then(text)));
            }
            out.end();
        } else {
            let before = conn.total_changes();
            stmt.raw_execute().map_err(|e| e.to_string())?;
            out.command(Some(conn.total_changes().saturating_sub(before)));
        }
    }
    Ok(())
}

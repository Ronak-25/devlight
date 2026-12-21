//! App-level SQLite database (recent projects, later: session state, runtime cache).

use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use crate::error::{AppError, AppResult};

/// Ordered schema migrations. Index + 1 == `PRAGMA user_version` after applying.
const MIGRATIONS: &[&str] = &[
    "CREATE TABLE recent_projects (
        id          INTEGER PRIMARY KEY,
        path        TEXT    NOT NULL UNIQUE,
        name        TEXT    NOT NULL,
        last_opened INTEGER NOT NULL
     );
     CREATE INDEX recent_projects_last_opened ON recent_projects(last_opened DESC);
     CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
    "CREATE TABLE runtime_cache (
        path     TEXT    PRIMARY KEY,
        mtime_ms INTEGER NOT NULL,
        version  TEXT    NOT NULL
     );",
    // Saved database connections (Phase 8). `config` is JSON without the password, which
    // lives in the OS keychain.
    "CREATE TABLE db_connections (
        id      INTEGER PRIMARY KEY,
        config  TEXT    NOT NULL,
        created INTEGER NOT NULL
     );",
];

const RECENT_LIMIT: u32 = 20;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentProject {
    pub id: i64,
    pub path: String,
    pub name: String,
    pub last_opened: i64,
}

pub struct Database {
    conn: Connection,
}

impl Database {
    pub fn open(path: &Path) -> AppResult<Self> {
        let conn = Connection::open(path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        Self::init(conn)
    }

    pub fn open_in_memory() -> AppResult<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(mut conn: Connection) -> AppResult<Self> {
        conn.pragma_update(None, "foreign_keys", "ON")?;
        let current: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
        let target = MIGRATIONS.len() as i64;
        if current < target {
            let tx = conn.transaction()?;
            for sql in MIGRATIONS
                .iter()
                .skip(usize::try_from(current).unwrap_or(0))
            {
                tx.execute_batch(sql)?;
            }
            tx.pragma_update(None, "user_version", target)?;
            tx.commit()?;
        }
        Ok(Self { conn })
    }

    /// Inserts or refreshes a recent project and trims the list. Returns the project id.
    pub fn touch_recent(&self, path: &str, name: &str, now_ms: i64) -> AppResult<i64> {
        let id = self.conn.query_row(
            "INSERT INTO recent_projects (path, name, last_opened) VALUES (?1, ?2, ?3)
             ON CONFLICT(path) DO UPDATE SET name = excluded.name, last_opened = excluded.last_opened
             RETURNING id",
            params![path, name, now_ms],
            |r| r.get(0),
        )?;
        self.conn.execute(
            "DELETE FROM recent_projects WHERE id NOT IN
               (SELECT id FROM recent_projects ORDER BY last_opened DESC LIMIT ?1)",
            params![RECENT_LIMIT],
        )?;
        Ok(id)
    }

    pub fn list_recent(&self) -> AppResult<Vec<RecentProject>> {
        let mut stmt = self.conn.prepare_cached(
            "SELECT id, path, name, last_opened FROM recent_projects ORDER BY last_opened DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![RECENT_LIMIT], row_to_recent)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn get_recent(&self, id: i64) -> AppResult<Option<RecentProject>> {
        Ok(self
            .conn
            .query_row(
                "SELECT id, path, name, last_opened FROM recent_projects WHERE id = ?1",
                params![id],
                row_to_recent,
            )
            .optional()?)
    }

    pub fn remove_recent(&self, id: i64) -> AppResult<()> {
        self.conn
            .execute("DELETE FROM recent_projects WHERE id = ?1", params![id])?;
        Ok(())
    }
}

impl Database {
    pub fn kv_get(&self, key: &str) -> AppResult<Option<String>> {
        Ok(self
            .conn
            .query_row("SELECT value FROM kv WHERE key = ?1", params![key], |r| {
                r.get(0)
            })
            .optional()?)
    }

    pub fn kv_set(&self, key: &str, value: &str) -> AppResult<()> {
        self.conn.execute(
            "INSERT INTO kv (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }
}

impl Database {
    /// Cached `--version` output for a binary, valid while its mtime is unchanged.
    pub fn runtime_cached(&self, path: &str, mtime_ms: i64) -> AppResult<Option<String>> {
        Ok(self
            .conn
            .query_row(
                "SELECT version FROM runtime_cache WHERE path = ?1 AND mtime_ms = ?2",
                params![path, mtime_ms],
                |r| r.get(0),
            )
            .optional()?)
    }

    pub fn runtime_store(&self, path: &str, mtime_ms: i64, version: &str) -> AppResult<()> {
        self.conn.execute(
            "INSERT INTO runtime_cache (path, mtime_ms, version) VALUES (?1, ?2, ?3)
             ON CONFLICT(path) DO UPDATE SET mtime_ms = excluded.mtime_ms, version = excluded.version",
            params![path, mtime_ms, version],
        )?;
        Ok(())
    }

    pub fn db_connections(&self) -> AppResult<Vec<(i64, String)>> {
        let mut stmt = self
            .conn
            .prepare("SELECT id, config FROM db_connections ORDER BY created, id")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn db_connection(&self, id: i64) -> AppResult<Option<String>> {
        Ok(self
            .conn
            .query_row(
                "SELECT config FROM db_connections WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?)
    }

    pub fn db_connection_insert(&self, config: &str, now_ms: i64) -> AppResult<i64> {
        Ok(self.conn.query_row(
            "INSERT INTO db_connections (config, created) VALUES (?1, ?2) RETURNING id",
            params![config, now_ms],
            |r| r.get(0),
        )?)
    }

    pub fn db_connection_update(&self, id: i64, config: &str) -> AppResult<()> {
        let n = self.conn.execute(
            "UPDATE db_connections SET config = ?2 WHERE id = ?1",
            params![id, config],
        )?;
        if n == 0 {
            return Err(AppError::NotFound(format!("connection {id}")));
        }
        Ok(())
    }

    pub fn db_connection_delete(&self, id: i64) -> AppResult<()> {
        self.conn
            .execute("DELETE FROM db_connections WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn runtime_clear(&self) -> AppResult<()> {
        self.conn.execute("DELETE FROM runtime_cache", [])?;
        Ok(())
    }
}

fn row_to_recent(r: &rusqlite::Row<'_>) -> rusqlite::Result<RecentProject> {
    Ok(RecentProject {
        id: r.get(0)?,
        path: r.get(1)?,
        name: r.get(2)?,
        last_opened: r.get(3)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrations_are_idempotent() {
        let tmp = tempfile::TempDir::new().unwrap();
        let path = tmp.path().join("t.db");
        Database::open(&path).unwrap();
        let db = Database::open(&path).unwrap();
        let v: i64 = db
            .conn
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .unwrap();
        assert_eq!(v, MIGRATIONS.len() as i64);
    }

    #[test]
    fn touch_recent_upserts_and_orders() {
        let db = Database::open_in_memory().unwrap();
        let a = db.touch_recent("/a", "a", 1).unwrap();
        let b = db.touch_recent("/b", "b", 2).unwrap();
        assert_eq!(
            db.list_recent()
                .unwrap()
                .iter()
                .map(|p| p.id)
                .collect::<Vec<_>>(),
            vec![b, a]
        );

        let a2 = db.touch_recent("/a", "a-renamed", 3).unwrap();
        assert_eq!(a, a2, "same path keeps its id");
        let list = db.list_recent().unwrap();
        assert_eq!(list[0].name, "a-renamed");
        assert_eq!(list.len(), 2);
    }

    #[test]
    fn recent_list_is_capped() {
        let db = Database::open_in_memory().unwrap();
        for i in 0..(RECENT_LIMIT as i64 + 5) {
            db.touch_recent(&format!("/p{i}"), "p", i).unwrap();
        }
        let count: i64 = db
            .conn
            .query_row("SELECT COUNT(*) FROM recent_projects", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, RECENT_LIMIT as i64);
        assert_eq!(
            db.list_recent().unwrap()[0].path,
            format!("/p{}", RECENT_LIMIT + 4)
        );
    }

    #[test]
    fn runtime_cache_keyed_by_mtime() {
        let db = Database::open_in_memory().unwrap();
        db.runtime_store("/usr/bin/git", 10, "git version 2")
            .unwrap();
        assert_eq!(
            db.runtime_cached("/usr/bin/git", 10).unwrap().as_deref(),
            Some("git version 2")
        );
        assert_eq!(db.runtime_cached("/usr/bin/git", 11).unwrap(), None);
        db.runtime_clear().unwrap();
        assert_eq!(db.runtime_cached("/usr/bin/git", 10).unwrap(), None);
    }

    #[test]
    fn kv_roundtrip() {
        let db = Database::open_in_memory().unwrap();
        assert_eq!(db.kv_get("settings.editor").unwrap(), None);
        db.kv_set("settings.editor", "{}").unwrap();
        db.kv_set("settings.editor", "{\"a\":1}").unwrap();
        assert_eq!(
            db.kv_get("settings.editor").unwrap().as_deref(),
            Some("{\"a\":1}")
        );
    }

    #[test]
    fn get_and_remove() {
        let db = Database::open_in_memory().unwrap();
        let id = db.touch_recent("/x", "x", 1).unwrap();
        assert_eq!(db.get_recent(id).unwrap().unwrap().path, "/x");
        db.remove_recent(id).unwrap();
        assert!(db.get_recent(id).unwrap().is_none());
    }
}

//! PostgreSQL through tokio-postgres (simple query protocol: multi-statement scripts, values in
//! the server's text form, exactly as psql prints them).
use futures_util::{pin_mut, TryStreamExt};
use postgres_native_tls::MakeTlsConnector;
use tokio_postgres::config::SslMode;
use tokio_postgres::{CancelToken, Client, SimpleQueryMessage};

use super::{Collector, ConnectionConfig, TlsMode, CONNECT_TIMEOUT};
use crate::error::{AppError, AppResult};

pub struct PgConn {
    client: Client,
}

#[derive(Clone)]
pub struct PgCancel {
    token: CancelToken,
    tls: MakeTlsConnector,
}

impl PgCancel {
    pub async fn cancel(&self) {
        // Best effort: the server may already have finished the query.
        let _ =
            tokio::time::timeout(CONNECT_TIMEOUT, self.token.cancel_query(self.tls.clone())).await;
    }
}

fn tls() -> AppResult<MakeTlsConnector> {
    let connector = native_tls::TlsConnector::builder()
        .build()
        .map_err(|e| AppError::Db(format!("TLS setup failed: {e}")))?;
    Ok(MakeTlsConnector::new(connector))
}

/// The server's message with detail, hint and position, like psql.
pub fn error_text(e: &tokio_postgres::Error) -> String {
    if let Some(db) = e.as_db_error() {
        let mut s = format!("{}: {}", db.severity(), db.message());
        if let Some(d) = db.detail() {
            s.push_str(&format!("\nDETAIL: {d}"));
        }
        if let Some(h) = db.hint() {
            s.push_str(&format!("\nHINT: {h}"));
        }
        if let Some(tokio_postgres::error::ErrorPosition::Original(p)) = db.position() {
            s.push_str(&format!("\nPOSITION: {p}"));
        }
        return s;
    }
    let mut s = e.to_string();
    let mut src = std::error::Error::source(e);
    while let Some(inner) = src {
        let t = inner.to_string();
        if !s.contains(&t) {
            s.push_str(": ");
            s.push_str(&t);
        }
        src = inner.source();
    }
    s
}

impl PgConn {
    pub async fn connect(
        cfg: &ConnectionConfig,
        password: Option<&str>,
    ) -> AppResult<(Self, PgCancel)> {
        let mut c = tokio_postgres::Config::new();
        c.host(&cfg.host)
            .port(cfg.port())
            .user(&cfg.user)
            .application_name("DevLite")
            .connect_timeout(CONNECT_TIMEOUT)
            .ssl_mode(match cfg.tls {
                TlsMode::Disable => SslMode::Disable,
                TlsMode::Prefer => SslMode::Prefer,
                TlsMode::Require => SslMode::Require,
            });
        if !cfg.database.is_empty() {
            c.dbname(&cfg.database);
        }
        if let Some(p) = password {
            c.password(p);
        }
        if cfg.read_only {
            c.options("-c default_transaction_read_only=on");
        }
        let tls = tls()?;
        let (client, connection) = c
            .connect(tls.clone())
            .await
            .map_err(|e| AppError::Db(error_text(&e)))?;
        // The connection task ends when the client is dropped or the server closes it.
        tokio::spawn(async move {
            let _ = connection.await;
        });
        let cancel = PgCancel {
            token: client.cancel_token(),
            tls,
        };
        Ok((Self { client }, cancel))
    }

    pub async fn version(&mut self) -> AppResult<String> {
        let rows = self
            .client
            .simple_query("SELECT version()")
            .await
            .map_err(|e| AppError::Db(error_text(&e)))?;
        Ok(rows
            .iter()
            .find_map(|m| match m {
                SimpleQueryMessage::Row(r) => r.get(0).map(str::to_owned),
                _ => None,
            })
            .unwrap_or_default())
    }

    pub fn is_closed(&self) -> bool {
        self.client.is_closed()
    }

    pub async fn run(&mut self, script: &str, out: &mut Collector) -> Result<(), String> {
        let stream = self
            .client
            .simple_query_raw(script)
            .await
            .map_err(|e| error_text(&e))?;
        pin_mut!(stream);
        let mut open = false;
        while let Some(msg) = stream.try_next().await.map_err(|e| error_text(&e))? {
            match msg {
                SimpleQueryMessage::RowDescription(cols) => {
                    out.begin(cols.iter().map(|c| c.name().to_owned()).collect());
                    open = true;
                }
                SimpleQueryMessage::Row(row) => {
                    out.row((0..row.len()).map(|i| row.get(i).map(str::to_owned)));
                }
                SimpleQueryMessage::CommandComplete(n) => {
                    if open {
                        out.end();
                        open = false;
                    } else {
                        out.command(Some(n));
                    }
                }
                _ => {}
            }
        }
        Ok(())
    }
}

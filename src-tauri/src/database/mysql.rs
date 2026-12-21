//! MySQL / MariaDB through mysql_async (text protocol: multi-statement scripts, values in the
//! server's text form, as the mysql client prints them).
use mysql_async::prelude::Queryable;
use mysql_async::{Conn, Opts, OptsBuilder, SslOpts, Value};

use super::{Collector, ConnectionConfig, TlsMode, CONNECT_TIMEOUT};
use crate::error::{AppError, AppResult};

pub struct MyConn {
    conn: Conn,
}

#[derive(Clone)]
pub struct MyCancel {
    opts: Opts,
    id: u32,
}

impl MyCancel {
    /// `KILL QUERY` from a second connection, as the mysql client does on Ctrl+C.
    pub async fn cancel(&self) {
        let kill = async {
            if let Ok(mut c) = Conn::new(self.opts.clone()).await {
                let _ = c.query_drop(format!("KILL QUERY {}", self.id)).await;
                let _ = c.disconnect().await;
            }
        };
        let _ = tokio::time::timeout(CONNECT_TIMEOUT, kill).await;
    }
}

pub fn error_text(e: &mysql_async::Error) -> String {
    match e {
        mysql_async::Error::Server(s) => format!("ERROR {} ({}): {}", s.code, s.state, s.message),
        // MySQL answers an unknown user with a switch to sha256_password, which mysql_async
        // (like current mysql clients) does not support.
        other if other.to_string().contains("sha256_password") => format!(
            "Access denied: the server asked for sha256_password authentication (an unknown user, or an account using that plugin). {other}"
        ),
        other => other.to_string(),
    }
}

fn text(v: Value) -> Option<String> {
    Some(match v {
        Value::NULL => return None,
        Value::Bytes(b) => match String::from_utf8(b) {
            Ok(s) => s,
            Err(e) => {
                let b = e.into_bytes();
                let hex: String = b.iter().take(64).map(|x| format!("{x:02X}")).collect();
                format!("0x{hex}{}", if b.len() > 64 { "…" } else { "" })
            }
        },
        Value::Int(i) => i.to_string(),
        Value::UInt(u) => u.to_string(),
        Value::Float(f) => f.to_string(),
        Value::Double(d) => d.to_string(),
        Value::Date(y, mo, d, h, mi, s, us) => {
            if us > 0 {
                format!("{y:04}-{mo:02}-{d:02} {h:02}:{mi:02}:{s:02}.{us:06}")
            } else {
                format!("{y:04}-{mo:02}-{d:02} {h:02}:{mi:02}:{s:02}")
            }
        }
        Value::Time(neg, days, h, mi, s, us) => {
            let hours = u64::from(days) * 24 + u64::from(h);
            let sign = if neg { "-" } else { "" };
            if us > 0 {
                format!("{sign}{hours:02}:{mi:02}:{s:02}.{us:06}")
            } else {
                format!("{sign}{hours:02}:{mi:02}:{s:02}")
            }
        }
    })
}

impl MyConn {
    pub async fn connect(
        cfg: &ConnectionConfig,
        password: Option<&str>,
    ) -> AppResult<(Self, MyCancel)> {
        let mut b = OptsBuilder::default()
            .ip_or_hostname(cfg.host.clone())
            .tcp_port(cfg.port())
            .user(Some(cfg.user.clone()))
            .pass(password.map(str::to_owned))
            .prefer_socket(false);
        if !cfg.database.is_empty() {
            b = b.db_name(Some(cfg.database.clone()));
        }
        if cfg.tls == TlsMode::Require {
            b = b.ssl_opts(Some(SslOpts::default()));
        }
        let opts = Opts::from(b);
        let mut conn = tokio::time::timeout(CONNECT_TIMEOUT, Conn::new(opts.clone()))
            .await
            .map_err(|_| AppError::Db("connecting timed out".into()))?
            .map_err(|e| AppError::Db(error_text(&e)))?;
        if cfg.read_only {
            conn.query_drop("SET SESSION TRANSACTION READ ONLY")
                .await
                .map_err(|e| AppError::Db(error_text(&e)))?;
        }
        let cancel = MyCancel {
            opts,
            id: conn.id(),
        };
        Ok((Self { conn }, cancel))
    }

    pub async fn version(&mut self) -> AppResult<String> {
        let v: Option<String> = self
            .conn
            .query_first("SELECT VERSION()")
            .await
            .map_err(|e| AppError::Db(error_text(&e)))?;
        Ok(v.unwrap_or_default())
    }

    pub async fn close(self) {
        let _ = tokio::time::timeout(CONNECT_TIMEOUT, self.conn.disconnect()).await;
    }

    pub async fn run(&mut self, script: &str, out: &mut Collector) -> Result<(), String> {
        let mut result = self
            .conn
            .query_iter(script)
            .await
            .map_err(|e| error_text(&e))?;
        // One loop per result set; `next()` moves to the next set when one ends, and
        // `columns()` is `None` once every set has been read.
        while let Some(cols) = result.columns() {
            if cols.is_empty() {
                out.command(Some(result.affected_rows()));
                // Consumes the empty set and moves on.
                while result.next().await.map_err(|e| error_text(&e))?.is_some() {}
            } else {
                out.begin(cols.iter().map(|c| c.name_str().into_owned()).collect());
                while let Some(row) = result.next().await.map_err(|e| error_text(&e))? {
                    out.row(row.unwrap().into_iter().map(text));
                }
                out.end();
            }
        }
        // An error in a later statement is reported by one more read after the last result.
        result.next().await.map_err(|e| error_text(&e))?;
        Ok(())
    }
}

//! MongoDB through the user's `mongosh` (ARCHITECTURE §13: no native driver for now).
//!
//! The connection string, which may contain the password, is passed in the environment
//! (`DEVLITE_MONGO_URI`), never on the command line, where other users could see it.
//! The script is evaluated with `--json=relaxed`, so the final value comes back as Extended JSON.
use std::io::Read;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;

use super::{Collector, ConnectionConfig, TlsMode};
use crate::error::{AppError, AppResult};
use crate::shell_env;

const MAX_OUTPUT: u64 = 32 * 1024 * 1024;

/// Connects, and defines how the last value is turned into JSON: `--json` cannot print a
/// cursor, so cursors are read here, up to the row limit plus one (to know there are more).
/// A plain function: mongosh's async rewriter awaits its shell calls (top-level `await` is not
/// allowed in `--eval`).
const PRELUDE: &str = r#"db = connect(process.env.DEVLITE_MONGO_URI);
function __devliteResult(v, max) {
  if (v !== null && typeof v === 'object' && typeof v.hasNext === 'function' && typeof v.next === 'function') {
    const docs = [];
    while (docs.length <= max && v.hasNext()) docs.push(v.next());
    const more = docs.length > max;
    if (more) docs.pop();
    return { __devliteCursor: true, docs, more };
  }
  return v;
}"#;
const MAX_COLUMNS: usize = 200;

pub struct MongoConn {
    mongosh: PathBuf,
    path_env: String,
    uri: String,
    cancel: Arc<AtomicBool>,
}

/// Percent-encodes everything but RFC 3986 unreserved characters.
pub fn enc(s: &str) -> String {
    s.bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}

/// `mongodb://user:pass@host:port/db?options` from a validated config.
pub fn uri(cfg: &ConnectionConfig, password: Option<&str>) -> String {
    let mut u = String::from("mongodb://");
    if !cfg.user.is_empty() {
        u.push_str(&enc(&cfg.user));
        if let Some(p) = password {
            u.push(':');
            u.push_str(&enc(p));
        }
        u.push('@');
    }
    u.push_str(&cfg.host);
    u.push(':');
    u.push_str(&cfg.port().to_string());
    u.push('/');
    u.push_str(&enc(&cfg.database));
    let mut opts: Vec<String> = Vec::new();
    if !cfg.options.is_empty() {
        opts.push(cfg.options.clone());
    }
    if cfg.tls == TlsMode::Require {
        opts.push("tls=true".into());
    }
    opts.push("appName=DevLite".into());
    u.push('?');
    u.push_str(&opts.join("&"));
    u
}

pub fn find_mongosh() -> Option<PathBuf> {
    shell_env::which("mongosh", &shell_env::login_path().path)
}

struct Run {
    code: Option<i32>,
    stdout: String,
    stderr: String,
}

impl MongoConn {
    pub async fn new(
        cfg: &ConnectionConfig,
        password: Option<&str>,
        cancel: Arc<AtomicBool>,
    ) -> AppResult<Self> {
        let uri = uri(cfg, password);
        tokio::task::spawn_blocking(move || {
            let mongosh = find_mongosh().ok_or_else(|| {
                AppError::NotFound(
                    "mongosh was not found on the login-shell PATH; install the MongoDB Shell"
                        .into(),
                )
            })?;
            Ok(Self {
                mongosh,
                path_env: shell_env::login_path().path.clone(),
                uri,
                cancel,
            })
        })
        .await
        .map_err(AppError::internal)?
    }

    /// Runs `mongosh` once with the script; blocking (call from a blocking task).
    fn eval(&self, script: &str, timeout: Duration) -> Result<Run, String> {
        let program = format!("{PRELUDE}\n{script}");
        let mut cmd = Command::new(&self.mongosh);
        cmd.args([
            "--nodb",
            "--quiet",
            "--norc",
            "--json=relaxed",
            "--eval",
            &program,
        ])
        .env_clear()
        .env("PATH", &self.path_env)
        .env("DEVLITE_MONGO_URI", &self.uri)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
        for key in ["HOME", "TMPDIR", "LANG", "USER"] {
            if let Some(v) = std::env::var_os(key) {
                cmd.env(key, v);
            }
        }
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("could not start mongosh: {e}"))?;
        let mut out = child.stdout.take();
        let mut err = child.stderr.take();
        let out_t = std::thread::spawn(move || read_capped(out.as_mut()));
        let err_t = std::thread::spawn(move || read_capped(err.as_mut()));
        let started = std::time::Instant::now();
        let mut stopped: Option<&str> = None;
        let status = loop {
            match child.try_wait() {
                Ok(Some(s)) => break Some(s),
                Ok(None) => {}
                Err(e) => return Err(e.to_string()),
            }
            if self.cancel.load(Ordering::SeqCst) {
                stopped = Some("cancelled");
            } else if started.elapsed() > timeout {
                stopped = Some("timed out");
            }
            if stopped.is_some() {
                kill_group(child.id());
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
            std::thread::sleep(Duration::from_millis(20));
        };
        let stdout = out_t.join().unwrap_or_default();
        let stderr = err_t.join().unwrap_or_default();
        if let Some(why) = stopped {
            return Err(format!("mongosh {why}"));
        }
        Ok(Run {
            code: status.and_then(|s| s.code()),
            stdout,
            stderr,
        })
    }

    async fn eval_async(&self, script: String, timeout: Duration) -> Result<Run, String> {
        let me = Self {
            mongosh: self.mongosh.clone(),
            path_env: self.path_env.clone(),
            uri: self.uri.clone(),
            cancel: self.cancel.clone(),
        };
        tokio::task::spawn_blocking(move || me.eval(&script, timeout))
            .await
            .map_err(|e| e.to_string())?
    }

    pub async fn version(&mut self) -> AppResult<String> {
        let r = self
            .eval_async("db.version()".into(), super::CONNECT_TIMEOUT * 2)
            .await
            .map_err(AppError::Db)?;
        if r.code != Some(0) {
            return Err(AppError::Db(failure(&r)));
        }
        let v = r.stdout.trim().trim_matches('"').to_string();
        Ok(format!("MongoDB {v}"))
    }

    pub async fn run(&mut self, script: &str, out: &mut Collector) -> Result<(), String> {
        let script = wrap_last_value(script, out.limits().max_rows);
        // The outer query timeout applies; this one only bounds a stuck process.
        let r = self
            .eval_async(script, Duration::from_secs(24 * 3600))
            .await?;
        if r.code != Some(0) {
            return Err(failure(&r));
        }
        to_results(r.stdout.trim(), out);
        Ok(())
    }
}

fn failure(r: &Run) -> String {
    // With `--json`, mongosh prints the error object on stdout.
    for text in [r.stdout.trim(), r.stderr.trim()] {
        if let Ok(Value::Object(o)) = serde_json::from_str::<Value>(text) {
            if let Some(Value::String(m)) = o.get("message") {
                return match o.get("name") {
                    Some(Value::String(n)) => format!("{n}: {m}"),
                    _ => m.clone(),
                };
            }
        }
    }
    // Node warnings (e.g. "[baseline-browser-mapping] …") are not the error.
    let stderr: Vec<&str> = r
        .stderr
        .lines()
        .filter(|l| !l.starts_with('[') && !l.trim().is_empty())
        .collect();
    let text = if stderr.is_empty() {
        r.stdout.trim().to_string()
    } else {
        stderr.join("\n")
    };
    let text = if text.is_empty() {
        format!("mongosh exited with code {:?}", r.code)
    } else {
        text
    };
    super::clip(text, 4000)
}

fn cell(v: &Value) -> Option<String> {
    match v {
        Value::Null => None,
        Value::String(s) => Some(s.clone()),
        other => Some(other.to_string()),
    }
}

/// Arrays of documents become a table (columns: top-level keys in first-seen order);
/// a single document becomes one row; anything else is shown as text.
pub fn to_results(stdout: &str, out: &mut Collector) {
    if stdout.is_empty() {
        out.message("(no result)".into());
        return;
    }
    let Ok(value) = serde_json::from_str::<Value>(stdout) else {
        out.message(stdout.to_string());
        return;
    };
    let mut more = false;
    let value = match value {
        Value::Object(mut o) if o.get("__devliteCursor") == Some(&Value::Bool(true)) => {
            more = o.get("more") == Some(&Value::Bool(true));
            let docs = o.remove("docs").unwrap_or(Value::Array(Vec::new()));
            if docs.as_array().is_some_and(Vec::is_empty) {
                out.begin(Vec::new());
                out.end();
                return;
            }
            docs
        }
        other => other,
    };
    let docs: Vec<&serde_json::Map<String, Value>> = match &value {
        Value::Array(items) if !items.is_empty() && items.iter().all(Value::is_object) => {
            items.iter().filter_map(Value::as_object).collect()
        }
        Value::Object(o) => vec![o],
        Value::Array(items) if items.is_empty() => {
            out.begin(Vec::new());
            out.end();
            return;
        }
        other => {
            out.message(serde_json::to_string_pretty(other).unwrap_or_else(|_| other.to_string()));
            return;
        }
    };
    let mut columns: Vec<String> = Vec::new();
    for d in &docs {
        for k in d.keys() {
            if columns.len() < MAX_COLUMNS && !columns.contains(k) {
                columns.push(k.clone());
            }
        }
    }
    out.begin(columns.clone());
    for d in docs {
        out.row(columns.iter().map(|k| d.get(k).and_then(cell)));
    }
    if more {
        out.mark_more();
    }
    out.end();
}

/// Where each top-level statement of a mongosh script starts (byte offsets), found with a small
/// tokenizer that skips strings, template literals, comments and regex literals. A statement
/// ends at `;` or at a line break, unless the next line continues the expression (starts with
/// `.`, `)`, an operator …) or the line ends with one.
pub fn statement_starts(src: &str) -> Vec<usize> {
    let b = src.as_bytes();
    let mut starts = vec![0];
    let mut depth: i32 = 0;
    // Template literal nesting: depth at which each `${` was opened.
    let mut templates: Vec<i32> = Vec::new();
    let mut in_template = false;
    let mut last_sig: u8 = b';';
    let mut i = 0;
    // A line that ends with an operator, or a next line that starts with one, continues.
    let ends_open = |c: u8| b".?:,+-*/%&|=<>!^".contains(&c);
    let starts_joined = |c: u8| b".?:,+-*/%&|=<>^)]}".contains(&c);
    while i < b.len() {
        let c = b[i];
        if in_template {
            match c {
                b'\\' => i += 1,
                b'`' => {
                    in_template = false;
                    last_sig = b'`';
                }
                b'$' if b.get(i + 1) == Some(&b'{') => {
                    in_template = false;
                    templates.push(depth);
                    depth += 1;
                    i += 1;
                    last_sig = b'{';
                }
                _ => {}
            }
            i += 1;
            continue;
        }
        match c {
            b'"' | b'\'' => {
                i += 1;
                while i < b.len() && b[i] != c && b[i] != b'\n' {
                    if b[i] == b'\\' {
                        i += 1;
                    }
                    i += 1;
                }
                last_sig = c;
            }
            b'`' => {
                in_template = true;
            }
            b'/' if b.get(i + 1) == Some(&b'/') => {
                while i < b.len() && b[i] != b'\n' {
                    i += 1;
                }
                continue;
            }
            b'/' if b.get(i + 1) == Some(&b'*') => {
                i += 2;
                while i + 1 < b.len() && !(b[i] == b'*' && b[i + 1] == b'/') {
                    i += 1;
                }
                i += 1;
            }
            b'/' if b"(,=:[!&|?{};+-*%<>~^".contains(&last_sig) => {
                // Regex literal.
                i += 1;
                let mut class = false;
                while i < b.len() && b[i] != b'\n' {
                    match b[i] {
                        b'\\' => i += 1,
                        b'[' => class = true,
                        b']' => class = false,
                        b'/' if !class => break,
                        _ => {}
                    }
                    i += 1;
                }
                // A value, so a following `/` is division.
                last_sig = b'r';
            }
            b'(' | b'[' | b'{' => {
                depth += 1;
                last_sig = c;
            }
            b')' | b']' => {
                depth -= 1;
                last_sig = c;
            }
            b'}' => {
                if templates.last() == Some(&(depth - 1)) {
                    templates.pop();
                    depth -= 1;
                    in_template = true;
                    i += 1;
                    continue;
                }
                depth -= 1;
                last_sig = c;
                // A block `}` at top level ends a statement (`if (…) { … }`).
                if depth == 0 {
                    starts.push(i + 1);
                }
            }
            b';' if depth == 0 => {
                starts.push(i + 1);
                last_sig = b';';
            }
            b'\n' if depth == 0 => {
                let next = src[i + 1..].trim_start();
                let next_c = next.as_bytes().first().copied();
                let joined = next.starts_with("//") || next.starts_with("/*");
                if !joined && !ends_open(last_sig) && !next_c.is_some_and(starts_joined) {
                    starts.push(i + 1);
                    last_sig = b';';
                }
            }
            c if !c.is_ascii_whitespace() => last_sig = c,
            _ => {}
        }
        i += 1;
    }
    starts
}

const STATEMENT_KEYWORDS: &[&str] = &[
    "const",
    "let",
    "var",
    "if",
    "for",
    "while",
    "do",
    "switch",
    "try",
    "function",
    "class",
    "return",
    "throw",
    "break",
    "continue",
    "import",
    "export",
    "async function",
];

/// Wraps the script's last statement, when it is an expression, so its value goes through
/// `__devliteResult` (cursors become documents). Other scripts run unchanged.
pub fn wrap_last_value(script: &str, max_rows: usize) -> String {
    let mut last: Option<(usize, &str)> = None;
    let starts = statement_starts(script);
    for (n, &s) in starts.iter().enumerate() {
        let end = starts.get(n + 1).copied().unwrap_or(script.len());
        let body = strip_comments(&script[s..end]);
        if !body.trim().trim_end_matches(';').trim().is_empty() {
            last = Some((s, &script[s..end]));
        }
    }
    let Some((at, stmt)) = last else {
        return script.to_owned();
    };
    let code = strip_comments(stmt);
    let code = code.trim();
    let first_word = code
        .split(|c: char| !c.is_ascii_alphanumeric() && c != '_' && c != '$')
        .next()
        .unwrap_or("");
    if code.starts_with('{')
        || STATEMENT_KEYWORDS
            .iter()
            .any(|k| *k == first_word || code.starts_with(&format!("{k} ")))
    {
        return script.to_owned();
    }
    let body = stmt.trim_end();
    let body = body.strip_suffix(';').unwrap_or(body);
    format!(
        "{}\n__devliteResult((\n{}\n), {})",
        &script[..at],
        body,
        max_rows
    )
}

fn strip_comments(s: &str) -> String {
    let mut out = String::new();
    for line in s.lines() {
        let t = line.trim_start();
        if t.starts_with("//") {
            continue;
        }
        out.push_str(line);
        out.push('\n');
    }
    out
}

fn read_capped<R: Read>(r: Option<&mut R>) -> String {
    let mut buf = Vec::new();
    if let Some(r) = r {
        let _ = r.take(MAX_OUTPUT).read_to_end(&mut buf);
        // Drain the rest so the child never blocks on a full pipe.
        let _ = std::io::copy(r, &mut std::io::sink());
    }
    String::from_utf8_lossy(&buf).into_owned()
}

fn kill_group(pid: u32) {
    #[cfg(unix)]
    if let Ok(pgid) = libc::pid_t::try_from(pid) {
        if pgid > 1 {
            // SAFETY: plain syscall on the process group created for this mongosh run.
            unsafe { libc::killpg(pgid, libc::SIGKILL) };
        }
    }
}

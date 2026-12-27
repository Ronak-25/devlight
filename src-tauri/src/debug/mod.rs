//! The debugger's transport: starts a debug adapter (a program that speaks the Debug Adapter
//! Protocol on stdin/stdout) and passes messages on. The protocol itself is in the page
//! (`src/modules/debug`). The page names a kind; which program that is, is decided here.
//! One session per project, started by the user's click and gone when it ends.

use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::lsp::framing::{read_message, write_message};
use crate::proc;
use crate::shell_env::which;

/// Debugs Node programs through Node's own inspector: nothing to install.
const NODE_ADAPTER: &str = include_str!("node_adapter.js");
const BUILD_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const STDERR_TAIL: usize = 8 * 1024;

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Node,
    Python,
    /// Rust, C, C++ and Swift.
    Lldb,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ended {
    pub id: u64,
    pub code: Option<i32>,
    pub stderr: String,
}

struct Session {
    id: u64,
    pid: u32,
    stdin: Arc<Mutex<ChildStdin>>,
}

#[derive(Default, Clone)]
pub struct DebugManager {
    session: Arc<Mutex<Option<Session>>>,
    next: Arc<AtomicU64>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The adapter's command line.
pub fn adapter(kind: Kind, root: &Path, path_env: &str) -> AppResult<Command> {
    let mut cmd = match kind {
        Kind::Node => {
            let node = which("node", path_env).ok_or_else(|| AppError::NotFound("Node.js (`node` on the PATH)".into()))?;
            let mut c = Command::new(node);
            c.args(["-e", NODE_ADAPTER]);
            c
        }
        Kind::Python => {
            let python = crate::testing::python(&root.join("_"), root, path_env)?;
            let mut check = Command::new(&python);
            check.args(["-c", "import debugpy"]).current_dir(root).env("PATH", path_env);
            if proc::run(check, None, Duration::from_secs(20), |_| ())?.code != Some(0) {
                return Err(AppError::Unsupported(format!(
                    "Python's debugger is not installed. Run this once in a terminal: {} -m pip install debugpy",
                    crate::tasks::sh_quote(&python.to_string_lossy())
                )));
            }
            let mut c = Command::new(python);
            c.args(["-m", "debugpy.adapter"]);
            c
        }
        Kind::Lldb => Command::new(lldb(path_env)?),
    };
    cmd.current_dir(root).env("PATH", path_env);
    Ok(cmd)
}

fn lldb(path_env: &str) -> AppResult<PathBuf> {
    if let Some(p) = which("lldb-dap", path_env) {
        return Ok(p);
    }
    // Apple's comes with its developer tools, outside the PATH.
    if let Some(xcrun) = which("xcrun", path_env) {
        let mut c = Command::new(xcrun);
        c.args(["-f", "lldb-dap"]);
        let out = proc::run(c, None, Duration::from_secs(20), |_| ())?;
        let p = PathBuf::from(out.stdout.trim());
        if out.code == Some(0) && p.is_file() {
            return Ok(p);
        }
    }
    Err(AppError::NotFound("the debugger `lldb-dap`; it comes with Xcode or LLVM".into()))
}

impl DebugManager {
    /// Ends the session before it, if there is one.
    pub fn start(
        &self,
        mut cmd: Command,
        on_message: impl Fn(String) + Send + 'static,
        on_end: impl FnOnce(Ended) + Send + 'static,
    ) -> AppResult<u64> {
        self.stop();
        cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0); // with the program being debugged: stopped together
        }
        let mut child = cmd.spawn().map_err(|e| AppError::Unsupported(format!("Could not start the debugger: {e}")))?;
        let (Some(stdin), Some(stdout), Some(mut stderr)) = (child.stdin.take(), child.stdout.take(), child.stderr.take()) else {
            return Err(AppError::internal("no pipes"));
        };
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let pid = child.id();
        *lock(&self.session) = Some(Session { id, pid, stdin: Arc::new(Mutex::new(stdin)) });
        let session = Arc::clone(&self.session);
        std::thread::Builder::new().name(format!("debug-{id}")).spawn(move || {
            let errors = std::thread::spawn(move || {
                let mut tail = Vec::new();
                let mut buf = [0u8; 4096];
                while let Ok(n @ 1..) = stderr.read(&mut buf) {
                    tail.extend_from_slice(&buf[..n]);
                    let extra = tail.len().saturating_sub(STDERR_TAIL);
                    tail.drain(..extra);
                }
                String::from_utf8_lossy(&tail).into_owned()
            });
            let mut r = BufReader::new(stdout);
            while let Ok(Some(body)) = read_message(&mut r) {
                on_message(String::from_utf8_lossy(&body).into_owned());
            }
            // Its output is closed: it is done, and what it started goes with it.
            proc::kill_group(pid);
            let code = child.wait().ok().and_then(|s| s.code());
            {
                let mut s = lock(&session);
                if s.as_ref().is_some_and(|s| s.id == id) {
                    *s = None;
                }
            }
            on_end(Ended { id, code, stderr: errors.join().unwrap_or_default() });
        })?;
        Ok(id)
    }

    pub fn send(&self, id: u64, message: &str) -> AppResult<()> {
        let stdin = lock(&self.session)
            .as_ref()
            .filter(|s| s.id == id)
            .map(|s| Arc::clone(&s.stdin))
            .ok_or_else(|| AppError::NotFound("the debug session".into()))?;
        let mut w = lock(&stdin);
        write_message(&mut *w, message.as_bytes())?;
        Ok(())
    }

    pub fn stop(&self) {
        if let Some(s) = lock(&self.session).take() {
            proc::kill_group(s.pid);
        }
    }
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct Target {
    pub name: String,
    pub path: String,
}

/// Builds the Rust package `file` is in, and gives the programs that came out of it.
pub fn build_rust(file: &Path, root: &Path, path_env: &str, started: impl FnOnce(u32)) -> AppResult<Vec<Target>> {
    let cargo = which("cargo", path_env).ok_or_else(|| AppError::NotFound("`cargo` on the PATH".into()))?;
    let dir = file
        .ancestors()
        .skip(1)
        .take_while(|d| d.starts_with(root))
        .find(|d| d.join("Cargo.toml").is_file())
        .ok_or_else(|| AppError::NotFound("Cargo.toml in the project".into()))?;
    let mut cmd = Command::new(cargo);
    cmd.args(["build", "--message-format=json-render-diagnostics"]).current_dir(dir).env("PATH", path_env).env("NO_COLOR", "1");
    let out = proc::run(cmd, None, BUILD_TIMEOUT, started)?;
    if out.code != Some(0) {
        return Err(AppError::Unsupported(format!("The build failed.\n{}", proc::tail(out.stderr.trim(), 4000))));
    }
    Ok(programs(&out.stdout))
}

fn programs(messages: &str) -> Vec<Target> {
    messages
        .lines()
        .filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok())
        .filter_map(|v| Some(Target { name: v["target"]["name"].as_str()?.to_owned(), path: v["executable"].as_str()?.to_owned() }))
        .collect()
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::sync::mpsc;

    #[test]
    fn reads_cargos_messages() {
        let m = "{\"reason\":\"compiler-artifact\",\"target\":{\"name\":\"lib\"},\"executable\":null}\n{\"target\":{\"name\":\"app\"},\"executable\":\"/t/app\"}\nnoise\n";
        assert_eq!(programs(m), [Target { name: "app".into(), path: "/t/app".into() }]);
    }

    #[test]
    fn passes_messages_and_ends() {
        let m = DebugManager::default();
        let (tx, rx) = mpsc::channel();
        let (end, ended) = mpsc::channel();
        let id = m.start(Command::new("/bin/cat"), move |s| tx.send(s).unwrap(), move |e| end.send(e.id).unwrap()).unwrap();
        m.send(id, r#"{"a":"é"}"#).unwrap();
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap(), r#"{"a":"é"}"#);
        assert!(m.send(id + 1, "{}").is_err());
        m.stop();
        assert_eq!(ended.recv_timeout(Duration::from_secs(5)).unwrap(), id);
        assert!(m.send(id, "{}").is_err());
    }
}

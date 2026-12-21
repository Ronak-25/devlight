//! Language-server manager (ARCHITECTURE.md §4).
//!
//! Rust owns transport and lifecycle only: spawn, framing, routing, ref-counting, idle shutdown,
//! and stopping. JSON-RPC payloads are passed through without being interpreted (the frontend
//! client implements the protocol). Nothing starts at launch: an instance is spawned when the
//! first document of its language is opened and stopped `idle_shutdown_secs` after the last one
//! closes.

pub mod framing;
pub mod registry;

use std::collections::HashMap;
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::shell_env::which;
use registry::ServerSpec;

pub const MAX_INSTANCES: usize = 4;
const STDERR_TAIL_BYTES: usize = 16 * 1024;
const SHUTDOWN_REPLY_WAIT: Duration = Duration::from_secs(1);
const EXIT_WAIT: Duration = Duration::from_secs(2);
const SHUTDOWN_ID: &str = "devlite-shutdown";

/// Callbacks for one instance. `on_exit` is called once, when the server's stdout closes.
pub struct Sink {
    pub on_message: Box<dyn Fn(String) + Send>,
    pub on_exit: Box<dyn FnOnce(ExitInfo) + Send>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExitInfo {
    pub code: Option<i32>,
    /// True when DevLite stopped it (idle, manual, folder closed); false for a crash.
    pub expected: bool,
    pub stderr_tail: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstanceStatus {
    pub id: u64,
    pub server_id: String,
    pub root: String,
    pub pid: u32,
    pub open_documents: usize,
    pub uptime_secs: u64,
    /// Seconds until idle shutdown, when no document is open.
    pub idle_shutdown_in_secs: Option<u64>,
}

/// Set by the waiter thread when the server process has exited.
#[derive(Default)]
struct ExitState {
    exited: AtomicBool,
    code: Mutex<Option<i32>>,
}

struct Instance {
    server_id: String,
    root: PathBuf,
    pid: u32,
    exit: Arc<ExitState>,
    stdin: Arc<Mutex<ChildStdin>>,
    docs: usize,
    idle_since: Option<Instant>,
    idle_secs: u64,
    started: Instant,
    shutdown_acked: Arc<AtomicBool>,
    stopping: Arc<AtomicBool>,
}

#[derive(Default)]
struct Inner {
    instances: Mutex<HashMap<u64, Instance>>,
    wake: Condvar,
    reaper_running: Mutex<bool>,
}

#[derive(Default, Clone)]
pub struct LspManager {
    inner: Arc<Inner>,
    next: Arc<AtomicU64>,
}

/// What to run, resolved from the registry for one (server, root).
pub struct Launch {
    pub server_id: String,
    pub program: PathBuf,
    pub args: Vec<String>,
    pub root: PathBuf,
    pub path_env: String,
    pub idle_secs: u64,
}

/// Resolves the executable on the login PATH (or takes an absolute path from the overrides file)
/// and expands `${dataDir}`.
pub fn plan(
    server_id: &str,
    spec: &ServerSpec,
    root: &Path,
    path_env: &str,
    cache_dir: &Path,
) -> AppResult<Launch> {
    let program = if Path::new(&spec.command).is_absolute() {
        let p = PathBuf::from(&spec.command);
        if !p.is_file() {
            return Err(AppError::NotFound(format!(
                "{} (from {})",
                spec.command,
                registry::OVERRIDES_FILE
            )));
        }
        p
    } else {
        which(&spec.command, path_env)
            .ok_or_else(|| AppError::NotFound(format!("`{}` on PATH", spec.command)))?
    };
    let data_dir = cache_dir
        .join("lsp")
        .join(server_id)
        .join(format!("{:016x}", fnv1a(root.to_string_lossy().as_bytes())));
    let args = spec
        .args
        .iter()
        .map(|a| {
            if a.contains("${dataDir}") {
                let _ = std::fs::create_dir_all(&data_dir);
                a.replace("${dataDir}", &data_dir.to_string_lossy())
            } else {
                a.clone()
            }
        })
        .collect();
    Ok(Launch {
        server_id: server_id.into(),
        program,
        args,
        root: root.to_path_buf(),
        path_env: path_env.into(),
        idle_secs: spec.idle_shutdown_secs,
    })
}

fn fnv1a(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325, |h, b| {
        (h ^ u64::from(*b)).wrapping_mul(0x0100_0000_01b3)
    })
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    // A poisoned lock only means another thread panicked mid-update; the map is still usable.
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl LspManager {
    /// Starts a server, or returns the running instance for the same (server, root).
    /// Returns `(id, already_running)`.
    pub fn start(
        &self,
        launch: Launch,
        make_sink: impl FnOnce(u64) -> Sink,
    ) -> AppResult<(u64, bool)> {
        {
            let map = lock(&self.inner.instances);
            if let Some((id, _)) = map
                .iter()
                .find(|(_, i)| i.server_id == launch.server_id && i.root == launch.root)
            {
                return Ok((*id, true));
            }
            if map.len() >= MAX_INSTANCES {
                return Err(AppError::Unsupported(format!(
                    "{MAX_INSTANCES} language servers are already running; close files of another language first"
                )));
            }
        }
        let mut cmd = Command::new(&launch.program);
        cmd.args(&launch.args)
            .current_dir(&launch.root)
            .env("PATH", &launch.path_env)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0); // own group: stopping it also stops its helpers (tsserver, java)
        }
        let mut child = cmd.spawn().map_err(|e| {
            AppError::Internal(format!("could not start {}: {e}", launch.server_id))
        })?;
        let stdin = Arc::new(Mutex::new(
            child
                .stdin
                .take()
                .ok_or_else(|| AppError::internal("no stdin"))?,
        ));
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| AppError::internal("no stdout"))?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| AppError::internal("no stderr"))?;

        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let tail = Arc::new(Mutex::new(Vec::<u8>::new()));
        let shutdown_acked = Arc::new(AtomicBool::new(false));
        let stopping = Arc::new(AtomicBool::new(false));

        // stderr → bounded tail (shown on crash, never logged: it may contain project details).
        {
            let tail = Arc::clone(&tail);
            std::thread::Builder::new()
                .name(format!("lsp-err-{id}"))
                .spawn(move || {
                    let mut r = stderr;
                    let mut buf = [0u8; 4096];
                    while let Ok(n) = r.read(&mut buf) {
                        if n == 0 {
                            break;
                        }
                        let mut t = lock(&tail);
                        t.extend_from_slice(&buf[..n]);
                        let excess = t.len().saturating_sub(STDERR_TAIL_BYTES);
                        t.drain(..excess);
                    }
                })?;
        }

        // The waiter owns the child: it reaps it, then stops whatever is left of its process
        // group. That also closes a stdout pipe a leftover helper may have inherited, so the
        // reader below always sees EOF when the server is gone.
        let pid = child.id();
        let exit = Arc::new(ExitState::default());
        {
            let exit = Arc::clone(&exit);
            std::thread::Builder::new()
                .name(format!("lsp-wait-{id}"))
                .spawn(move || {
                    let code = child.wait().ok().and_then(|s| s.code());
                    *lock(&exit.code) = code;
                    exit.exited.store(true, Ordering::SeqCst);
                    kill_group(pid);
                })?;
        }

        let sink = make_sink(id);
        {
            let inner = Arc::clone(&self.inner);
            let acked = Arc::clone(&shutdown_acked);
            let stopping_r = Arc::clone(&stopping);
            let exit_r = Arc::clone(&exit);
            let tail = Arc::clone(&tail);
            std::thread::Builder::new()
                .name(format!("lsp-out-{id}"))
                .spawn(move || {
                    let Sink {
                        on_message,
                        on_exit,
                    } = sink;
                    let mut reader = BufReader::with_capacity(64 * 1024, stdout);
                    while let Ok(Some(body)) = framing::read_message(&mut reader) {
                        let text = String::from_utf8_lossy(&body).into_owned();
                        if !acked.load(Ordering::Relaxed) && text.contains(SHUTDOWN_ID) {
                            acked.store(true, Ordering::Relaxed);
                            continue; // our own shutdown reply: not for the frontend
                        }
                        on_message(text);
                    }
                    // stdout closed: the server exited (or is exiting). If DevLite did not stop it,
                    // this is a crash: make sure the process is gone and forget the instance.
                    let exit_r = Arc::clone(&exit_r);
                    if !wait_exited(&exit_r, EXIT_WAIT) {
                        kill_group(pid);
                        wait_exited(&exit_r, EXIT_WAIT);
                    }
                    lock(&inner.instances).remove(&id);
                    let code = *lock(&exit_r.code);
                    inner.wake.notify_all();
                    let stderr_tail = String::from_utf8_lossy(&lock(&tail)).into_owned();
                    on_exit(ExitInfo {
                        code,
                        expected: stopping_r.load(Ordering::Relaxed),
                        stderr_tail,
                    });
                })?;
        }

        lock(&self.inner.instances).insert(
            id,
            Instance {
                server_id: launch.server_id,
                root: launch.root,
                pid,
                exit,
                stdin,
                docs: 0,
                idle_since: Some(Instant::now()),
                idle_secs: launch.idle_secs,
                started: Instant::now(),
                shutdown_acked,
                stopping,
            },
        );
        self.ensure_reaper();
        Ok((id, false))
    }

    /// Sends one JSON-RPC message (already serialised by the frontend).
    pub fn send(&self, id: u64, message: &str) -> AppResult<()> {
        if message.len() > framing::MAX_MESSAGE_BYTES {
            return Err(AppError::Unsupported("message too large".into()));
        }
        let stdin = {
            let map = lock(&self.inner.instances);
            Arc::clone(
                &map.get(&id)
                    .ok_or_else(|| AppError::NotFound(format!("language server {id}")))?
                    .stdin,
            )
        };
        let mut w = lock(&stdin);
        framing::write_message(&mut *w, message.as_bytes())?;
        Ok(())
    }

    /// Counts open documents; at zero the idle timer starts.
    pub fn doc_opened(&self, id: u64) -> AppResult<()> {
        let mut map = lock(&self.inner.instances);
        let inst = map
            .get_mut(&id)
            .ok_or_else(|| AppError::NotFound(format!("language server {id}")))?;
        inst.docs += 1;
        inst.idle_since = None;
        Ok(())
    }

    pub fn doc_closed(&self, id: u64) -> AppResult<()> {
        {
            let mut map = lock(&self.inner.instances);
            let Some(inst) = map.get_mut(&id) else {
                return Ok(());
            };
            inst.docs = inst.docs.saturating_sub(1);
            if inst.docs == 0 {
                inst.idle_since = Some(Instant::now());
            }
        }
        self.inner.wake.notify_all();
        Ok(())
    }

    pub fn status(&self) -> Vec<InstanceStatus> {
        let mut map = lock(&self.inner.instances);
        let mut out: Vec<InstanceStatus> = map
            .iter_mut()
            .map(|(id, i)| InstanceStatus {
                id: *id,
                server_id: i.server_id.clone(),
                root: i.root.to_string_lossy().into_owned(),
                pid: i.pid,
                open_documents: i.docs,
                uptime_secs: i.started.elapsed().as_secs(),
                idle_shutdown_in_secs: i
                    .idle_since
                    .map(|t| i.idle_secs.saturating_sub(t.elapsed().as_secs())),
            })
            .collect();
        out.sort_by_key(|s| s.id);
        out
    }

    /// Gracefully stops one instance (shutdown → exit → kill after a grace period).
    pub fn stop(&self, id: u64) {
        let inst = lock(&self.inner.instances).remove(&id);
        if let Some(inst) = inst {
            shutdown(inst);
        }
        self.inner.wake.notify_all();
    }

    /// Stops every instance in parallel (folder closed, app quit).
    pub fn stop_all(&self) {
        let all: Vec<Instance> = lock(&self.inner.instances)
            .drain()
            .map(|(_, i)| i)
            .collect();
        std::thread::scope(|s| {
            for inst in all {
                s.spawn(move || shutdown(inst));
            }
        });
        self.inner.wake.notify_all();
    }

    /// One thread for all idle timers; it sleeps until the next deadline (no polling) and exits
    /// when no server is running.
    fn ensure_reaper(&self) {
        let mut running = lock(&self.inner.reaper_running);
        if *running {
            self.inner.wake.notify_all();
            return;
        }
        *running = true;
        let inner = Arc::clone(&self.inner);
        let spawned = std::thread::Builder::new()
            .name("lsp-idle".into())
            .spawn(move || loop {
                let mut map = lock(&inner.instances);
                if map.is_empty() {
                    *lock(&inner.reaper_running) = false;
                    return;
                }
                let now = Instant::now();
                let expired: Vec<u64> = map
                    .iter()
                    .filter(|(_, i)| {
                        i.idle_since.is_some_and(|t| {
                            now.duration_since(t) >= Duration::from_secs(i.idle_secs)
                        })
                    })
                    .map(|(id, _)| *id)
                    .collect();
                if !expired.is_empty() {
                    let stopped: Vec<Instance> =
                        expired.iter().filter_map(|id| map.remove(id)).collect();
                    drop(map);
                    for inst in stopped {
                        log::info!("stopping idle language server {}", inst.server_id);
                        std::thread::spawn(move || shutdown(inst));
                    }
                    continue;
                }
                let next = map
                    .values()
                    .filter_map(|i| {
                        i.idle_since.map(|t| {
                            (t + Duration::from_secs(i.idle_secs)).saturating_duration_since(now)
                        })
                    })
                    .min()
                    .unwrap_or(Duration::from_secs(3600));
                let (guard, _) = inner
                    .wake
                    .wait_timeout(map, next)
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                drop(guard);
            });
        if spawned.is_err() {
            *running = false;
        }
    }
}

fn wait_exited(exit: &ExitState, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    while !exit.exited.load(Ordering::SeqCst) {
        if Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    true
}

/// `shutdown` request → (reply or 1 s) → `exit` notification → (exit or 2 s) → SIGKILL to the
/// whole process group. The waiter thread reaps the process.
fn shutdown(inst: Instance) {
    inst.stopping.store(true, Ordering::Relaxed);
    let request =
        format!(r#"{{"jsonrpc":"2.0","id":"{SHUTDOWN_ID}","method":"shutdown","params":null}}"#);
    let sent = {
        let mut w = lock(&inst.stdin);
        framing::write_message(&mut *w, request.as_bytes()).is_ok()
    };
    if sent {
        let deadline = Instant::now() + SHUTDOWN_REPLY_WAIT;
        while !inst.shutdown_acked.load(Ordering::Relaxed)
            && !inst.exit.exited.load(Ordering::SeqCst)
            && Instant::now() < deadline
        {
            std::thread::sleep(Duration::from_millis(10));
        }
        let mut w = lock(&inst.stdin);
        let _ = framing::write_message(
            &mut *w,
            br#"{"jsonrpc":"2.0","method":"exit","params":null}"#,
        );
    }
    if !wait_exited(&inst.exit, EXIT_WAIT) {
        kill_group(inst.pid);
        wait_exited(&inst.exit, EXIT_WAIT);
    }
}

fn kill_group(pid: u32) {
    #[cfg(unix)]
    if let Ok(pgid) = libc::pid_t::try_from(pid) {
        if pgid > 1 {
            // SAFETY: plain syscall on the process group created for this server
            // (`process_group(0)` makes the server's pid its group id).
            unsafe { libc::killpg(pgid, libc::SIGKILL) };
        }
    }
    #[cfg(windows)]
    {
        let _ = Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .status();
    }
}

impl Drop for Inner {
    fn drop(&mut self) {
        let all: Vec<Instance> = self
            .instances
            .get_mut()
            .map(|m| m.drain().map(|(_, i)| i).collect())
            .unwrap_or_default();
        for inst in all {
            shutdown(inst);
        }
    }
}

#[cfg(all(test, unix))]
mod tests;

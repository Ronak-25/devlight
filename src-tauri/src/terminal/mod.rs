//! PTY-backed terminal sessions (see ARCHITECTURE.md §5.1).
//!
//! Each session runs the user's login shell in a new PTY session (portable-pty calls `setsid`).
//! Two threads per session: a blocking reader, and a sender that coalesces bursts of output
//! (≤ 8 ms / 32 KB) into one IPC message while forwarding interactive output immediately.
//! Closing a session signals every process still in the terminal's session (SIGHUP, then
//! SIGKILL after a grace period) and reaps the shell, so no process outlives its terminal.
//! Background jobs, `nohup` and `disown`ed jobs included; only a program that started its own
//! session (`setsid`) is left alone.

pub mod suggest;

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, TryRecvError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};

use crate::error::{AppError, AppResult};
use crate::shell_env::user_shell;
use crate::state::lock;

pub const MAX_SESSIONS: usize = 16;
const BATCH_WINDOW: Duration = Duration::from_millis(8);
const BATCH_BYTES: usize = 32 * 1024;
const READ_BUF: usize = 16 * 1024;
const HANGUP_GRACE: Duration = Duration::from_millis(800);

type SharedWriter = Arc<Mutex<Box<dyn Write + Send>>>;
type SharedChild = Arc<Mutex<Box<dyn Child + Send + Sync>>>;

/// Output sink for one session. `on_exit` runs once when the PTY reaches EOF.
pub struct Sink {
    pub on_data: Box<dyn Fn(Vec<u8>) + Send>,
    pub on_exit: Box<dyn FnOnce(Option<u32>) + Send>,
}

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: SharedWriter,
    child: SharedChild,
    /// A program, not a shell: busy for as long as it runs.
    program: bool,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalInfo {
    pub id: u32,
    pub pid: Option<u32>,
    pub busy: bool,
}

#[derive(Default)]
pub struct TerminalManager {
    sessions: Mutex<HashMap<u32, Session>>,
    next_id: AtomicU32,
    /// Counts up each time watching starts or stops, which ends the watcher before.
    watch: Arc<AtomicU32>,
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        rows: rows.clamp(2, 1000),
        cols: cols.clamp(2, 1000),
        pixel_width: 0,
        pixel_height: 0,
    }
}

fn pty_err(e: impl std::fmt::Display) -> AppError {
    AppError::Internal(format!("terminal: {e}"))
}

impl TerminalManager {
    /// Starts the login shell in `cwd`, with `env` added (see `suggest::env`). `initial_input` (a run-task command line) is typed into
    /// the shell once it has printed its prompt, so the user sees exactly what runs.
    pub fn create(
        &self,
        cwd: &Path,
        cols: u16,
        rows: u16,
        initial_input: Option<String>,
        env: &[(&str, std::ffi::OsString)],
        make_sink: impl FnOnce(u32) -> Sink,
    ) -> AppResult<u32> {
        let shell = user_shell();
        let mut cmd = CommandBuilder::new(&shell);
        for (name, value) in env {
            cmd.env(name, value);
        }
        if !cfg!(windows) {
            cmd.arg("-l");
        }
        self.open(cmd, false, cwd, cols, rows, initial_input, make_sink)
    }

    /// Runs a program in place of a shell. The caller has chosen it.
    #[allow(clippy::too_many_arguments)]
    pub fn create_program(
        &self,
        program: &Path,
        args: &[String],
        path_env: &str,
        cwd: &Path,
        cols: u16,
        rows: u16,
        make_sink: impl FnOnce(u32) -> Sink,
    ) -> AppResult<u32> {
        let mut cmd = CommandBuilder::new(program);
        cmd.args(args);
        cmd.env("PATH", path_env);
        self.open(cmd, true, cwd, cols, rows, None, make_sink)
    }

    #[allow(clippy::too_many_arguments)]
    fn open(
        &self,
        mut cmd: CommandBuilder,
        program: bool,
        cwd: &Path,
        cols: u16,
        rows: u16,
        initial_input: Option<String>,
        make_sink: impl FnOnce(u32) -> Sink,
    ) -> AppResult<u32> {
        if lock(&self.sessions)?.len() >= MAX_SESSIONS {
            return Err(AppError::Unsupported(format!(
                "at most {MAX_SESSIONS} terminals can be open"
            )));
        }
        let pair = native_pty_system()
            .openpty(size(cols, rows))
            .map_err(pty_err)?;
        cmd.cwd(cwd);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd.env("TERM_PROGRAM", "DevLite");
        // Set when DevLite itself was started by Claude Code, which then would not start in it.
        cmd.env_remove("CLAUDECODE");
        cmd.env_remove("DEVLITE_BENCH_EXIT");
        cmd.env_remove(crate::perf::BENCH_WORKLOAD_ENV);
        // GUI apps on macOS start without a locale; shells then mangle non-ASCII input.
        if std::env::var_os("LANG").is_none() && std::env::var_os("LC_ALL").is_none() {
            cmd.env("LANG", "en_US.UTF-8");
        }

        let child = pair.slave.spawn_command(cmd).map_err(pty_err)?;
        // Only the child may hold the slave side, or the reader never sees EOF.
        drop(pair.slave);

        let reader = pair.master.try_clone_reader().map_err(pty_err)?;
        let writer: SharedWriter =
            Arc::new(Mutex::new(pair.master.take_writer().map_err(pty_err)?));
        let child: SharedChild = Arc::new(Mutex::new(child));

        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        spawn_io_threads(
            id,
            reader,
            Arc::clone(&writer),
            Arc::clone(&child),
            initial_input,
            make_sink(id),
        )?;
        lock(&self.sessions)?.insert(
            id,
            Session {
                master: pair.master,
                writer,
                child,
                program,
            },
        );
        Ok(id)
    }

    pub fn write(&self, id: u32, data: &[u8]) -> AppResult<()> {
        let writer = {
            let sessions = lock(&self.sessions)?;
            Arc::clone(&sessions.get(&id).ok_or_else(|| not_found(id))?.writer)
        };
        let mut w = lock(&writer)?;
        w.write_all(data)?;
        w.flush()?;
        Ok(())
    }

    pub fn resize(&self, id: u32, cols: u16, rows: u16) -> AppResult<()> {
        let sessions = lock(&self.sessions)?;
        sessions
            .get(&id)
            .ok_or_else(|| not_found(id))?
            .master
            .resize(size(cols, rows))
            .map_err(pty_err)
    }

    /// True when a program other than the shell is in the foreground (used to warn before closing).
    pub fn is_busy(&self, id: u32) -> AppResult<bool> {
        let sessions = lock(&self.sessions)?;
        let s = sessions.get(&id).ok_or_else(|| not_found(id))?;
        if s.program {
            return Ok(matches!(lock(&s.child)?.try_wait(), Ok(None)));
        }
        let shell_pid = lock(&s.child)?.process_id();
        Ok(foreground_pgid(s.master.as_ref()).is_some_and(|fg| Some(fg) != shell_pid))
    }

    /// The program in front in each terminal, with its name; a shell waiting for a command is none.
    fn running_programs(&self) -> Vec<(u32, u32, String)> {
        let Ok(sessions) = lock(&self.sessions) else { return Vec::new() };
        sessions
            .iter()
            .filter(|(_, s)| !s.program)
            .filter_map(|(id, s)| {
                let shell = lock(&s.child).ok()?.process_id();
                let fg = foreground_pgid(s.master.as_ref()).filter(|fg| Some(*fg) != shell)?;
                Some((*id, fg, String::new()))
            })
            .map(|(id, fg, _)| (id, fg, process_name(fg).unwrap_or_default()))
            .collect()
    }

    /// Ends the watcher, if there is one.
    pub fn unwatch(&self) {
        self.watch.fetch_add(1, Ordering::Relaxed);
    }

    /// Says when a program that runs now has ended: `ended(terminal, name)`. The thread is there
    /// only while something runs and nobody looks.
    pub fn watch(ws: &Arc<crate::state::Workspace>, every: Duration, ended: impl Fn(u32, String) + Send + 'static) {
        let terminals = &ws.terminals;
        let me = terminals.watch.fetch_add(1, Ordering::Relaxed) + 1;
        let mut running = terminals.running_programs();
        if running.is_empty() {
            return;
        }
        let counter = Arc::clone(&terminals.watch);
        let ws = Arc::downgrade(ws);
        std::thread::spawn(move || {
            while !running.is_empty() {
                std::thread::sleep(every);
                let Some(ws) = ws.upgrade().filter(|_| counter.load(Ordering::Relaxed) == me) else { return };
                let now = ws.terminals.running_programs();
                let open = ws.terminals.ids().unwrap_or_default();
                running.retain(|(id, pid, name)| {
                    // `make && ./app`: another program took its place, so the command goes on.
                    let still = now.iter().any(|(i, ..)| i == id);
                    if !still && open.contains(id) && !name.is_empty() {
                        log::info!("terminal {id}: {name} ({pid}) ended");
                        ended(*id, name.clone());
                    }
                    still
                });
            }
        });
    }

    /// The folder the terminal's shell is in now. None when it has ended or cannot be told.
    pub fn cwd(&self, id: u32) -> Option<PathBuf> {
        let pid = self.info().ok()?.into_iter().find(|t| t.id == id)?.pid?;
        process_cwd(pid)
    }

    /// Every session with its shell's pid and whether a program runs in it (Resources panel).
    pub fn info(&self) -> AppResult<Vec<TerminalInfo>> {
        let sessions = lock(&self.sessions)?;
        let mut out: Vec<TerminalInfo> = sessions
            .iter()
            .map(|(id, s)| {
                let pid = s.child.lock().ok().and_then(|c| c.process_id());
                let busy = foreground_pgid(s.master.as_ref()).is_some_and(|fg| Some(fg) != pid);
                TerminalInfo { id: *id, pid, busy }
            })
            .collect();
        out.sort_by_key(|t| t.id);
        Ok(out)
    }

    pub fn ids(&self) -> AppResult<Vec<u32>> {
        Ok(lock(&self.sessions)?.keys().copied().collect())
    }

    /// Hangs up the session's processes and reaps the shell. Unknown ids are ignored.
    pub fn close(&self, id: u32) -> AppResult<()> {
        let Some(session) = lock(&self.sessions)?.remove(&id) else {
            return Ok(());
        };
        terminate(session);
        Ok(())
    }

    /// Closes every session in parallel (workspace switch, app quit).
    pub fn close_all(&self) {
        let sessions: Vec<Session> = match self.sessions.lock() {
            Ok(mut map) => map.drain().map(|(_, s)| s).collect(),
            Err(_) => return,
        };
        std::thread::scope(|scope| {
            for s in sessions {
                scope.spawn(move || terminate(s));
            }
        });
    }
}

impl Drop for TerminalManager {
    fn drop(&mut self) {
        self.close_all();
    }
}

fn not_found(id: u32) -> AppError {
    AppError::NotFound(format!("terminal {id}"))
}

#[cfg(target_os = "macos")]
fn process_name(pid: u32) -> Option<String> {
    let mut buf = [0_u8; 256];
    // SAFETY: the buffer is writable for the length given.
    let n = unsafe { libc::proc_name(i32::try_from(pid).ok()?, buf.as_mut_ptr().cast(), 256) };
    usize::try_from(n).ok().filter(|n| *n > 0).map(|n| String::from_utf8_lossy(&buf[..n]).into_owned())
}
#[cfg(not(target_os = "macos"))]
fn process_name(pid: u32) -> Option<String> {
    std::fs::read_to_string(format!("/proc/{pid}/comm")).ok().map(|s| s.trim().to_owned()).or_else(|| Some("The command".into()))
}

#[cfg(unix)]
fn foreground_pgid(master: &(dyn MasterPty + Send)) -> Option<u32> {
    master
        .process_group_leader()
        .and_then(|p| u32::try_from(p).ok())
}

#[cfg(not(unix))]
fn foreground_pgid(_master: &(dyn MasterPty + Send)) -> Option<u32> {
    None
}

#[cfg(unix)]
fn signal_group(pgid: u32, sig: libc::c_int) {
    if let Ok(pgid) = libc::pid_t::try_from(pgid) {
        if pgid > 1 {
            // SAFETY: plain syscall; a stale pgid only yields ESRCH.
            unsafe { libc::killpg(pgid, sig) };
        }
    }
}

#[cfg(target_os = "macos")]
fn process_cwd(pid: u32) -> Option<PathBuf> {
    use std::os::unix::ffi::OsStrExt;
    let pid = libc::c_int::try_from(pid).ok()?;
    let size = libc::c_int::try_from(std::mem::size_of::<libc::proc_vnodepathinfo>()).ok()?;
    // SAFETY: a plain C struct for which all zeroes is a valid value.
    let mut info: libc::proc_vnodepathinfo = unsafe { std::mem::zeroed() };
    // SAFETY: the buffer is `info`, of the size passed.
    let n = unsafe { libc::proc_pidinfo(pid, libc::PROC_PIDVNODEPATHINFO, 0, std::ptr::addr_of_mut!(info).cast(), size) };
    if n != size {
        return None;
    }
    let raw = &info.pvi_cdir.vip_path;
    // SAFETY: `vip_path` is one buffer of `size_of_val` bytes, borrowed from `info`.
    let bytes = unsafe { std::slice::from_raw_parts(raw.as_ptr().cast::<u8>(), std::mem::size_of_val(raw)) };
    let end = bytes.iter().position(|b| *b == 0)?;
    (end > 0).then(|| PathBuf::from(std::ffi::OsStr::from_bytes(&bytes[..end])))
}

#[cfg(not(target_os = "macos"))]
fn process_cwd(pid: u32) -> Option<PathBuf> {
    std::fs::read_link(format!("/proc/{pid}/cwd")).ok()
}

/// Pids whose session id is `sid` (the shell is the session leader, so its pid is the sid).
/// Includes orphaned background jobs that were re-parented to launchd/init.
#[cfg(unix)]
fn session_members(sid: u32) -> Vec<libc::pid_t> {
    let Ok(sid) = libc::pid_t::try_from(sid) else {
        return Vec::new();
    };
    let Ok(out) = std::process::Command::new("/bin/ps")
        .args(["-axo", "pid="])
        .output()
    else {
        return Vec::new();
    };
    String::from_utf8_lossy(&out.stdout)
        .split_whitespace()
        .filter_map(|p| p.parse::<libc::pid_t>().ok())
        // SAFETY: plain syscall; fails with ESRCH/EPERM for processes we must not touch.
        .filter(|&pid| pid > 1 && unsafe { libc::getsid(pid) } == sid)
        .collect()
}

#[cfg(unix)]
fn signal_pid(pid: libc::pid_t, sig: libc::c_int) {
    // SAFETY: plain syscall on a pid just checked to belong to the terminal's session.
    unsafe { libc::kill(pid, sig) };
}

fn terminate(session: Session) {
    let Session {
        master,
        writer,
        child,
        ..
    } = session;
    let Ok(mut child) = child.lock() else { return };

    #[cfg(unix)]
    if let Some(sid) = child.process_id() {
        let fg = foreground_pgid(master.as_ref());
        if let Some(fg) = fg {
            signal_group(fg, libc::SIGHUP);
            signal_group(fg, libc::SIGCONT);
        }
        for pid in session_members(sid) {
            signal_pid(pid, libc::SIGHUP);
            signal_pid(pid, libc::SIGCONT);
        }
        let deadline = Instant::now() + HANGUP_GRACE;
        while Instant::now() < deadline && !session_members(sid).is_empty() {
            let _ = child.try_wait(); // reap the shell as soon as it exits
            std::thread::sleep(Duration::from_millis(25));
        }
        for pid in session_members(sid) {
            signal_pid(pid, libc::SIGKILL);
        }
    }
    if matches!(child.try_wait(), Ok(None)) {
        let _ = child.kill();
    }
    let _ = child.wait();
    drop(child);
    drop(writer);
    drop(master);
}

fn spawn_io_threads(
    id: u32,
    mut reader: Box<dyn Read + Send>,
    writer: SharedWriter,
    child: SharedChild,
    initial_input: Option<String>,
    sink: Sink,
) -> AppResult<()> {
    let (tx, rx) = mpsc::channel::<Vec<u8>>();
    std::thread::Builder::new()
        .name(format!("pty-read-{id}"))
        .spawn(move || {
            let mut buf = vec![0u8; READ_BUF];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        if tx.send(buf[..n].to_vec()).is_err() {
                            break;
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
                    // EIO once the slave side is closed: the shell exited.
                    Err(_) => break,
                }
            }
        })?;

    std::thread::Builder::new()
        .name(format!("pty-send-{id}"))
        .spawn(move || {
            let Sink { on_data, on_exit } = sink;
            let mut pending_input = initial_input;
            let started = Instant::now();
            loop {
                // Wait for output. With a command to type, also wake up to type it once the
                // shell has gone quiet after its first output (its prompt), or after 3 s.
                let first = if pending_input.is_some() {
                    let quiet = if started.elapsed() > Duration::from_secs(3) {
                        Duration::ZERO
                    } else {
                        Duration::from_millis(150)
                    };
                    match rx.recv_timeout(quiet) {
                        Ok(chunk) => Some(chunk),
                        Err(RecvTimeoutError::Timeout) => None,
                        Err(RecvTimeoutError::Disconnected) => break,
                    }
                } else {
                    match rx.recv() {
                        Ok(chunk) => Some(chunk),
                        Err(_) => break,
                    }
                };
                let Some(mut batch) = first else {
                    // Quiet: the shell is waiting for input.
                    if let Some(input) = pending_input.take() {
                        if let Ok(mut w) = writer.lock() {
                            let _ = w.write_all(input.as_bytes());
                            let _ = w.flush();
                        }
                    }
                    continue;
                };
                // Interactive output (a single echo) goes out at once; a burst is coalesced.
                let mut deadline: Option<Instant> = None;
                while batch.len() < BATCH_BYTES {
                    match rx.try_recv() {
                        Ok(more) => {
                            batch.extend_from_slice(&more);
                            deadline.get_or_insert_with(|| Instant::now() + BATCH_WINDOW);
                        }
                        Err(TryRecvError::Disconnected) => break,
                        Err(TryRecvError::Empty) => {
                            let Some(d) = deadline else { break };
                            let left = d.saturating_duration_since(Instant::now());
                            if left.is_zero() {
                                break;
                            }
                            match rx.recv_timeout(left) {
                                Ok(more) => batch.extend_from_slice(&more),
                                Err(_) => break,
                            }
                        }
                    }
                }
                on_data(batch);
            }
            // EOF: report the shell's exit code if it has already exited (it normally has).
            let mut code = None;
            for _ in 0..25 {
                match child.lock().map(|mut c| c.try_wait()) {
                    Ok(Ok(Some(status))) => {
                        code = Some(status.exit_code());
                        break;
                    }
                    Ok(Ok(None)) => std::thread::sleep(Duration::from_millis(20)),
                    _ => break,
                }
            }
            on_exit(code);
        })?;
    Ok(())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::process::Command;
    use std::sync::mpsc::Receiver;

    struct Captured {
        data: Receiver<Vec<u8>>,
        exit: Receiver<Option<u32>>,
    }

    fn sink() -> (Sink, Captured) {
        let (dtx, data) = mpsc::channel();
        let (etx, exit) = mpsc::channel();
        let dtx = Mutex::new(dtx);
        let sink = Sink {
            on_data: Box::new(move |b| {
                let _ = dtx.lock().map(|t| t.send(b));
            }),
            on_exit: Box::new(move |c| {
                let _ = etx.send(c);
            }),
        };
        (sink, Captured { data, exit })
    }

    fn wait_for(cap: &Captured, needle: &str, timeout: Duration) -> String {
        let deadline = Instant::now() + timeout;
        let mut all = String::new();
        while Instant::now() < deadline {
            if let Ok(chunk) = cap.data.recv_timeout(Duration::from_millis(50)) {
                all.push_str(&String::from_utf8_lossy(&chunk));
                if all.contains(needle) {
                    return all;
                }
            }
        }
        panic!("did not see {needle:?} in output:\n{all}");
    }

    fn running(marker: &str) -> bool {
        let out = Command::new("ps")
            .args(["-axo", "command="])
            .output()
            .expect("ps");
        String::from_utf8_lossy(&out.stdout)
            .lines()
            .any(|l| l.contains(marker))
    }

    #[test]
    fn runs_commands_and_reports_exit() {
        let mgr = TerminalManager::default();
        let (sink, cap) = sink();
        let dir = tempfile::tempdir().expect("tempdir");
        let id = mgr
            .create(dir.path(), 80, 24, None, &[], |_| sink)
            .expect("create");
        mgr.write(id, b"echo DEVLITE_$((40+2))_OK; exit 7\r")
            .expect("write");
        wait_for(&cap, "DEVLITE_42_OK", Duration::from_secs(15));
        let code = cap
            .exit
            .recv_timeout(Duration::from_secs(15))
            .expect("exit event");
        assert_eq!(code, Some(7));
        mgr.close(id).expect("close");
        assert!(mgr.ids().expect("ids").is_empty());
    }

    #[test]
    fn initial_input_is_typed_after_prompt() {
        let mgr = TerminalManager::default();
        let (sink, cap) = sink();
        let dir = tempfile::tempdir().expect("tempdir");
        let id = mgr
            .create(
                dir.path(),
                80,
                24,
                Some("echo TASK_$((6*7))\r".into()),
                &[],
                |_| sink,
            )
            .expect("create");
        wait_for(&cap, "TASK_42", Duration::from_secs(15));
        mgr.close(id).expect("close");
    }

    /// A real zsh with files of the user's: they are read from their own place, and what is typed
    /// is said.
    #[cfg(target_os = "macos")]
    #[test]
    fn zsh_says_what_is_typed() {
        if user_shell().file_name().is_none_or(|n| n != "zsh") {
            return;
        }
        let home = tempfile::tempdir().expect("home");
        let data = tempfile::tempdir().expect("data");
        std::fs::write(home.path().join(".zshenv"), "ENV_READ=1\n").unwrap();
        std::fs::write(home.path().join(".zprofile"), "PROFILE_READ=1\n").unwrap();
        std::fs::write(home.path().join(".zshrc"), "RC_READ=1\nPS1='> '\n").unwrap();
        let mut env = suggest::env(&user_shell(), data.path(), "abcdef0123456789").unwrap();
        env.retain(|(k, _)| *k != "DEVLITE_ZDOTDIR");
        env.push(("HOME", home.path().into()));
        let mgr = TerminalManager::default();
        let (sink, cap) = sink();
        let id = mgr.create(home.path(), 80, 24, None, &env, |_| sink).expect("create");
        wait_for(&cap, "> ", Duration::from_secs(15));
        mgr.write(id, b"git st").unwrap();
        wait_for(&cap, "\u{1b}]6973;abcdef0123456789;e;git st\u{7}", Duration::from_secs(10));
        // Ctrl+U empties the line, which is said too.
        mgr.write(id, b"\x15").unwrap();
        wait_for(&cap, "\u{1b}]6973;abcdef0123456789;e;\u{7}", Duration::from_secs(10));
        // What programs started here see is as it always was.
        mgr.write(id, b"echo [$ENV_READ$PROFILE_READ$RC_READ][${ZDOTDIR-none}][${HISTFILE##*/}][$(env | grep -c DEVLITE_)]\r").unwrap();
        let out = wait_for(&cap, "[111][none]", Duration::from_secs(10));
        assert!(out.contains(";d;echo [$ENV_READ"), "{out}");
        assert!(out.contains("[.zsh_history][0]"), "{out}");
        mgr.close(id).expect("close");
    }

    #[test]
    fn close_kills_foreground_and_background_jobs() {
        let mgr = TerminalManager::default();
        let (sink, cap) = sink();
        let dir = tempfile::tempdir().expect("tempdir");
        let id = mgr
            .create(dir.path(), 80, 24, None, &[], |_| sink)
            .expect("create");
        // Distinct durations so `ps` can find exactly these processes.
        mgr.write(
            id,
            b"nohup sleep 7304 >/dev/null 2>&1 & disown; sleep 7301 & echo BG_$((1+1))\r",
        )
        .expect("write");
        wait_for(&cap, "BG_2", Duration::from_secs(15));
        mgr.write(id, b"sleep 7302\r").expect("write");
        let deadline = Instant::now() + Duration::from_secs(10);
        while !(running("sleep 7301") && running("sleep 7302") && running("sleep 7304")) {
            assert!(Instant::now() < deadline, "sleeps did not start");
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(mgr.is_busy(id).expect("busy"));
        mgr.close(id).expect("close");
        let deadline = Instant::now() + Duration::from_secs(3);
        while running("sleep 7301") || running("sleep 7302") || running("sleep 7304") {
            if Instant::now() >= deadline {
                let out = Command::new("ps")
                    .args(["-axo", "pid=,ppid=,pgid=,sess=,stat=,command="])
                    .output()
                    .expect("ps");
                let left: Vec<String> = String::from_utf8_lossy(&out.stdout)
                    .lines()
                    .filter(|l| l.contains("sleep 730"))
                    .map(str::to_string)
                    .collect();
                panic!("processes survived terminal close: {left:#?}");
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    #[test]
    fn close_all_on_drop() {
        let dir = tempfile::tempdir().expect("tempdir");
        {
            let mgr = TerminalManager::default();
            for _ in 0..3 {
                let (sink, cap) = sink();
                let id = mgr
                    .create(dir.path(), 80, 24, None, &[], |_| sink)
                    .expect("create");
                mgr.write(id, b"sleep 7303 & echo U$((1+1))P\r")
                    .expect("write");
                wait_for(&cap, "U2P", Duration::from_secs(15));
            }
            assert!(running("sleep 7303"));
        }
        let deadline = Instant::now() + Duration::from_secs(3);
        while running("sleep 7303") {
            assert!(Instant::now() < deadline, "processes survived manager drop");
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    #[test]
    fn cwd_follows_the_shell() {
        let m = TerminalManager::default();
        let tmp = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(tmp.path()).unwrap();
        let sub = root.join("back end");
        std::fs::create_dir(&sub).unwrap();
        let (s, _cap) = sink();
        let id = m.create(&root, 80, 24, None, &[], |_| s).unwrap();
        let reaches = |dir: &Path| {
            let deadline = Instant::now() + Duration::from_secs(10);
            while Instant::now() < deadline {
                if m.cwd(id).as_deref() == Some(dir) {
                    return true;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            false
        };
        assert!(reaches(&root));
        m.write(id, b"cd 'back end'\r").unwrap();
        assert!(reaches(&sub), "{:?}", m.cwd(id));
        m.close(id).unwrap();
        assert_eq!(m.cwd(id), None);
    }

    #[test]
    fn session_limit() {
        let mgr = TerminalManager::default();
        let dir = tempfile::tempdir().expect("tempdir");
        for _ in 0..MAX_SESSIONS {
            mgr.create(dir.path(), 80, 24, None, &[], |_| sink().0)
                .expect("create");
        }
        assert!(mgr.create(dir.path(), 80, 24, None, &[], |_| sink().0).is_err());
    }
}

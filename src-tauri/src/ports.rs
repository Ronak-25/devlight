//! Busy ports: which program listens on which TCP port, and stopping one. Uses the system's own
//! `lsof` and `ps`; looked at only when the user opens the list.

use std::collections::{BTreeMap, HashMap};
use std::process::Command;
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::proc;

const LIMIT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BusyPort {
    pub port: u16,
    pub pid: u32,
    pub name: String,
    /// The whole command line, when it can be read.
    pub command: String,
    /// The folder it runs in.
    pub folder: Option<String>,
    /// Part of the system (or DevLite itself): shown, never stopped.
    pub system: bool,
}

/// `lsof -F pcn`: a `p` line per process, then its name and one `n` line per socket.
fn parse_listening(out: &str) -> BTreeMap<(u16, u32), String> {
    let mut found = BTreeMap::new();
    let (mut pid, mut name) = (0, String::new());
    for line in out.lines() {
        let Some(kind) = line.chars().next() else { continue };
        let rest = &line[kind.len_utf8()..];
        match kind {
            'p' => pid = rest.parse().unwrap_or(0),
            'c' => rest.clone_into(&mut name),
            'n' => {
                if let (Some(port), true) = (rest.rsplit(':').next().and_then(|p| p.parse().ok()), pid > 0) {
                    found.insert((port, pid), name.clone());
                }
            }
            _ => {}
        }
    }
    found
}

/// `lsof -d cwd -F pn`: the folder of each process.
fn parse_folders(out: &str) -> HashMap<u32, String> {
    let mut found = HashMap::new();
    let mut pid = 0;
    for line in out.lines() {
        if let Some(p) = line.strip_prefix('p') {
            pid = p.parse().unwrap_or(0);
        } else if let Some(n) = line.strip_prefix('n') {
            found.insert(pid, n.to_owned());
        }
    }
    found
}

/// `ps -o pid=,command=`.
fn parse_commands(out: &str) -> HashMap<u32, String> {
    out.lines()
        .filter_map(|l| l.trim_start().split_once(char::is_whitespace))
        .filter_map(|(pid, c)| Some((pid.parse().ok()?, c.trim().to_owned())))
        .collect()
}

fn is_system(command: &str) -> bool {
    ["/System/", "/usr/libexec/", "/usr/sbin/", "/sbin/"].iter().any(|p| command.starts_with(p))
}

fn output(program: &str, args: &[&str]) -> AppResult<String> {
    let mut cmd = Command::new(program);
    cmd.args(args);
    // lsof ends with 1 when it finds nothing: the text says enough.
    proc::run(cmd, None, LIMIT, |_| ()).map(|o| o.stdout)
}

fn lsof() -> &'static str {
    if cfg!(target_os = "macos") { "/usr/sbin/lsof" } else { "lsof" }
}

fn listening() -> AppResult<BTreeMap<(u16, u32), String>> {
    if cfg!(windows) {
        return Err(AppError::Unsupported("Busy ports are not available on Windows yet".into()));
    }
    output(lsof(), &["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"]).map(|o| parse_listening(&o))
}

/// Every listening port, lowest first.
pub fn list() -> AppResult<Vec<BusyPort>> {
    let found = listening()?;
    if found.is_empty() {
        return Ok(Vec::new());
    }
    let mut pids: Vec<String> = found.keys().map(|(_, pid)| pid.to_string()).collect();
    pids.sort();
    pids.dedup();
    let pids = pids.join(",");
    let commands = output("/bin/ps", &["-ww", "-o", "pid=,command=", "-p", &pids]).map(|o| parse_commands(&o)).unwrap_or_default();
    let folders = output(lsof(), &["-a", "-d", "cwd", "-F", "pn", "-p", &pids]).map(|o| parse_folders(&o)).unwrap_or_default();
    let me = std::process::id();
    Ok(found
        .into_iter()
        .map(|((port, pid), name)| {
            let command = commands.get(&pid).cloned().unwrap_or_default();
            BusyPort {
                port,
                pid,
                name,
                system: pid == me || is_system(&command),
                folder: folders.get(&pid).filter(|f| *f != "/").cloned(),
                command,
            }
        })
        .collect())
}

/// Stops the program that listens on `port`, if it is still the one with this `pid`. `force`: it
/// gets no chance to finish. False: it is still there after a few seconds.
pub fn stop(port: u16, pid: u32, force: bool) -> AppResult<bool> {
    let Some(it) = list()?.into_iter().find(|p| p.port == port && p.pid == pid) else {
        return Ok(true); // gone already
    };
    if it.system {
        return Err(AppError::Unsupported(format!("{} belongs to the system and is not stopped from here", it.name)));
    }
    signal(pid, force)?;
    let began = Instant::now();
    while began.elapsed() < Duration::from_secs(4) {
        std::thread::sleep(Duration::from_millis(150));
        if !listening()?.contains_key(&(port, pid)) {
            return Ok(true);
        }
    }
    Ok(false)
}

#[cfg(unix)]
fn signal(pid: u32, force: bool) -> AppResult<()> {
    let id = libc::pid_t::try_from(pid).ok().filter(|p| *p > 1).ok_or_else(|| AppError::NotFound("program".into()))?;
    // SAFETY: plain syscall; the id was just read from the list of listening programs.
    if unsafe { libc::kill(id, if force { libc::SIGKILL } else { libc::SIGTERM }) } == 0 {
        return Ok(());
    }
    let e = std::io::Error::last_os_error();
    match e.raw_os_error() {
        Some(libc::ESRCH) => Ok(()),
        Some(libc::EPERM) => Err(AppError::Unsupported("This program belongs to another user, so DevLite may not stop it".into())),
        _ => Err(e.into()),
    }
}

#[cfg(not(unix))]
fn signal(_: u32, _: bool) -> AppResult<()> {
    Err(AppError::Unsupported("Not available on this system".into()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_lsof_and_ps_say() {
        let out = "p10\ncnode\nf21\nn*:3000\nf22\nn[::1]:3000\nf23\nn127.0.0.1:9229\np20\ncControlCe\nf9\nn*:5000\n";
        let found = parse_listening(out);
        assert_eq!(found.keys().copied().collect::<Vec<_>>(), [(3000, 10), (5000, 20), (9229, 10)]);
        assert_eq!(found[&(3000, 10)], "node");
        assert_eq!(parse_folders("p10\nfcwd\nn/work/my shop\n")[&10], "/work/my shop");
        assert_eq!(parse_commands("   10 node server.js --port 3000\n")[&10], "node server.js --port 3000");
        assert!(is_system("/System/Library/CoreServices/ControlCenter.app/x") && !is_system("node /System/x"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn finds_and_frees_a_port() {
        // A program of its own that listens, as a dev server does.
        let mut child = Command::new("/usr/bin/nc").args(["-l", "127.0.0.1", "0"]).spawn().unwrap();
        let pid = child.id();
        let began = Instant::now();
        let it = loop {
            if let Some(p) = list().unwrap().into_iter().find(|p| p.pid == pid) {
                break p;
            }
            assert!(began.elapsed() < Duration::from_secs(8), "nc never listened");
            std::thread::sleep(Duration::from_millis(100));
        };
        assert!(it.command.contains("nc -l") && it.folder.is_some() && !it.system);
        assert!(stop(it.port, pid.wrapping_add(1), false).unwrap(), "another pid is left alone");
        assert!(child.try_wait().unwrap().is_none());
        // Reaped while it is stopped, as its shell would.
        let reaper = std::thread::spawn(move || child.wait());
        assert!(stop(it.port, pid, false).unwrap());
        reaper.join().unwrap().unwrap();
    }

    #[test]
    fn never_stops_itself() {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        assert!(stop(port, std::process::id(), true).is_err());
    }
}

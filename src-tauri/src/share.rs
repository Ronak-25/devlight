//! Sharing a local port: with devices on the same network, through a small relay in DevLite, or
//! with anyone who has the link, through Cloudflare's `cloudflared`. Only ever started by the
//! user, for one port, and over when they stop it or DevLite ends.

use std::io::{BufRead, BufReader};
use std::net::{IpAddr, Ipv4Addr, Shutdown, SocketAddr, TcpListener, TcpStream, UdpSocket};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::{ports, proc, shell_env};

const MAX_CONNECTIONS: usize = 256;
const LINK_WAIT: Duration = Duration::from_secs(40);

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Share {
    pub port: u16,
    /// Anyone with the link; otherwise only devices on the same network.
    pub public: bool,
    pub url: String,
}

enum Running {
    Relay { stop: Arc<AtomicBool>, at: SocketAddr },
    Tunnel(Child),
}

static SHARES: Mutex<Vec<(Share, Running)>> = Mutex::new(Vec::new());

fn shares() -> MutexGuard<'static, Vec<(Share, Running)>> {
    SHARES.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl Running {
    fn ended(&mut self) -> bool {
        match self {
            Self::Relay { stop, .. } => stop.load(Ordering::Relaxed),
            Self::Tunnel(child) => !matches!(child.try_wait(), Ok(None)),
        }
    }

    fn end(self) {
        match self {
            Self::Relay { stop, at } => {
                stop.store(true, Ordering::Relaxed);
                // The relay waits for a visitor: this is the last one.
                let _ = TcpStream::connect_timeout(&at, Duration::from_millis(300));
            }
            Self::Tunnel(mut child) => {
                proc::kill_group(child.id());
                let _ = child.wait();
            }
        }
    }
}

pub fn list() -> Vec<Share> {
    let mut all = shares();
    all.retain_mut(|(_, r)| !r.ended());
    all.iter().map(|(s, _)| s.clone()).collect()
}

pub fn stop(port: u16, public: bool) {
    let mut all = shares();
    if let Some(i) = all.iter().position(|(s, _)| s.port == port && s.public == public) {
        let (_, running) = all.remove(i);
        drop(all);
        running.end();
    }
}

pub fn stop_all() {
    let all = std::mem::take(&mut *shares());
    for (_, running) in all {
        running.end();
    }
}

/// The program for public links, if it is installed.
pub fn tunnel_program() -> Option<std::path::PathBuf> {
    shell_env::which("cloudflared", &shell_env::login_path().path)
}

pub fn start(port: u16, public: bool) -> AppResult<Share> {
    if let Some(had) = list().into_iter().find(|s| s.port == port && s.public == public) {
        return Ok(had);
    }
    let listed = ports::list()?;
    if !listed.iter().any(|p| p.port == port && !p.system) {
        return Err(AppError::Unsupported(format!("Port {port} is not in use by a program of yours, so there is nothing to share")));
    }
    let (url, running) = if public { tunnel(port, &tunnel_program().ok_or_else(|| AppError::NotFound("`cloudflared`, which makes public links".into()))?)? } else { relay(port, local_address()?)? };
    let share = Share { port, public, url };
    shares().push((share.clone(), running));
    Ok(share)
}

/// This computer's address on the local network. Nothing is sent: a UDP socket only picks a way out.
fn local_address() -> AppResult<Ipv4Addr> {
    let none = || AppError::Unsupported("This Mac is not on a network, so there is no one to share with".into());
    let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0))?;
    socket.connect((Ipv4Addr::new(192, 0, 2, 1), 9)).map_err(|_| none())?;
    match socket.local_addr()?.ip() {
        IpAddr::V4(ip) if !ip.is_loopback() && !ip.is_unspecified() => Ok(ip),
        _ => Err(none()),
    }
}

/// Listens on `ip` only, and passes what comes to the program on this computer.
fn relay(port: u16, ip: Ipv4Addr) -> AppResult<(String, Running)> {
    let listener = TcpListener::bind((ip, 0))?;
    let at = listener.local_addr()?;
    let stop = Arc::new(AtomicBool::new(false));
    let stopped = Arc::clone(&stop);
    std::thread::spawn(move || {
        let open = Arc::new(AtomicUsize::new(0));
        for visitor in listener.incoming() {
            if stopped.load(Ordering::Relaxed) {
                break;
            }
            let Ok(visitor) = visitor else { continue };
            if open.load(Ordering::Relaxed) >= MAX_CONNECTIONS {
                continue; // dropped: closed
            }
            open.fetch_add(1, Ordering::Relaxed);
            let (open, stopped) = (Arc::clone(&open), Arc::clone(&stopped));
            std::thread::spawn(move || {
                pass(visitor, port, &stopped);
                open.fetch_sub(1, Ordering::Relaxed);
            });
        }
    });
    Ok((format!("http://{at}"), Running::Relay { stop, at }))
}

fn pass(visitor: TcpStream, port: u16, stopped: &Arc<AtomicBool>) {
    let program = [IpAddr::V4(Ipv4Addr::LOCALHOST), IpAddr::V6(std::net::Ipv6Addr::LOCALHOST)]
        .into_iter()
        .find_map(|ip| TcpStream::connect_timeout(&SocketAddr::new(ip, port), Duration::from_secs(5)).ok());
    let Some(program) = program else { return };
    let (Ok(from), Ok(to)) = (visitor.try_clone(), program.try_clone()) else { return };
    let ended = Arc::clone(stopped);
    let there = std::thread::spawn(move || copy(from, to, &ended));
    copy(program, visitor, stopped);
    let _ = there.join();
}

/// Until one side is done, or the sharing is stopped.
fn copy(mut from: TcpStream, mut to: TcpStream, stopped: &AtomicBool) {
    use std::io::{ErrorKind, Read, Write};
    let _ = from.set_read_timeout(Some(Duration::from_millis(500)));
    let mut buf = vec![0; 32 * 1024];
    while !stopped.load(Ordering::Relaxed) {
        match from.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                if to.write_all(&buf[..n]).is_err() {
                    let _ = from.shutdown(Shutdown::Both);
                    break;
                }
            }
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut | ErrorKind::Interrupted) => {}
            Err(_) => break,
        }
    }
    let _ = to.shutdown(if stopped.load(Ordering::Relaxed) { Shutdown::Both } else { Shutdown::Write });
}

/// The address in a line of `cloudflared`'s output.
fn link_in(line: &str) -> Option<String> {
    let from = line.find("https://")?;
    let url: String = line[from..].chars().take_while(|c| c.is_ascii_alphanumeric() || ":/.-".contains(*c)).collect();
    let host = url.strip_prefix("https://")?.trim_end_matches('/');
    let name = host.strip_suffix(".trycloudflare.com")?;
    (name != "api" && !name.contains('/')).then(|| format!("https://{host}"))
}

#[cfg(unix)]
fn tunnel(port: u16, program: &std::path::Path) -> AppResult<(String, Running)> {
    use std::os::unix::process::CommandExt;
    let local = format!("localhost:{port}");
    let mut cmd = Command::new("/bin/sh");
    // The shell reads from DevLite: when DevLite is gone, however it went, so is the link.
    cmd.args(["-c", r#""$@" </dev/null & exec 2>&-; while read -r _; do :; done; kill 0"#, "sh"])
        .arg(program)
        // Not the user's own tunnels, if they have any.
        .args(["tunnel", "--config", "/dev/null", "--no-autoupdate", "--url", &format!("http://{local}"), "--http-host-header", &local])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .process_group(0);
    let mut child = cmd.spawn()?;
    let (tell, told) = mpsc::channel();
    let pid = child.id();
    if let Some(err) = child.stderr.take() {
        std::thread::spawn(move || {
            for line in BufReader::new(err).lines().map_while(Result::ok) {
                if let Some(link) = link_in(&line) {
                    let _ = tell.send(link);
                }
            }
            // It ended: so does the shell around it.
            proc::kill_group(pid);
        });
    }
    match told.recv_timeout(LINK_WAIT) {
        Ok(url) => Ok((url, Running::Tunnel(child))),
        Err(_) => {
            Running::Tunnel(child).end();
            Err(AppError::Http("Cloudflare gave no link. Check your internet connection and try again.".into()))
        }
    }
}

#[cfg(not(unix))]
fn tunnel(_: u16, _: &std::path::Path) -> AppResult<(String, Running)> {
    Err(AppError::Unsupported("Public links are not available on Windows yet".into()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    #[test]
    fn relays_both_ways_until_stopped() {
        let program = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = program.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for s in program.incoming() {
                let mut s = s.unwrap();
                std::thread::spawn(move || {
                    let mut text = String::new();
                    s.read_to_string(&mut text).unwrap();
                    s.write_all(text.to_uppercase().as_bytes()).unwrap();
                });
            }
        });
        let (url, running) = relay(port, Ipv4Addr::LOCALHOST).unwrap();
        let at = url.strip_prefix("http://").unwrap().to_owned();
        let ask = |text: &str| {
            let mut s = TcpStream::connect(&at).unwrap();
            s.write_all(text.as_bytes()).unwrap();
            s.shutdown(Shutdown::Write).unwrap();
            let mut answer = String::new();
            s.read_to_string(&mut answer).unwrap();
            answer
        };
        let long = "a".repeat(200_000);
        assert_eq!(ask("hello"), "HELLO");
        assert_eq!(ask(&long), long.to_uppercase());
        let mut open = TcpStream::connect(&at).unwrap();
        running.end();
        std::thread::sleep(Duration::from_millis(900));
        assert!(TcpStream::connect(&at).is_err(), "no new visitors");
        assert!(matches!(open.read(&mut [0; 8]), Ok(0) | Err(_)), "and the open ones are gone");
    }

    #[test]
    fn finds_the_link() {
        assert_eq!(link_in("INF |  https://two-words-here.trycloudflare.com   |").as_deref(), Some("https://two-words-here.trycloudflare.com"));
        assert_eq!(link_in("INF Requesting on https://api.trycloudflare.com/tunnel"), None);
        assert_eq!(link_in("see https://developers.cloudflare.com/x"), None);
    }

    #[test]
    fn a_free_port_is_not_shared() {
        let free = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap().local_addr().unwrap().port();
        assert!(start(free, false).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_public_link_ends_with_devlite() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let fake = dir.path().join("cloudflared");
        let pid = dir.path().join("pid");
        std::fs::write(&fake, format!("#!/bin/sh\necho $$ > '{}'\necho 'INF https://a-b.trycloudflare.com' >&2\nexec sleep 60\n", pid.display())).unwrap();
        std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
        let gone = || {
            let id: i32 = std::fs::read_to_string(&pid).unwrap().trim().parse().unwrap();
            // SAFETY: signal 0 only asks whether the program is there.
            (0..40).any(|_| {
                std::thread::sleep(Duration::from_millis(50));
                unsafe { libc::kill(id, 0) != 0 }
            })
        };
        let (url, running) = tunnel(1, &fake).unwrap();
        assert_eq!(url, "https://a-b.trycloudflare.com");
        running.end();
        assert!(gone(), "stopped");
        // DevLite crashes: all that happens is that its end of the pipe closes.
        let (_, running) = tunnel(1, &fake).unwrap();
        let Running::Tunnel(mut child) = running else { unreachable!() };
        drop(child.stdin.take());
        assert!(gone(), "crashed");
        let _ = child.wait();
    }
}

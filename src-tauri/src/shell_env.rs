//! The user's login-shell `PATH`.
//!
//! GUI apps on macOS start with a minimal `PATH` (`/usr/bin:/bin:...`), so tools installed via
//! Homebrew, nvm, pyenv, rustup, etc. are not found. We ask the user's login shell once, lazily
//! (the first time a runtime check or task needs it), and cache the answer for the session.
//! Only `PATH` is read; no other variable is captured or logged.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use serde::Serialize;

const START: &str = "__DEVLITE_PATH_START__";
const END: &str = "__DEVLITE_PATH_END__";
const TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginPath {
    pub path: String,
    /// False when the login shell could not be queried and a fallback was used.
    pub from_login_shell: bool,
}

static CACHE: OnceLock<LoginPath> = OnceLock::new();

/// Blocking (up to ~5 s the first time). Call from a blocking task.
pub fn login_path() -> &'static LoginPath {
    CACHE.get_or_init(|| match query_login_shell() {
        Some(path) => LoginPath {
            path,
            from_login_shell: true,
        },
        None => {
            log::warn!("could not read PATH from the login shell; using a fallback");
            LoginPath {
                path: fallback_path(),
                from_login_shell: false,
            }
        }
    })
}

/// The user's shell: `$SHELL`, else a platform default.
pub fn user_shell() -> PathBuf {
    if let Some(sh) = std::env::var_os("SHELL").filter(|s| !s.is_empty()) {
        return PathBuf::from(sh);
    }
    if cfg!(windows) {
        PathBuf::from("powershell.exe")
    } else if cfg!(target_os = "macos") {
        PathBuf::from("/bin/zsh")
    } else {
        PathBuf::from("/bin/sh")
    }
}

#[cfg(unix)]
fn query_login_shell() -> Option<String> {
    use std::os::unix::process::CommandExt;

    let script = format!("printf '%s%s%s' '{START}' \"$PATH\" '{END}'");
    let mut cmd = Command::new(user_shell());
    cmd.args(["-i", "-l", "-c", &script])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    // New session: an interactive shell must not grab a controlling terminal we might have.
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    let mut child = cmd.spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut out = String::new();
        let _ = stdout.read_to_string(&mut out);
        out
    });
    let deadline = Instant::now() + TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let out = reader.join().ok()?;
    parse_marked_path(&out)
}

#[cfg(not(unix))]
fn query_login_shell() -> Option<String> {
    std::env::var("PATH").ok().filter(|p| !p.is_empty())
}

/// Extracts the value between the markers; rc files may print anything around it.
pub fn parse_marked_path(out: &str) -> Option<String> {
    let start = out.rfind(START)? + START.len();
    let end = start + out[start..].find(END)?;
    let path = out[start..end].trim();
    (!path.is_empty()).then(|| path.to_string())
}

fn fallback_path() -> String {
    let mut dirs: Vec<String> = std::env::var("PATH")
        .unwrap_or_default()
        .split(path_sep())
        .filter(|d| !d.is_empty())
        .map(str::to_string)
        .collect();
    if cfg!(unix) {
        for extra in [
            "/opt/homebrew/bin",
            "/opt/homebrew/sbin",
            "/usr/local/bin",
            "/usr/bin",
            "/bin",
            "/usr/sbin",
            "/sbin",
        ] {
            if !dirs.iter().any(|d| d == extra) {
                dirs.push(extra.to_string());
            }
        }
    }
    dirs.join(&path_sep().to_string())
}

pub fn path_sep() -> char {
    if cfg!(windows) {
        ';'
    } else {
        ':'
    }
}

/// Finds an executable named `name` on `path` (like `which`).
pub fn which(name: &str, path: &str) -> Option<PathBuf> {
    let exts: &[&str] = if cfg!(windows) {
        &[".exe", ".cmd", ".bat", ""]
    } else {
        &[""]
    };
    path.split(path_sep())
        .filter(|d| !d.is_empty())
        .find_map(|dir| {
            exts.iter()
                .map(|ext| Path::new(dir).join(format!("{name}{ext}")))
                .find(|p| is_executable(p))
        })
}

#[cfg(unix)]
fn is_executable(p: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(p)
        .map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

#[cfg(not(unix))]
fn is_executable(p: &Path) -> bool {
    p.is_file()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_marked_path_amid_noise() {
        let out = format!("Welcome!\nnvm: using 22\n{START}/opt/homebrew/bin:/usr/bin{END}\nbye");
        assert_eq!(
            parse_marked_path(&out).as_deref(),
            Some("/opt/homebrew/bin:/usr/bin")
        );
        assert_eq!(parse_marked_path("no markers"), None);
        assert_eq!(parse_marked_path(&format!("{START}{END}")), None);
    }

    #[cfg(unix)]
    #[test]
    fn which_finds_sh() {
        assert!(which("sh", "/nonexistent:/bin").is_some());
        assert!(which("definitely-not-a-tool-xyz", "/bin:/usr/bin").is_none());
    }
}

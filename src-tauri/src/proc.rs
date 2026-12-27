//! Runs a program to its end: argv only (no shell), its own process group, a time limit, and
//! output kept up to a limit.

use std::io::{Read, Write};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::error::{AppError, AppResult};

pub struct Output {
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

const MAX_OUTPUT: u64 = 16 * 1024 * 1024;

/// `started` gets the process group, so it can be stopped from elsewhere with `kill_group`.
pub fn run(mut cmd: Command, stdin: Option<String>, timeout: Duration, started: impl FnOnce(u32)) -> AppResult<Output> {
    let what = cmd.get_program().to_string_lossy().into_owned();
    let name = what.rsplit('/').next().unwrap_or(&what).to_owned();
    cmd.stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| AppError::Unsupported(format!("Could not start {name}: {e}")))?;
    started(child.id());
    if let (Some(text), Some(mut w)) = (stdin, child.stdin.take()) {
        std::thread::spawn(move || {
            let _ = w.write_all(text.as_bytes());
        });
    }
    let out = child.stdout.take().map(drain);
    let err = child.stderr.take().map(drain);
    let began = Instant::now();
    let status = loop {
        if let Some(s) = child.try_wait()? {
            break s;
        }
        if began.elapsed() >= timeout {
            kill_group(child.id());
            let _ = child.wait();
            return Err(AppError::Unsupported(format!(
                "{name} did not finish within {} s and was stopped",
                timeout.as_secs()
            )));
        }
        std::thread::sleep(Duration::from_millis(if began.elapsed().as_millis() < 500 { 10 } else { 50 }));
    };
    // What it left running would hold the pipes open.
    kill_group(child.id());
    let text = |h: Option<std::thread::JoinHandle<String>>| h.and_then(|h| h.join().ok()).unwrap_or_default();
    Ok(Output { code: status.code(), stdout: text(out), stderr: text(err) })
}

fn drain(r: impl Read + Send + 'static) -> std::thread::JoinHandle<String> {
    std::thread::spawn(move || {
        let mut r = r;
        let mut buf = Vec::new();
        let _ = r.by_ref().take(MAX_OUTPUT).read_to_end(&mut buf);
        // Read on, so a program that prints more does not wait forever.
        let _ = std::io::copy(&mut r, &mut std::io::sink());
        String::from_utf8_lossy(&buf).into_owned()
    })
}

pub fn kill_group(pid: u32) {
    #[cfg(unix)]
    if let Ok(pgid) = libc::pid_t::try_from(pid) {
        if pgid > 1 {
            // SAFETY: plain syscall on a process group created here (`process_group(0)`).
            unsafe { libc::killpg(pgid, libc::SIGKILL) };
        }
    }
    #[cfg(windows)]
    {
        let _ = Command::new("taskkill").args(["/PID", &pid.to_string(), "/T", "/F"]).status();
    }
}

/// The last `max` bytes, from the start of a line.
pub fn tail(s: &str, max: usize) -> &str {
    if s.len() <= max {
        return s;
    }
    let mut at = s.len() - max;
    while !s.is_char_boundary(at) {
        at += 1;
    }
    s[at..].split_once('\n').map_or(&s[at..], |(_, rest)| rest)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn sh(script: &str) -> Command {
        let mut c = Command::new("/bin/sh");
        c.args(["-c", script]);
        c
    }

    #[test]
    fn gives_both_outputs_and_the_code() {
        let o = run(sh("cat; echo bad >&2; exit 3"), Some("hi".into()), Duration::from_secs(5), |_| ()).unwrap();
        assert_eq!((o.code, o.stdout.as_str(), o.stderr.as_str()), (Some(3), "hi", "bad\n"));
    }

    #[test]
    fn stops_what_takes_too_long_and_what_is_left_behind() {
        let began = Instant::now();
        assert!(run(sh("sleep 20"), None, Duration::from_millis(200), |_| ()).is_err());
        run(sh("sleep 20 & echo ok"), None, Duration::from_secs(5), |_| ()).unwrap();
        assert!(began.elapsed() < Duration::from_secs(4));
    }

    #[test]
    fn tail_starts_at_a_line() {
        assert_eq!(tail("one\ntwo\nthree", 8), "three");
        assert_eq!(tail("abc", 8), "abc");
    }
}

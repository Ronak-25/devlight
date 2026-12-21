//! Runtime detection (ARCHITECTURE.md §5.2). Runs only on request (the Runtimes panel), never at
//! startup. Each tool is resolved on the login-shell PATH and asked for its version with a 3 s
//! timeout, all in parallel. Versions are cached in SQLite by (path, mtime).

use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::filesystem::{mtime_ms, path_string};
use crate::shell_env::{which, LoginPath};
use crate::workspace::db::Database;

pub const VERSION_TIMEOUT: Duration = Duration::from_secs(3);

pub struct Tool {
    pub id: &'static str,
    pub name: &'static str,
    pub args: &'static [&'static str],
    /// macOS ships a stub in /usr/bin that opens an install dialog when run without the
    /// Command Line Tools (or a JDK). We check for those first instead of running the stub.
    stub: Stub,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Stub {
    None,
    XcodeTools,
    Jdk,
}

const fn t(
    id: &'static str,
    name: &'static str,
    args: &'static [&'static str],
    stub: Stub,
) -> Tool {
    Tool {
        id,
        name,
        args,
        stub,
    }
}

const V: &[&str] = &["--version"];

pub const TOOLS: &[Tool] = &[
    t("node", "Node.js", V, Stub::None),
    t("npm", "npm", V, Stub::None),
    t("pnpm", "pnpm", V, Stub::None),
    t("yarn", "Yarn", V, Stub::None),
    t("bun", "Bun", V, Stub::None),
    t("python3", "Python 3", V, Stub::XcodeTools),
    t("python", "Python", V, Stub::None),
    t("pip3", "pip", V, Stub::XcodeTools),
    t("java", "Java", &["-version"], Stub::Jdk),
    t("javac", "javac", &["-version"], Stub::Jdk),
    t("mvn", "Maven", V, Stub::None),
    t("gradle", "Gradle", V, Stub::None),
    t("go", "Go", &["version"], Stub::None),
    t("cargo", "Cargo", V, Stub::None),
    t("rustc", "rustc", V, Stub::None),
    t("gcc", "GCC", V, Stub::XcodeTools),
    t("g++", "G++", V, Stub::XcodeTools),
    t("clang", "Clang", V, Stub::XcodeTools),
    t("clang++", "Clang++", V, Stub::XcodeTools),
    t("make", "Make", V, Stub::XcodeTools),
    t("php", "PHP", V, Stub::None),
    t("composer", "Composer", V, Stub::None),
    t("ruby", "Ruby", V, Stub::None),
    t("gem", "RubyGems", V, Stub::None),
    t("dotnet", ".NET", V, Stub::None),
    t("docker", "Docker", V, Stub::None),
    t("psql", "PostgreSQL client", V, Stub::None),
    t("mysql", "MySQL client", V, Stub::None),
    t("mongosh", "MongoDB Shell", V, Stub::None),
    t("sqlite3", "SQLite", V, Stub::None),
    t("git", "Git", V, Stub::XcodeTools),
];

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Found,
    Missing,
    Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInfo {
    pub id: &'static str,
    pub name: &'static str,
    pub status: Status,
    pub version: Option<String>,
    pub path: Option<String>,
    pub message: Option<String>,
    pub cached: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeReport {
    pub path: String,
    pub from_login_shell: bool,
    pub runtimes: Vec<RuntimeInfo>,
    pub elapsed_ms: u64,
}

/// Output of a finished process, or why it did not finish.
pub enum RunOutcome {
    Done {
        code: Option<i32>,
        stdout: String,
        stderr: String,
    },
    TimedOut,
    Failed(String),
}

/// Runs `program args` with `PATH` set to the login PATH, no stdin, and a hard timeout.
pub fn run_with_timeout(
    program: &Path,
    args: &[&str],
    path_env: &str,
    timeout: Duration,
) -> RunOutcome {
    let mut child = match Command::new(program)
        .args(args)
        .env("PATH", path_env)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
    {
        Ok(c) => c,
        Err(e) => return RunOutcome::Failed(e.to_string()),
    };
    let pipe = |r: Option<Box<dyn Read + Send>>| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            if let Some(mut r) = r {
                let _ = r.by_ref().take(64 * 1024).read_to_end(&mut buf);
            }
            String::from_utf8_lossy(&buf).into_owned()
        })
    };
    let out = pipe(
        child
            .stdout
            .take()
            .map(|s| Box::new(s) as Box<dyn Read + Send>),
    );
    let err = pipe(
        child
            .stderr
            .take()
            .map(|s| Box::new(s) as Box<dyn Read + Send>),
    );
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(15)),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return RunOutcome::TimedOut;
            }
            Err(e) => return RunOutcome::Failed(e.to_string()),
        }
    };
    RunOutcome::Done {
        code: status.code(),
        stdout: out.join().unwrap_or_default(),
        stderr: err.join().unwrap_or_default(),
    }
}

/// First meaningful line of a version banner (some tools print to stderr, e.g. `java -version`).
pub fn version_line(stdout: &str, stderr: &str) -> Option<String> {
    stdout
        .lines()
        .chain(stderr.lines())
        .map(str::trim)
        .find(|l| !l.is_empty() && !l.starts_with("Picked up ") && !l.starts_with("WARNING"))
        .map(|l| l.chars().take(200).collect())
}

struct Env {
    xcode_tools_missing: bool,
    jdk_missing: bool,
}

fn probe_env(path_env: &str) -> Env {
    if !cfg!(target_os = "macos") {
        return Env {
            xcode_tools_missing: false,
            jdk_missing: false,
        };
    }
    let fails = |prog: &str, args: &[&str]| {
        !matches!(
            run_with_timeout(Path::new(prog), args, path_env, VERSION_TIMEOUT),
            RunOutcome::Done { code: Some(0), .. }
        )
    };
    Env {
        xcode_tools_missing: fails("/usr/bin/xcode-select", &["-p"]),
        jdk_missing: fails("/usr/libexec/java_home", &[]),
    }
}

fn detect_one(tool: &Tool, login: &LoginPath, env: &Env, cached: Option<String>) -> RuntimeInfo {
    let mut info = RuntimeInfo {
        id: tool.id,
        name: tool.name,
        status: Status::Missing,
        version: None,
        path: None,
        message: None,
        cached: false,
    };
    let Some(bin) = which(tool.id, &login.path) else {
        info.message = Some(format!("`{}` was not found on PATH", tool.id));
        return info;
    };
    info.path = path_string(&bin).ok();
    let in_usr_bin = bin.starts_with("/usr/bin");
    if in_usr_bin && tool.stub == Stub::XcodeTools && env.xcode_tools_missing {
        info.message = Some(
            "macOS placeholder: install the Command Line Tools (xcode-select --install)".into(),
        );
        return info;
    }
    if in_usr_bin && tool.stub == Stub::Jdk && env.jdk_missing {
        info.message = Some("macOS placeholder: no JDK is installed".into());
        return info;
    }
    if let Some(v) = cached {
        info.status = Status::Found;
        info.version = Some(v);
        info.cached = true;
        return info;
    }
    match run_with_timeout(&bin, tool.args, &login.path, VERSION_TIMEOUT) {
        RunOutcome::Done {
            code: Some(0),
            stdout,
            stderr,
        } => match version_line(&stdout, &stderr) {
            Some(v) => {
                info.status = Status::Found;
                info.version = Some(v);
            }
            None => {
                info.status = Status::Error;
                info.message = Some("printed no version".into());
            }
        },
        RunOutcome::Done {
            code,
            stdout,
            stderr,
        } => {
            info.status = Status::Error;
            let detail = version_line(&stdout, &stderr).unwrap_or_default();
            info.message = Some(
                format!(
                    "`{} {}` exited with {} {detail}",
                    tool.id,
                    tool.args.join(" "),
                    code.map_or("a signal".into(), |c| format!("code {c}"))
                )
                .trim()
                .to_string(),
            );
        }
        RunOutcome::TimedOut => {
            info.status = Status::Error;
            info.message = Some(format!(
                "`{} {}` did not answer within {} s",
                tool.id,
                tool.args.join(" "),
                VERSION_TIMEOUT.as_secs()
            ));
        }
        RunOutcome::Failed(e) => {
            info.status = Status::Error;
            info.message = Some(format!("could not run: {e}"));
        }
    }
    info
}

/// Detects every known tool in parallel. Cache reads and writes go through `db`.
pub fn detect_all(login: &LoginPath, db: impl Fn(&dyn Fn(&Database))) -> RuntimeReport {
    let started = Instant::now();
    let env = probe_env(&login.path);

    // Cache lookups first (cheap), then run the misses in parallel.
    let keyed: Vec<Option<(String, i64)>> = TOOLS
        .iter()
        .map(|tool| {
            let bin = which(tool.id, &login.path)?;
            let meta = std::fs::metadata(&bin).ok()?;
            Some((path_string(&bin).ok()?, mtime_ms(&meta)))
        })
        .collect();
    let cached: Vec<Option<String>> = keyed
        .iter()
        .map(|key| {
            key.as_ref()
                .and_then(|(path, mtime)| cached_lookup(&db, path, *mtime))
        })
        .collect();

    let runtimes: Vec<RuntimeInfo> = std::thread::scope(|scope| {
        let handles: Vec<_> = TOOLS
            .iter()
            .zip(cached)
            .map(|(tool, hit)| {
                let env = &env;
                scope.spawn(move || detect_one(tool, login, env, hit))
            })
            .collect();
        handles
            .into_iter()
            .zip(TOOLS)
            .map(|(h, tool)| h.join().unwrap_or_else(|_| panicked(tool)))
            .collect()
    });

    for (info, key) in runtimes.iter().zip(&keyed) {
        if let (Status::Found, false, Some(v), Some((path, mtime))) =
            (&info.status, info.cached, &info.version, key)
        {
            db(&|d: &Database| {
                let _ = d.runtime_store(path, *mtime, v);
            });
        }
    }

    RuntimeReport {
        path: login.path.clone(),
        from_login_shell: login.from_login_shell,
        runtimes,
        elapsed_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
    }
}

fn cached_lookup(db: &impl Fn(&dyn Fn(&Database)), path: &str, mtime: i64) -> Option<String> {
    let cell = std::cell::RefCell::new(None);
    db(&|d: &Database| {
        *cell.borrow_mut() = d.runtime_cached(path, mtime).ok().flatten();
    });
    cell.into_inner()
}

fn panicked(tool: &'static Tool) -> RuntimeInfo {
    RuntimeInfo {
        id: tool.id,
        name: tool.name,
        status: Status::Error,
        version: None,
        path: None,
        message: Some("detection failed".into()),
        cached: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_line_prefers_stdout_and_skips_noise() {
        assert_eq!(version_line("v22.1.0\n", "").as_deref(), Some("v22.1.0"));
        assert_eq!(
            version_line(
                "",
                "Picked up JAVA_TOOL_OPTIONS: -Xmx1g\nopenjdk version \"21\"\n"
            )
            .as_deref(),
            Some("openjdk version \"21\"")
        );
        assert_eq!(version_line("\n  \n", ""), None);
    }

    #[cfg(unix)]
    #[test]
    fn run_with_timeout_kills_slow_processes() {
        let started = Instant::now();
        let r = run_with_timeout(
            Path::new("/bin/sleep"),
            &["5"],
            "/bin:/usr/bin",
            Duration::from_millis(200),
        );
        assert!(matches!(r, RunOutcome::TimedOut));
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[cfg(unix)]
    #[test]
    fn detects_tools_and_caches_versions() {
        let db = std::sync::Mutex::new(Database::open_in_memory().unwrap());
        let with_db = |f: &dyn Fn(&Database)| f(&db.lock().unwrap());
        let login = LoginPath {
            path: "/usr/bin:/bin".into(),
            from_login_shell: false,
        };
        let first = detect_all(&login, with_db);
        assert_eq!(first.runtimes.len(), TOOLS.len());
        let missing = first.runtimes.iter().find(|r| r.id == "mongosh").unwrap();
        // /usr/bin and /bin never contain mongosh on a dev machine.
        assert_eq!(missing.status, Status::Missing);
        let found: Vec<_> = first
            .runtimes
            .iter()
            .filter(|r| r.status == Status::Found)
            .collect();
        if let Some(r) = found.first() {
            let second = detect_all(&login, with_db);
            let again = second.runtimes.iter().find(|x| x.id == r.id).unwrap();
            assert!(again.cached, "{} should come from the cache", r.id);
            assert_eq!(again.version, r.version);
        }
    }
}

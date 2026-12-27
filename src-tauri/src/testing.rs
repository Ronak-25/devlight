//! Runs a file's tests, or one of them, with the project's own test runner. Which program runs is
//! decided here from the files on disk; the page only says which file and which test.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::proc;
use crate::shell_env::which;

const TIMEOUT: Duration = Duration::from_secs(10 * 60);
const MAX_SHOWN: usize = 400 * 1024;

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Runner {
    Vitest,
    Jest,
    Node,
    Pytest,
    Cargo,
    Go,
}

#[derive(Debug)]
pub struct Plan {
    pub runner: Runner,
    pub program: PathBuf,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    /// Where it writes its report, when it does.
    pub report: Option<PathBuf>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub runner: Runner,
    /// As it would be typed.
    pub command: String,
    pub cwd: String,
    pub code: Option<i32>,
    /// What the runner wrote for programs to read.
    pub report: Option<String>,
    pub output: String,
}

fn up<'a>(file: &'a Path, root: &'a Path) -> impl Iterator<Item = &'a Path> {
    file.ancestors().skip(1).take_while(move |d| d.starts_with(root))
}

fn escape(name: &str) -> String {
    let mut out = String::new();
    for c in name.chars() {
        if r"\.+*?()|[]{}^$/".contains(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// The project's own Python, else the one on the PATH.
pub fn python(file: &Path, root: &Path, path_env: &str) -> AppResult<PathBuf> {
    up(file, root)
        .flat_map(|d| [".venv/bin/python", "venv/bin/python"].map(|p| d.join(p)))
        .find(|p| p.is_file())
        .or_else(|| which("python3", path_env))
        .ok_or_else(|| AppError::NotFound("Python (python3 on the PATH)".into()))
}

/// `name`: the test's full name, with the names of the groups it is in; `group`: it is a group.
pub fn plan(file: &Path, root: &Path, name: Option<&str>, group: bool, path_env: &str, report: &Path) -> AppResult<Plan> {
    let ext = file.extension().and_then(|e| e.to_str()).unwrap_or("");
    let file_s = file.to_string_lossy().into_owned();
    let tool = |n: &str| which(n, path_env).ok_or_else(|| AppError::NotFound(format!("`{n}` on the PATH")));
    let pattern = name.map(|n| format!("^{}{}", escape(n), if group { "" } else { "$" }));
    match ext {
        "ts" | "tsx" | "js" | "jsx" | "mts" | "cts" | "mjs" | "cjs" => {
            for dir in up(file, root) {
                for (bin, runner) in [("vitest", Runner::Vitest), ("jest", Runner::Jest)] {
                    let program = dir.join("node_modules/.bin").join(bin);
                    if !program.is_file() {
                        continue;
                    }
                    let out = format!("--outputFile={}", report.display());
                    let mut args: Vec<String> = match runner {
                        Runner::Vitest => vec!["run".into(), file_s.clone(), "--reporter=json".into(), "--reporter=default".into(), format!("--outputFile.json={}", report.display())],
                        _ => vec!["--json".into(), out, "--runTestsByPath".into(), file_s.clone()],
                    };
                    if let Some(p) = pattern {
                        args.push(format!("--testNamePattern={p}"));
                    }
                    return Ok(Plan { runner, program, args, cwd: dir.into(), report: Some(report.into()) });
                }
            }
            if !std::fs::read_to_string(file).is_ok_and(|t| t.contains("node:test")) {
                return Err(AppError::Unsupported("No test runner found. DevLite runs tests with the project's Vitest or Jest (run npm install first), or Node's own node:test.".into()));
            }
            let mut args = vec!["--test".to_owned(), "--test-reporter=tap".into()];
            args.extend(pattern.map(|p| format!("--test-name-pattern={p}")));
            args.push(file_s);
            let cwd = up(file, root).find(|d| d.join("package.json").is_file()).unwrap_or(root).into();
            Ok(Plan { runner: Runner::Node, program: tool("node")?, args, cwd, report: None })
        }
        "py" => {
            let cwd: PathBuf = up(file, root)
                .find(|d| ["pyproject.toml", "pytest.ini", "setup.cfg", "setup.py", "tox.ini"].iter().any(|f| d.join(f).is_file()))
                .unwrap_or(root)
                .into();
            let id = name.map_or(file_s.clone(), |n| format!("{file_s}::{}", n.replace(' ', "::")));
            let args = ["-m", "pytest", "-v", "--tb=short", "--color=no"].map(str::to_owned).into_iter().chain([id]).collect();
            Ok(Plan { runner: Runner::Pytest, program: python(file, root, path_env)?, args, cwd, report: None })
        }
        "rs" => {
            let cwd = up(file, root)
                .find(|d| d.join("Cargo.toml").is_file())
                .ok_or_else(|| AppError::NotFound("Cargo.toml in the project".into()))?;
            let mut args = vec!["test".to_owned(), "--no-fail-fast".into()];
            args.extend(rust_filter(file, cwd, name));
            Ok(Plan { runner: Runner::Cargo, program: tool("cargo")?, args, cwd: cwd.into(), report: None })
        }
        "go" => {
            let mut args = vec!["test".to_owned(), "-json".into()];
            args.extend(name.map(|n| format!("-run=^{}$", escape(n))));
            args.push(".".into());
            let cwd = file.parent().unwrap_or(root).into();
            Ok(Plan { runner: Runner::Go, program: tool("go")?, args, cwd, report: None })
        }
        _ => Err(AppError::Unsupported("DevLite does not know how to run tests in this kind of file.".into())),
    }
}

/// `src/a/b.rs` holds the tests of `a::b`; `tests/x.rs` is a program of its own.
fn rust_filter(file: &Path, krate: &Path, name: Option<&str>) -> Vec<String> {
    let rel = file.strip_prefix(krate).unwrap_or(file).with_extension("");
    let parts: Vec<String> = rel.iter().map(|p| p.to_string_lossy().into_owned()).collect();
    let mut out = Vec::new();
    if parts.len() == 2 && parts[0] == "tests" {
        out.extend(["--test".to_owned(), parts[1].clone()]);
        out.extend(name.map(str::to_owned));
        return out;
    }
    if let Some(n) = name {
        out.push(n.to_owned());
    } else if parts.first().is_some_and(|p| p == "src") {
        let module: Vec<&str> = parts[1..].iter().map(String::as_str).filter(|p| !matches!(*p, "mod" | "lib" | "main")).collect();
        if !module.is_empty() {
            out.push(format!("{}::", module.join("::")));
        }
    }
    out
}

pub fn run(plan: &Plan, path_env: &str, started: impl FnOnce(u32)) -> AppResult<Report> {
    let mut cmd = Command::new(&plan.program);
    cmd.args(&plan.args)
        .current_dir(&plan.cwd)
        .env("PATH", path_env)
        .env("NO_COLOR", "1")
        .env("CI", "1")
        .env_remove("FORCE_COLOR");
    let out = proc::run(cmd, None, TIMEOUT, started)?;
    let report = plan.report.as_ref().and_then(|p| {
        let text = std::fs::read_to_string(p).ok();
        let _ = std::fs::remove_file(p);
        text
    });
    // The reader of these needs every line; what is only shown is cut.
    let both = if out.stderr.is_empty() { out.stdout } else { format!("{}\n{}", out.stdout, out.stderr) };
    let name = plan.program.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let shown = plan.args.iter().filter(|a| !a.starts_with("--outputFile")).map(|a| crate::tasks::sh_quote(a)).collect::<Vec<_>>().join(" ");
    Ok(Report {
        runner: plan.runner,
        command: format!("{name} {shown}"),
        cwd: plan.cwd.to_string_lossy().into_owned(),
        code: out.code,
        report,
        output: proc::tail(&both, MAX_SHOWN).to_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_the_nearest_runner() {
        let d = tempfile::tempdir().unwrap();
        let w = d.path();
        let bin = w.join("web/node_modules/.bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join("vitest"), "").unwrap();
        let p = plan(&w.join("web/src/a.test.ts"), w, Some("adds (1+1)"), false, "", Path::new("/r.json")).unwrap();
        assert_eq!((p.runner, p.cwd.as_path()), (Runner::Vitest, w.join("web").as_path()));
        assert_eq!(p.args.last().unwrap(), r"--testNamePattern=^adds \(1\+1\)$");
        let e = plan(&w.join("a.test.ts"), w, None, false, "", Path::new("/r.json")).unwrap_err();
        assert!(e.to_string().contains("No test runner"));
        assert!(plan(&w.join("a.txt"), w, None, false, "", Path::new("/r")).is_err());
    }

    #[test]
    fn rust_tests_are_found_by_module() {
        let f = |p: &str, n: Option<&str>| rust_filter(&Path::new("/c").join(p), Path::new("/c"), n);
        assert_eq!(f("src/git/parse.rs", None), ["git::parse::"]);
        assert_eq!(f("src/git/mod.rs", None), ["git::"]);
        assert!(f("src/lib.rs", None).is_empty());
        assert_eq!(f("src/a.rs", Some("adds")), ["adds"]);
        assert_eq!(f("tests/api.rs", Some("adds")), ["--test", "api", "adds"]);
    }

    #[test]
    fn runs_nodes_own_tests() {
        let Some(node) = which("node", &crate::shell_env::login_path().path) else { return };
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("a.test.mjs");
        std::fs::write(&f, "import test from 'node:test';\nimport assert from 'node:assert';\ntest('ok one', () => {});\ntest('bad', () => { assert.equal(1, 2); });\n").unwrap();
        let env = format!("{}:/bin:/usr/bin", node.parent().unwrap().display());
        let r = run(&plan(&f, d.path(), None, false, &env, Path::new("/none")).unwrap(), &env, |_| ()).unwrap();
        assert_eq!(r.code, Some(1), "{}", r.output);
        assert!(r.output.contains("ok 1 - ok one") && r.output.contains("not ok 2 - bad"), "{}", r.output);
    }
}

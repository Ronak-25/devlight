//! On-demand project checks with the project's own tools (ARCHITECTURE.md §3.4): ESLint, tsc and
//! Prettier from `node_modules/.bin` of the nearest package. Each runs only after an explicit user
//! action (a button or "Format Document"); nothing runs on save, open or a timer.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use super::blocking;
use crate::error::{AppError, AppResult};
use crate::shell_env;
use crate::state::AppState;

const CHECK_TIMEOUT: Duration = Duration::from_secs(180);
const FORMAT_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_OUTPUT: u64 = 32 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CheckDiagnostic {
    pub path: String,
    /// 1-based.
    pub line: u32,
    pub column: u32,
    pub end_line: Option<u32>,
    pub end_column: Option<u32>,
    pub severity: &'static str,
    pub message: String,
    pub code: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckResult {
    pub tool: &'static str,
    pub root: String,
    pub diagnostics: Vec<CheckDiagnostic>,
    pub exit_code: Option<i32>,
    pub elapsed_ms: u64,
    /// Non-JSON output or a crash message, trimmed (shown when there are no diagnostics).
    pub output: String,
}

struct Output {
    code: Option<i32>,
    stdout: String,
    stderr: String,
}

fn run(
    program: &Path,
    args: &[&str],
    cwd: &Path,
    stdin: Option<&str>,
    timeout: Duration,
) -> AppResult<Output> {
    let mut child = Command::new(program)
        .args(args)
        .current_dir(cwd)
        .env("PATH", &shell_env::login_path().path)
        .stdin(if stdin.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    if let (Some(text), Some(mut w)) = (stdin, child.stdin.take()) {
        let text = text.to_owned();
        std::thread::spawn(move || {
            let _ = w.write_all(text.as_bytes());
        });
    }
    let drain = |r: Option<Box<dyn Read + Send>>| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            if let Some(r) = r {
                let _ = r.take(MAX_OUTPUT).read_to_end(&mut buf);
            }
            String::from_utf8_lossy(&buf).into_owned()
        })
    };
    let out = drain(
        child
            .stdout
            .take()
            .map(|s| Box::new(s) as Box<dyn Read + Send>),
    );
    let err = drain(
        child
            .stderr
            .take()
            .map(|s| Box::new(s) as Box<dyn Read + Send>),
    );
    let deadline = Instant::now() + timeout;
    let status = loop {
        if let Some(s) = child.try_wait()? {
            break s;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(AppError::Unsupported(format!(
                "{} did not finish within {} s",
                program.display(),
                timeout.as_secs()
            )));
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    Ok(Output {
        code: status.code(),
        stdout: out.join().unwrap_or_default(),
        stderr: err.join().unwrap_or_default(),
    })
}

/// Nearest folder with `node_modules/.bin/<tool>`, from the file's folder up to the workspace root.
fn find_tool(start: &Path, ws_root: &Path, tool: &str) -> Option<(PathBuf, PathBuf)> {
    let mut dir = if start.is_dir() {
        Some(start)
    } else {
        start.parent()
    };
    while let Some(d) = dir {
        if !d.starts_with(ws_root) {
            break;
        }
        let bin = d.join("node_modules/.bin").join(tool);
        if bin.is_file() {
            return Some((d.to_path_buf(), bin));
        }
        dir = d.parent();
    }
    None
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EslintFile {
    file_path: String,
    messages: Vec<EslintMessage>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EslintMessage {
    line: Option<u32>,
    column: Option<u32>,
    end_line: Option<u32>,
    end_column: Option<u32>,
    severity: u8,
    message: String,
    rule_id: Option<String>,
}

pub fn parse_eslint(json: &str) -> Option<Vec<CheckDiagnostic>> {
    let files: Vec<EslintFile> = serde_json::from_str(json.trim()).ok()?;
    Some(
        files
            .into_iter()
            .flat_map(|f| {
                let path = f.file_path;
                f.messages.into_iter().map(move |m| CheckDiagnostic {
                    path: path.clone(),
                    line: m.line.unwrap_or(1),
                    column: m.column.unwrap_or(1),
                    end_line: m.end_line,
                    end_column: m.end_column,
                    severity: if m.severity >= 2 { "error" } else { "warning" },
                    message: m.message,
                    code: m.rule_id,
                })
            })
            .collect(),
    )
}

/// `src/a.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.`
/// Continuation lines (indented) are appended to the previous message.
pub fn parse_tsc(out: &str, cwd: &Path) -> Vec<CheckDiagnostic> {
    let mut diags: Vec<CheckDiagnostic> = Vec::new();
    for line in out.lines() {
        if line.starts_with(' ') {
            if let Some(last) = diags.last_mut() {
                last.message.push('\n');
                last.message.push_str(line.trim());
            }
            continue;
        }
        let Some((loc, rest)) = line.split_once("): ") else {
            continue;
        };
        let Some((file, pos)) = loc.rsplit_once('(') else {
            continue;
        };
        let mut nums = pos.split(',').filter_map(|n| n.trim().parse::<u32>().ok());
        let (Some(l), Some(c)) = (nums.next(), nums.next()) else {
            continue;
        };
        let (severity, rest) = if let Some(r) = rest.strip_prefix("error ") {
            ("error", r)
        } else if let Some(r) = rest.strip_prefix("warning ") {
            ("warning", r)
        } else {
            continue;
        };
        let (code, message) = rest
            .split_once(": ")
            .map_or((None, rest), |(c, m)| (Some(c.to_string()), m));
        diags.push(CheckDiagnostic {
            path: cwd.join(file).to_string_lossy().into_owned(),
            line: l,
            column: c,
            end_line: None,
            end_column: None,
            severity,
            message: message.to_string(),
            code,
        });
    }
    diags
}

fn guarded(app: &AppHandle, path: Option<&str>) -> AppResult<(PathBuf, PathBuf)> {
    let state = app.state::<AppState>();
    let roots = state.roots()?;
    let ws = roots.primary()?.to_path_buf();
    let start = match path {
        Some(p) => roots.resolve_existing(Path::new(p))?,
        None => ws.clone(),
    };
    Ok((ws, start))
}

/// Runs `eslint` (on `path`, or the whole package) or `tsc --noEmit` (whole project).
#[tauri::command]
pub async fn check_run(
    tool: String,
    path: Option<String>,
    app: AppHandle,
) -> AppResult<CheckResult> {
    blocking(move || {
        let (ws, start) = guarded(&app, path.as_deref())?;
        run_check(&tool, &ws, &start)
    })
    .await
}

/// `start` must already be validated to lie inside `ws`.
pub fn run_check(tool: &str, ws: &Path, start: &Path) -> AppResult<CheckResult> {
    let started = Instant::now();
    let (tool, root, out, diagnostics) = match tool {
        "eslint" => {
            let (root, bin) = find_tool(start, ws, "eslint").ok_or_else(|| {
                AppError::NotFound("a project-local ESLint (node_modules/.bin/eslint)".into())
            })?;
            let target = if start.is_file() {
                start.to_string_lossy().into_owned()
            } else {
                ".".into()
            };
            let out = run(
                &bin,
                &["--format", "json", "--no-color", &target],
                &root,
                None,
                CHECK_TIMEOUT,
            )?;
            let diags = parse_eslint(&out.stdout).unwrap_or_default();
            ("eslint", root, out, diags)
        }
        "tsc" => {
            let (root, bin) = find_tool(start, ws, "tsc").ok_or_else(|| {
                AppError::NotFound("a project-local TypeScript (node_modules/.bin/tsc)".into())
            })?;
            let out = run(
                &bin,
                &["--noEmit", "--pretty", "false"],
                &root,
                None,
                CHECK_TIMEOUT,
            )?;
            let diags = parse_tsc(&out.stdout, &root);
            ("tsc", root, out, diags)
        }
        other => return Err(AppError::Unsupported(format!("unknown check \"{other}\""))),
    };
    let output = if diagnostics.is_empty() {
        let mut s = format!("{}\n{}", out.stdout.trim(), out.stderr.trim());
        truncate_chars(&mut s, 4000);
        s.trim().to_string()
    } else {
        String::new()
    };
    Ok(CheckResult {
        tool,
        root: root.to_string_lossy().into_owned(),
        diagnostics,
        exit_code: out.code,
        elapsed_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
        output,
    })
}

fn truncate_chars(s: &mut String, max: usize) {
    if s.len() > max {
        let mut cut = max;
        while !s.is_char_boundary(cut) {
            cut -= 1;
        }
        s.truncate(cut);
    }
}

/// Formats `text` with the project's Prettier. `None` when the project has no Prettier (the
/// frontend then asks the language server).
#[tauri::command]
pub async fn format_prettier(
    path: String,
    text: String,
    app: AppHandle,
) -> AppResult<Option<String>> {
    blocking(move || {
        let (ws, file) = guarded(&app, Some(&path))?;
        prettier(&ws, &file, &text)
    })
    .await
}

pub fn prettier(ws: &Path, file: &Path, text: &str) -> AppResult<Option<String>> {
    let Some((root, bin)) = find_tool(file, ws, "prettier") else {
        return Ok(None);
    };
    let file_arg = file.to_string_lossy().into_owned();
    let out = run(
        &bin,
        &["--stdin-filepath", &file_arg],
        &root,
        Some(text),
        FORMAT_TIMEOUT,
    )?;
    if out.code == Some(0) {
        Ok(Some(out.stdout))
    } else {
        let mut msg = out.stderr.trim().to_string();
        truncate_chars(&mut msg, 2000);
        Err(AppError::Unsupported(format!("Prettier failed: {msg}")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn eslint_json() {
        let json = r#"[{"filePath":"/ws/a.js","messages":[
            {"ruleId":"no-unused-vars","severity":2,"message":"'x' is defined but never used.","line":1,"column":7,"endLine":1,"endColumn":8},
            {"ruleId":null,"severity":1,"message":"Parsing warning","line":3,"column":1}]},
            {"filePath":"/ws/b.js","messages":[]}]"#;
        let d = parse_eslint(json).unwrap();
        assert_eq!(d.len(), 2);
        assert_eq!(d[0].severity, "error");
        assert_eq!(d[0].code.as_deref(), Some("no-unused-vars"));
        assert_eq!((d[0].end_line, d[0].end_column), (Some(1), Some(8)));
        assert_eq!(d[1].severity, "warning");
        assert!(parse_eslint("Oops, config error").is_none());
    }

    #[test]
    fn tsc_output() {
        let out = "src/a.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.\n\
                   src/b.ts(10,1): error TS2345: Argument of type 'X' is not assignable.\n  Property 'y' is missing.\n\
                   Found 2 errors.\n";
        let d = parse_tsc(out, Path::new("/ws"));
        assert_eq!(d.len(), 2);
        assert_eq!(d[0].path, "/ws/src/a.ts");
        assert_eq!((d[0].line, d[0].column), (3, 7));
        assert_eq!(d[0].code.as_deref(), Some("TS2322"));
        assert!(d[1].message.ends_with("Property 'y' is missing."));
    }

    #[test]
    fn finds_nearest_tool_inside_workspace() {
        let dir = tempfile::tempdir().unwrap();
        let ws = dir.path().join("ws");
        std::fs::create_dir_all(ws.join("pkg/node_modules/.bin")).unwrap();
        std::fs::create_dir_all(ws.join("pkg/src")).unwrap();
        std::fs::write(ws.join("pkg/node_modules/.bin/eslint"), "").unwrap();
        std::fs::write(ws.join("pkg/src/a.js"), "").unwrap();
        let (root, _) = find_tool(&ws.join("pkg/src/a.js"), &ws, "eslint").unwrap();
        assert_eq!(root, ws.join("pkg"));
        assert!(find_tool(&ws, &ws, "eslint").is_none());
    }
}

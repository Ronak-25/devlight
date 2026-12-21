//! Run tasks (ARCHITECTURE.md §5.3).
//!
//! Tasks are detected from project files (package.json scripts, Cargo.toml, go.mod, Makefile),
//! from the active file's type, and from the user's `.devlite/tasks.json`. The frontend only ever
//! sends a task *id*; the command line is rebuilt here from the files on disk, then typed into a
//! new terminal so the user sees exactly what runs. Nothing runs without a click.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

const USER_TASKS_FILE: &str = ".devlite/tasks.json";
const USER_TASKS_MAX_BYTES: u64 = 64 * 1024;
const MAX_USER_TASKS: usize = 100;
const MAX_PACKAGE_JSON_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub label: String,
    /// The exact command line that will be typed into the terminal.
    pub command: String,
    pub source: &'static str,
}

/// Quotes one argument for POSIX shells (zsh, bash, sh). Plain words are left as they are.
pub fn sh_quote(arg: &str) -> String {
    let plain = !arg.is_empty()
        && arg
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "_-./:@%+=,".contains(c));
    if plain {
        arg.to_string()
    } else {
        format!("'{}'", arg.replace('\'', r"'\''"))
    }
}

fn task(
    id: impl Into<String>,
    label: impl Into<String>,
    command: String,
    source: &'static str,
) -> Task {
    Task {
        id: id.into(),
        label: label.into(),
        command,
        source,
    }
}

fn package_runner(root: &Path) -> &'static str {
    if root.join("pnpm-lock.yaml").is_file() {
        "pnpm run"
    } else if root.join("yarn.lock").is_file() {
        "yarn run"
    } else if root.join("bun.lockb").is_file() || root.join("bun.lock").is_file() {
        "bun run"
    } else {
        "npm run"
    }
}

fn read_limited(path: &Path, max: u64) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > max {
        return None;
    }
    std::fs::read_to_string(path).ok()
}

fn project_tasks(root: &Path) -> Vec<Task> {
    let mut out = Vec::new();
    if let Some(text) = read_limited(&root.join("package.json"), MAX_PACKAGE_JSON_BYTES) {
        if let Ok(json) = serde_json::from_str::<serde_json::Value>(&text) {
            if let Some(scripts) = json.get("scripts").and_then(|s| s.as_object()) {
                let runner = package_runner(root);
                for name in scripts.keys().take(200) {
                    out.push(task(
                        format!("npm:{name}"),
                        name.clone(),
                        format!("{runner} {}", sh_quote(name)),
                        "package.json",
                    ));
                }
            }
        }
    }
    if root.join("Cargo.toml").is_file() {
        for sub in ["run", "build", "test"] {
            out.push(task(
                format!("cargo:{sub}"),
                format!("cargo {sub}"),
                format!("cargo {sub}"),
                "Cargo.toml",
            ));
        }
    }
    if root.join("go.mod").is_file() {
        out.push(task("go:run", "go run .", "go run .".into(), "go.mod"));
        out.push(task(
            "go:test",
            "go test ./...",
            "go test ./...".into(),
            "go.mod",
        ));
    }
    if root.join("Makefile").is_file() || root.join("makefile").is_file() {
        out.push(task("make", "make", "make".into(), "Makefile"));
    }
    out
}

/// A command for running a single file, relative to the workspace root (the terminal's cwd).
fn file_task(root: &Path, file: &Path) -> Option<Task> {
    let rel = file.strip_prefix(root).ok()?;
    let rel_str = rel.to_str()?;
    let q = sh_quote(rel_str);
    let ext = file.extension()?.to_str()?.to_ascii_lowercase();
    let compiled = |compiler: &str| {
        let out = rel.with_extension("");
        let out_str = out.to_str()?;
        // "./" so a binary in the root is not looked up on PATH.
        let exe = sh_quote(&format!("./{out_str}"));
        Some(format!("{compiler} {q} -o {} && {exe}", sh_quote(out_str)))
    };
    let command = match ext.as_str() {
        "py" => format!("python3 {q}"),
        "js" | "mjs" | "cjs" => format!("node {q}"),
        "go" => format!("go run {q}"),
        "java" => format!("java {q}"),
        "c" => compiled("cc")?,
        "cpp" | "cc" | "cxx" => compiled("c++")?,
        "php" => format!("php {q}"),
        "rb" => format!("ruby {q}"),
        "sh" | "bash" => format!("bash {q}"),
        "zsh" => format!("zsh {q}"),
        "ps1" => format!("pwsh -File {q}"),
        _ => return None,
    };
    let name = file.file_name()?.to_str()?;
    Some(task(
        "file:run",
        format!("Run {name}"),
        command,
        "active file",
    ))
}

#[derive(Deserialize)]
struct UserTasksFile {
    tasks: Vec<UserTask>,
}

#[derive(Deserialize)]
struct UserTask {
    label: String,
    command: String,
}

/// `.devlite/tasks.json`: `{ "tasks": [{ "label": "...", "command": "..." }] }`.
/// Commands are shown in full before they run; multi-line or control characters are refused so
/// nothing can hide in them.
fn user_tasks(root: &Path) -> AppResult<Vec<Task>> {
    let path = root.join(USER_TASKS_FILE);
    if !path.exists() {
        return Ok(Vec::new());
    }
    let text = read_limited(&path, USER_TASKS_MAX_BYTES).ok_or_else(|| {
        AppError::Unsupported(format!(
            "{USER_TASKS_FILE} is not a readable file under 64 KB"
        ))
    })?;
    let file: UserTasksFile = serde_json::from_str(&text)
        .map_err(|e| AppError::Unsupported(format!("{USER_TASKS_FILE}: {e}")))?;
    let mut out = Vec::new();
    for (i, t) in file.tasks.into_iter().take(MAX_USER_TASKS).enumerate() {
        let label = t.label.trim();
        let command = t.command.trim();
        if label.is_empty() || command.is_empty() || label.len() > 200 || command.len() > 4000 {
            return Err(AppError::Unsupported(format!(
                "{USER_TASKS_FILE}: task {} needs a label and a command",
                i + 1
            )));
        }
        if command.chars().any(char::is_control) || label.chars().any(char::is_control) {
            return Err(AppError::Unsupported(format!(
                "{USER_TASKS_FILE}: task \"{label}\" contains a line break or control character"
            )));
        }
        out.push(task(
            format!("user:{i}"),
            label,
            command.to_string(),
            "tasks.json",
        ));
    }
    Ok(out)
}

/// All tasks for the workspace, plus "Run <file>" when `file` (already path-guarded) is runnable.
pub fn list(root: &Path, file: Option<&Path>) -> AppResult<Vec<Task>> {
    let mut out = Vec::new();
    if let Some(t) = file.and_then(|f| file_task(root, f)) {
        out.push(t);
    }
    out.extend(user_tasks(root)?);
    out.extend(project_tasks(root));
    Ok(out)
}

/// Rebuilds the task list from disk and returns the one with `id`.
pub fn resolve(root: &Path, file: Option<&Path>, id: &str) -> AppResult<Task> {
    list(root, file)?
        .into_iter()
        .find(|t| t.id == id)
        .ok_or_else(|| AppError::NotFound(format!("task {id}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn quoting() {
        assert_eq!(sh_quote("src/main.py"), "src/main.py");
        assert_eq!(sh_quote("my file.py"), "'my file.py'");
        assert_eq!(sh_quote("it's.py"), r"'it'\''s.py'");
        assert_eq!(sh_quote("$(rm -rf ~).py"), "'$(rm -rf ~).py'");
        assert_eq!(sh_quote("a;b"), "'a;b'");
        assert_eq!(sh_quote(""), "''");
    }

    #[test]
    fn detects_project_tasks() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::write(
            root.join("package.json"),
            r#"{"scripts":{"dev":"vite","build x":"tsc"}}"#,
        )
        .unwrap();
        fs::write(root.join("pnpm-lock.yaml"), "").unwrap();
        fs::write(root.join("Cargo.toml"), "").unwrap();
        fs::write(root.join("go.mod"), "").unwrap();
        let tasks = list(root, None).unwrap();
        let cmd = |id: &str| tasks.iter().find(|t| t.id == id).map(|t| t.command.clone());
        assert_eq!(cmd("npm:dev").as_deref(), Some("pnpm run dev"));
        assert_eq!(cmd("npm:build x").as_deref(), Some("pnpm run 'build x'"));
        assert_eq!(cmd("cargo:test").as_deref(), Some("cargo test"));
        assert_eq!(cmd("go:run").as_deref(), Some("go run ."));
    }

    #[test]
    fn file_tasks_quote_paths() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let t = file_task(root, &root.join("src/my app.py")).unwrap();
        assert_eq!(t.command, "python3 'src/my app.py'");
        let c = file_task(root, &root.join("hello.c")).unwrap();
        assert_eq!(c.command, "cc hello.c -o hello && ./hello");
        assert!(file_task(root, &root.join("notes.txt")).is_none());
        assert!(file_task(root, Path::new("/elsewhere/x.py")).is_none());
    }

    #[test]
    fn user_tasks_are_validated() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir(root.join(".devlite")).unwrap();
        fs::write(
            root.join(USER_TASKS_FILE),
            r#"{"tasks":[{"label":"Lint","command":"npx eslint ."}]}"#,
        )
        .unwrap();
        let t = resolve(root, None, "user:0").unwrap();
        assert_eq!(t.command, "npx eslint .");

        fs::write(
            root.join(USER_TASKS_FILE),
            r#"{"tasks":[{"label":"x","command":"echo a\nrm -rf ~"}]}"#,
        )
        .unwrap();
        assert!(list(root, None).is_err());
    }

    #[test]
    fn resolve_unknown_id_fails() {
        let dir = tempfile::tempdir().unwrap();
        assert!(resolve(dir.path(), None, "npm:nope").is_err());
    }
}

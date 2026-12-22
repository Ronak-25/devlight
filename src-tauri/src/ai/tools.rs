//! The tools Claude can use on the open project. Reading tools run at once; edits and commands
//! wait for the user's approval (see `run.rs`). Every path stays inside the project.

use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::AtomicBool;
use std::time::{Duration, Instant};

use anthropic::types::beta::messages::BetaTool;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tokio::sync::watch;

use crate::error::{AppError, AppResult};
use crate::filesystem::files::{self, LineEnding};
use crate::filesystem::path_guard::{resolve_existing, validate_file_name};
use crate::filesystem::{excludes, listing, search};

/// Most entries `list_files` returns.
const MAX_LIST: usize = 500;
/// Most text `read_file` returns; longer files are cut, with a note.
const MAX_READ_BYTES: usize = 256 * 1024;
/// Most matches `search_text` returns.
const MAX_MATCHES: usize = 200;
/// Most output a command returns, from its end.
const MAX_OUTPUT_BYTES: usize = 32 * 1024;
/// Longest a command may run.
pub const COMMAND_TIMEOUT: Duration = Duration::from_secs(120);

/// List the files and folders in a folder of the project.
#[derive(Debug, Deserialize, JsonSchema)]
pub struct ListFiles {
    /// Folder path relative to the project root; use "" for the root itself.
    pub path: String,
}

/// Read a text file of the project. Lines are numbered.
#[derive(Debug, Deserialize, JsonSchema)]
pub struct ReadFile {
    /// File path relative to the project root.
    pub path: String,
}

/// Search the text of every file in the project (ignored and generated files are skipped).
#[derive(Debug, Deserialize, JsonSchema)]
pub struct SearchText {
    /// The text to find.
    pub query: String,
    /// True when `query` is a regular expression.
    pub regex: bool,
}

/// Replace one exact passage of a file.
#[derive(Debug, Deserialize, JsonSchema)]
pub struct EditFile {
    /// File path relative to the project root.
    pub path: String,
    /// The passage to replace. It must match the file exactly, including indentation, and
    /// occur exactly once.
    pub old_text: String,
    /// The text that replaces it.
    pub new_text: String,
}

/// Create a file, or replace all of an existing file.
#[derive(Debug, Deserialize, JsonSchema)]
pub struct WriteFile {
    /// File path relative to the project root. Missing folders are created.
    pub path: String,
    /// The complete content of the file.
    pub content: String,
}

/// Run a shell command in the project root and return its output.
#[derive(Debug, Deserialize, JsonSchema)]
pub struct RunCommand {
    /// The command line, as typed in a terminal.
    pub command: String,
}

fn tool<T: JsonSchema>(name: &str, description: &str) -> BetaTool {
    BetaTool::strict_for_type::<T>(name)
        .description(description)
        .eager_input_streaming(true)
}

/// The tools for reading the project (Ask mode).
pub fn read_tools() -> Vec<BetaTool> {
    vec![
        tool::<ListFiles>("list_files", "List the files and folders in a folder of the project."),
        tool::<ReadFile>("read_file", "Read a text file of the project, with line numbers."),
        tool::<SearchText>(
            "search_text",
            "Search the text of the project's files. Returns matching lines with their paths.",
        ),
    ]
}

/// Every tool (Agent mode).
pub fn agent_tools() -> Vec<BetaTool> {
    let mut tools = read_tools();
    tools.push(tool::<EditFile>(
        "edit_file",
        "Replace one exact passage of a file. The user reviews the change before it is made.",
    ));
    tools.push(tool::<WriteFile>(
        "write_file",
        "Create a file, or replace all of a file. The user reviews it before it is written.",
    ));
    tools.push(tool::<RunCommand>(
        "run_command",
        "Run a shell command in the project root and get its output. The user approves it first. \
         Commands time out after two minutes; do not start servers or watchers.",
    ));
    tools
}

/// Whether tool `name` waits for the user.
pub fn needs_approval(name: &str) -> bool {
    matches!(name, "edit_file" | "write_file" | "run_command")
}

/// `requested` (relative to `root`, or absolute inside it) without `..`, as an absolute path
/// that may not exist yet. `root` is canonical.
pub fn project_path(root: &Path, requested: &str) -> AppResult<PathBuf> {
    let requested = requested.trim();
    let rel = Path::new(requested);
    if rel
        .components()
        .any(|c| matches!(c, Component::ParentDir | Component::Prefix(_)))
    {
        return Err(AppError::PathOutsideWorkspace);
    }
    let path = if rel.is_absolute() {
        rel.to_path_buf()
    } else {
        root.join(rel)
    };
    if !path.starts_with(root) {
        return Err(AppError::PathOutsideWorkspace);
    }
    Ok(path)
}

/// An existing path of the project, symlinks resolved, still inside it.
pub fn existing(root: &Path, requested: &str) -> AppResult<PathBuf> {
    resolve_existing(&[root.to_path_buf()], &project_path(root, requested)?)
}

/// `path` relative to `root`, with `/` separators, for showing.
pub fn relative(root: &Path, path: &Path) -> String {
    let rel = path.strip_prefix(root).unwrap_or(path);
    let s = rel.to_string_lossy().replace('\\', "/");
    if s.is_empty() {
        ".".into()
    } else {
        s
    }
}

pub fn list_files(root: &Path, input: &ListFiles) -> AppResult<String> {
    let dir = existing(root, &input.path)?;
    if !dir.is_dir() {
        return Err(AppError::InvalidPath("not a folder".into()));
    }
    let entries = listing::list_dir(&dir)?;
    let total = entries.len();
    let mut out = String::new();
    for e in entries.iter().take(MAX_LIST) {
        out.push_str(&relative(root, Path::new(&e.path)));
        if e.kind == listing::EntryKind::Dir {
            out.push('/');
        }
        out.push('\n');
    }
    if total > MAX_LIST {
        out.push_str(&format!("… and {} more\n", total - MAX_LIST));
    }
    if out.is_empty() {
        out.push_str("(empty folder)\n");
    }
    Ok(out)
}

pub fn read_file(root: &Path, input: &ReadFile) -> AppResult<String> {
    let file = existing(root, &input.path)?;
    let content = files::read_text(&file)?.content.replace("\r\n", "\n");
    let mut out = String::new();
    let mut cut = false;
    for (i, line) in content.lines().enumerate() {
        if out.len() + line.len() > MAX_READ_BYTES {
            cut = true;
            break;
        }
        out.push_str(&format!("{:>5}\t{line}\n", i + 1));
    }
    if cut {
        out.push_str("… (the file is longer; only the start is shown)\n");
    }
    if out.is_empty() {
        out.push_str("(empty file)\n");
    }
    Ok(out)
}

pub fn search_text(root: &Path, input: &SearchText, cancel: &AtomicBool) -> AppResult<String> {
    let opts = search::SearchOptions {
        query: input.query.clone(),
        case_sensitive: false,
        whole_word: false,
        regex: input.regex,
    };
    let mut lines = Vec::new();
    let mut error = None;
    let mut more = false;
    search::run(root, &opts, cancel, &mut |event| match event {
        search::SearchEvent::Matches { items } => {
            for m in items {
                if lines.len() >= MAX_MATCHES {
                    more = true;
                    break;
                }
                lines.push(format!("{}:{}: {}", m.rel_path, m.line, m.preview.trim()));
            }
        }
        search::SearchEvent::Done {
            error: e,
            truncated,
            ..
        } => {
            error = e;
            more |= truncated;
        }
    });
    if let Some(e) = error {
        return Err(AppError::InvalidPath(e));
    }
    if lines.is_empty() {
        return Ok("No matches.".into());
    }
    let mut out = lines.join("\n");
    if more {
        out.push_str(&format!("\n… only the first {MAX_MATCHES} matches are shown"));
    }
    Ok(out)
}

/// A file change Claude proposes, ready to show and to write.
#[derive(Debug, Clone)]
pub struct EditPlan {
    pub path: PathBuf,
    /// Relative to the project root, for showing.
    pub display: String,
    /// The file as it is now (`\n` line breaks), or `None` for a new file.
    pub before: Option<String>,
    /// The file as it will be (`\n` line breaks).
    pub after: String,
    pub line_ending: LineEnding,
    pub bom: bool,
    /// The file's modification time when read, so a change made meanwhile is not overwritten.
    pub mtime_ms: Option<i64>,
}

/// What the user sees before approving an edit.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditPreview {
    pub path: String,
    pub before: Option<String>,
    pub after: String,
}

impl EditPlan {
    pub fn preview(&self) -> EditPreview {
        EditPreview {
            path: self.display.clone(),
            before: self.before.clone(),
            after: self.after.clone(),
        }
    }
}

fn current(root: &Path, requested: &str) -> AppResult<(PathBuf, Option<files::FileContent>)> {
    let path = project_path(root, requested)?;
    match existing(root, requested) {
        Ok(file) => Ok((file.clone(), Some(files::read_text(&file)?))),
        Err(AppError::Io(e)) if e.kind() == std::io::ErrorKind::NotFound => Ok((path, None)),
        Err(AppError::NotFound(_)) => Ok((path, None)),
        Err(e) => Err(e),
    }
}

pub fn plan_edit(root: &Path, input: &EditFile) -> AppResult<EditPlan> {
    let (path, file) = current(root, &input.path)?;
    let file = file.ok_or_else(|| {
        AppError::NotFound(format!("{} does not exist; use write_file to create it", input.path))
    })?;
    let before = file.content.replace("\r\n", "\n");
    let old = input.old_text.replace("\r\n", "\n");
    if old.is_empty() {
        return Err(AppError::InvalidPath("old_text is empty".into()));
    }
    match before.matches(&old).count() {
        0 => {
            return Err(AppError::NotFound(
                "old_text was not found in the file; read the file again and copy the passage exactly"
                    .into(),
            ))
        }
        1 => {}
        n => {
            return Err(AppError::InvalidPath(format!(
                "old_text occurs {n} times; include more surrounding lines so it occurs once"
            )))
        }
    }
    let after = before.replacen(&old, &input.new_text.replace("\r\n", "\n"), 1);
    Ok(EditPlan {
        display: relative(root, &path),
        path,
        before: Some(before),
        after,
        line_ending: file.line_ending,
        bom: file.bom,
        mtime_ms: Some(file.mtime_ms),
    })
}

pub fn plan_write(root: &Path, input: &WriteFile) -> AppResult<EditPlan> {
    let (path, file) = current(root, &input.path)?;
    if file.is_none() {
        // Every new component must be a valid name: nothing can escape the project.
        let rel = path.strip_prefix(root).map_err(|_| AppError::PathOutsideWorkspace)?;
        if rel.as_os_str().is_empty() {
            return Err(AppError::InvalidPath("a file path is needed".into()));
        }
        for c in rel.components() {
            validate_file_name(&c.as_os_str().to_string_lossy())?;
        }
        if excludes::is_excluded_path(root, &path) {
            return Err(AppError::InvalidPath("that folder is not part of the project".into()));
        }
    }
    let after = input.content.replace("\r\n", "\n");
    Ok(EditPlan {
        display: relative(root, &path),
        before: file.as_ref().map(|f| f.content.replace("\r\n", "\n")),
        line_ending: file.as_ref().map_or_else(
            || if cfg!(windows) { LineEnding::Crlf } else { LineEnding::Lf },
            |f| f.line_ending,
        ),
        bom: file.as_ref().is_some_and(|f| f.bom),
        mtime_ms: file.as_ref().map(|f| f.mtime_ms),
        path,
        after,
    })
}

/// Writes an approved edit. New folders are created inside the project only.
pub fn apply(root: &Path, plan: &EditPlan) -> AppResult<String> {
    if plan.before.is_none() {
        let parent = plan
            .path
            .parent()
            .ok_or_else(|| AppError::InvalidPath("file has no parent".into()))?;
        // The nearest existing folder must still be inside the project (no symlink out).
        let mut base = parent;
        while !base.exists() {
            base = base.parent().ok_or(AppError::PathOutsideWorkspace)?;
        }
        resolve_existing(&[root.to_path_buf()], base)?;
        std::fs::create_dir_all(parent)?;
        resolve_existing(&[root.to_path_buf()], parent)?;
        if plan.path.exists() {
            return Err(AppError::AlreadyExists(plan.display.clone()));
        }
    }
    files::write_text(&plan.path, &plan.after, plan.line_ending, plan.bom, plan.mtime_ms)?;
    Ok(if plan.before.is_some() {
        format!("Edited {}.", plan.display)
    } else {
        format!("Created {}.", plan.display)
    })
}

/// Runs `command` in `root` with the user's login `PATH`. Blocking. Output is cut to its end.
pub fn run_command(root: &Path, command: &str, cancel: &watch::Receiver<bool>) -> AppResult<String> {
    let command = command.trim();
    if command.is_empty() {
        return Err(AppError::InvalidPath("the command is empty".into()));
    }
    let mut cmd = if cfg!(windows) {
        let mut c = Command::new("cmd");
        c.args(["/C", command]);
        c
    } else {
        let mut c = Command::new(crate::shell_env::user_shell());
        c.args(["-c", command]);
        c
    };
    cmd.current_dir(root)
        .env("PATH", &crate::shell_env::login_path().path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0); // so a stop or time-out ends the whole command, children too
    }
    let mut child = cmd.spawn()?;
    let read = |mut pipe: Box<dyn Read + Send>| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = pipe.read_to_end(&mut buf);
            buf
        })
    };
    let out = read(Box::new(child.stdout.take().expect("piped")));
    let err = read(Box::new(child.stderr.take().expect("piped")));
    let started = Instant::now();
    let mut stopped = None;
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break Some(status);
        }
        if *cancel.borrow() {
            stopped = Some("stopped by the user");
        } else if started.elapsed() > COMMAND_TIMEOUT {
            stopped = Some("timed out after two minutes");
        }
        if stopped.is_some() {
            kill(&mut child);
            let _ = child.wait();
            break None;
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    let mut text = String::new();
    for (name, handle) in [("", out), ("stderr:\n", err)] {
        let bytes = handle.join().unwrap_or_default();
        let s = tail(&String::from_utf8_lossy(&bytes));
        if !s.trim().is_empty() {
            text.push_str(name);
            text.push_str(&s);
            if !s.ends_with('\n') {
                text.push('\n');
            }
        }
    }
    match (status, stopped) {
        (Some(s), _) => text.push_str(&format!("[exit code {}]", s.code().unwrap_or(-1))),
        (None, Some(why)) => text.push_str(&format!("[{why}]")),
        (None, None) => {}
    }
    Ok(text)
}

fn kill(child: &mut std::process::Child) {
    #[cfg(unix)]
    {
        if let Ok(pid) = i32::try_from(child.id()) {
            // SAFETY: plain syscall on the process group we created for this child.
            unsafe {
                libc::killpg(pid, libc::SIGKILL);
            }
        }
    }
    let _ = child.kill();
}

/// The last `MAX_OUTPUT_BYTES` of `s`, on a character boundary.
fn tail(s: &str) -> String {
    if s.len() <= MAX_OUTPUT_BYTES {
        return s.to_owned();
    }
    let mut start = s.len() - MAX_OUTPUT_BYTES;
    while !s.is_char_boundary(start) {
        start += 1;
    }
    format!("… (earlier output cut)\n{}", &s[start..])
}

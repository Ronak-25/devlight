//! What Claude Code does in the chats DevLite opened. DevLite is its hook: Claude Code runs
//! `devlite --claude-hook <data folder> <project>` around each step, so nothing has to watch it.
//!
//! - before it edits a file, the text there was is kept, to show the changes and undo them;
//! - when it starts, stops or asks, a word goes to its terminal, which the page listens for.

use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::filesystem::{mtime_ms, now_ms};
use crate::filesystem::versions::{hash, is_secret, private_dir, write_whole, MAX_FILE_BYTES};

pub const HOOK_FLAG: &str = "--claude-hook";
const EDIT_TOOLS: &str = "Edit|Write|MultiEdit|NotebookEdit";
const MAX_AGE: Duration = Duration::from_secs(30 * 24 * 3600);

/// The file before Claude Code first changed it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase", tag = "kind", content = "text")]
pub enum Before {
    Text(String),
    /// Claude Code made the file.
    New,
    /// No copy: it holds keys or passwords, is not text, or is large.
    None,
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct Record {
    path: String,
    time_ms: i64,
    before: Before,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub path: String,
    pub time_ms: i64,
    /// `text`, `new` or `none`, as in `Before`.
    pub before: &'static str,
    /// The file is not there now.
    pub deleted: bool,
}

pub struct Changes {
    dir: PathBuf,
}

/// The file's text, when it is one that can be kept.
fn text_of(file: &Path) -> Before {
    match fs::metadata(file) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Before::New,
        Ok(m) if m.is_file() && m.len() <= MAX_FILE_BYTES as u64 && !is_secret(file) => fs::read_to_string(file).map_or(Before::None, Before::Text),
        _ => Before::None,
    }
}

/// With links resolved, also when the file is not there yet.
fn real(file: &Path) -> Option<PathBuf> {
    if let Ok(p) = dunce::canonicalize(file) {
        return Some(p);
    }
    Some(real(file.parent()?)?.join(file.file_name()?))
}

impl Changes {
    pub fn new(data_dir: &Path, root: &Path) -> Self {
        Self { dir: data_dir.join("claude-changes").join(hash(root)) }
    }

    fn record_file(&self, path: &Path) -> PathBuf {
        self.dir.join(format!("{}.json", hash(path)))
    }

    fn write(&self, path: &Path, before: Before) -> AppResult<()> {
        private_dir(&self.dir)?;
        let r = Record { path: path.to_string_lossy().into_owned(), time_ms: now_ms(), before };
        write_whole(&self.record_file(path), &serde_json::to_vec(&r).map_err(AppError::internal)?)
    }

    /// Before an edit: the first text is the one that counts.
    fn keep_before(&self, path: &Path) -> AppResult<()> {
        if self.record_file(path).exists() { Ok(()) } else { self.write(path, text_of(path)) }
    }

    fn records(&self) -> Vec<(PathBuf, Record)> {
        fs::read_dir(&self.dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
            .filter_map(|e| Some((e.path(), serde_json::from_slice(&fs::read(e.path()).ok()?).ok()?)))
            .collect()
    }

    /// Files that differ from what they were, newest first.
    pub fn list(&self) -> Vec<Change> {
        let mut out: Vec<Change> = self
            .records()
            .into_iter()
            .filter(|(_, r)| differs(r))
            .map(|(_, r)| Change {
                deleted: !Path::new(&r.path).exists(),
                before: match r.before {
                    Before::Text(_) => "text",
                    Before::New => "new",
                    Before::None => "none",
                },
                path: r.path,
                time_ms: r.time_ms,
            })
            .collect();
        out.sort_by(|a, b| b.time_ms.cmp(&a.time_ms).then_with(|| a.path.cmp(&b.path)));
        out
    }

    pub fn before(&self, path: &Path) -> AppResult<Before> {
        let bytes = fs::read(self.record_file(path)).map_err(|_| AppError::NotFound("the text before Claude's changes".into()))?;
        Ok(serde_json::from_slice::<Record>(&bytes).map_err(AppError::internal)?.before)
    }

    /// The file as it is now, or `text`, is what later changes are compared with. `live`: a chat
    /// is open, and may be about to edit this very file: its copy must be there.
    pub fn settle(&self, path: &Path, text: Option<String>, live: bool) -> AppResult<()> {
        match text {
            Some(t) => self.write(path, Before::Text(t)),
            None if live => self.write(path, text_of(path)),
            None => match fs::remove_file(self.record_file(path)) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
                _ => Ok(()),
            },
        }
    }

    /// Between two turns no edit is on its way: copies of files that are as they were can go.
    fn tidy(&self) {
        for (file, r) in self.records() {
            let old = fs::metadata(&file).and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().is_ok_and(|a| a > MAX_AGE));
            if old || !differs(&r) {
                let _ = fs::remove_file(file);
            }
        }
    }
}

fn differs(r: &Record) -> bool {
    match (&r.before, text_of(Path::new(&r.path))) {
        // Nothing to compare with but the time.
        (Before::None, _) => fs::metadata(&r.path).is_ok_and(|m| mtime_ms(&m) > r.time_ms),
        (a, b) => *a != b,
    }
}

fn quoted(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// For `claude --settings`: only this chat has them, on top of the user's own.
pub fn settings(exe: &Path, data_dir: &Path, root: &Path) -> String {
    let command = [exe, Path::new(HOOK_FLAG), data_dir, root].map(|p| quoted(&p.to_string_lossy())).join(" ");
    let hook = json!([{ "type": "command", "command": command, "timeout": 10 }]);
    let any = json!([{ "hooks": hook }]);
    json!({ "hooks": {
        "PreToolUse": [{ "matcher": EDIT_TOOLS, "hooks": hook }],
        "SessionStart": any, "UserPromptSubmit": any, "PermissionRequest": any, "Notification": any,
        "Interrupt": any, "Stop": any, "StopFailure": any, "SessionEnd": any,
    } })
    .to_string()
}

/// The word for the page, by what happened.
fn word(input: &Value) -> Option<&'static str> {
    Some(match input["hook_event_name"].as_str()? {
        // Stopped by the user, who knows.
        "SessionStart" | "Interrupt" => "ready",
        "UserPromptSubmit" => "works",
        "PermissionRequest" => "asks",
        "Notification" => match input["notification_type"].as_str()? {
            "permission_prompt" | "elicitation_dialog" => "asks",
            _ => return None,
        },
        "Stop" => "done",
        "StopFailure" => "failed",
        _ => return None,
    })
}

fn handle(input: &Value, changes: &Changes, root: &Path) -> Option<String> {
    let event = input["hook_event_name"].as_str()?;
    if event == "PreToolUse" {
        let given = &input["tool_input"];
        let file = given["file_path"].as_str().or_else(|| given["notebook_path"].as_str())?;
        let file = real(&Path::new(input["cwd"].as_str().unwrap_or("/")).join(file))?;
        if file.starts_with(root) {
            let _ = changes.keep_before(&file);
        }
        return None;
    }
    if matches!(event, "Stop" | "StopFailure" | "SessionEnd") {
        changes.tidy();
    }
    let word = word(input)?;
    Some(json!({ "terminalSequence": format!("\u{1b}]777;notify;DevLite;{word}\u{7}") }).to_string())
}

/// `devlite --claude-hook …`: true when it was that, and is done. Whatever goes wrong here must
/// never stop Claude Code from working.
pub fn run_as_hook() -> bool {
    let mut args = std::env::args_os().skip(1);
    if args.next().is_none_or(|a| a != HOOK_FLAG) {
        return false;
    }
    let (Some(data), Some(root)) = (args.next().map(PathBuf::from), args.next().map(PathBuf::from)) else { return true };
    let mut text = String::new();
    if std::io::stdin().read_to_string(&mut text).is_err() {
        return true;
    }
    if let Some(out) = serde_json::from_str(&text).ok().and_then(|v| handle(&v, &Changes::new(&data, &root), &root)) {
        let _ = std::io::stdout().write_all(out.as_bytes());
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> (tempfile::TempDir, PathBuf, Changes) {
        let d = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(d.path()).unwrap().join("project");
        fs::create_dir(&root).unwrap();
        let c = Changes::new(&d.path().join("data"), &root);
        (d, root, c)
    }
    fn event(name: &str, file: &Path) -> Value {
        json!({ "hook_event_name": name, "cwd": "/", "tool_name": "Edit", "tool_input": { "file_path": file } })
    }

    #[test]
    fn keeps_the_first_text_and_lists_what_differs() {
        let (_d, root, c) = setup();
        let (a, new, env, other) = (root.join("a.ts"), root.join("lib/new.ts"), root.join(".env"), root.parent().unwrap().join("out.ts"));
        fs::write(&a, "one").unwrap();
        fs::write(&env, "KEY=1").unwrap();
        for f in [&a, &new, &env, &other] {
            assert_eq!(handle(&event("PreToolUse", f), &c, &root), None);
        }
        // Not edited yet, maybe waiting for a permission: not listed, but kept.
        assert!(c.list().is_empty());
        std::thread::sleep(Duration::from_millis(20));
        fs::write(&env, "KEY=2").unwrap();
        fs::write(&a, "two").unwrap();
        handle(&event("PreToolUse", &a), &c, &root);
        fs::write(&a, "three").unwrap();
        fs::create_dir(root.join("lib")).unwrap();
        fs::write(&new, "x").unwrap();
        assert_eq!(c.before(&a).unwrap(), Before::Text("one".into()));
        let mut kinds: Vec<_> = c.list().iter().map(|x| x.before).collect();
        kinds.sort_unstable();
        assert_eq!(kinds, ["new", "none", "text"]);
        assert!(!fs::read_dir(&c.dir).unwrap().flatten().any(|f| fs::read_to_string(f.path()).unwrap().contains("KEY=1")));
    }

    #[test]
    fn settles() {
        let (_d, root, c) = setup();
        let a = root.join("a.ts");
        fs::write(&a, "one").unwrap();
        c.keep_before(&a).unwrap();
        fs::write(&a, "two").unwrap();
        // One of its changes kept.
        c.settle(&a, Some("half".into()), true).unwrap();
        assert_eq!(c.before(&a).unwrap(), Before::Text("half".into()));
        c.settle(&a, None, true).unwrap();
        assert!(c.list().is_empty());
        assert_eq!(c.before(&a).unwrap(), Before::Text("two".into()));
        fs::write(&a, "three").unwrap();
        c.settle(&a, None, false).unwrap();
        c.settle(&a, None, false).unwrap();
        assert!(c.before(&a).is_err());
        // The end of a turn drops copies of files that did not change.
        c.keep_before(&a).unwrap();
        handle(&json!({ "hook_event_name": "Stop" }), &c, &root);
        assert!(c.before(&a).is_err());
    }

    #[test]
    fn tells_the_terminal() {
        let (_d, root, c) = setup();
        let say = |v: Value| handle(&v, &c, &root).map(|s| serde_json::from_str::<Value>(&s).unwrap()["terminalSequence"].as_str().unwrap().to_owned());
        assert_eq!(say(json!({ "hook_event_name": "Stop" })).unwrap(), "\u{1b}]777;notify;DevLite;done\u{7}");
        assert_eq!(say(json!({ "hook_event_name": "Notification", "notification_type": "idle_prompt" })), None);
        assert!(say(json!({ "hook_event_name": "Notification", "notification_type": "permission_prompt" })).unwrap().contains("asks"));
        assert_eq!(say(json!({ "hook_event_name": "SessionEnd" })), None);
        let s: Value = serde_json::from_str(&settings(Path::new("/A b/it's"), Path::new("/d"), &root)).unwrap();
        assert!(s["hooks"]["Stop"][0]["hooks"][0]["command"].as_str().unwrap().starts_with("'/A b/it'\\''s' '--claude-hook' '/d' '"));
    }
}

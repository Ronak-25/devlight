//! Claude Code, the user's own `claude` program, in the project's folder. It keeps its chats in
//! `~/.claude/projects`; DevLite only reads their names there, to list them.

use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::filesystem::mtime_ms;

const MAX_CHATS: usize = 100;
/// Chats can be hundreds of megabytes: only the ends are read.
const END_BYTES: u64 = 128 * 1024;

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Chat {
    pub id: String,
    pub title: String,
    pub time_ms: i64,
}

/// How Claude Code names a project's folder.
fn folder_name(root: &Path) -> String {
    root.to_string_lossy().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect()
}

pub fn chats_dir(home: &Path, root: &Path) -> PathBuf {
    let base = std::env::var_os("CLAUDE_CONFIG_DIR").map_or_else(|| home.join(".claude"), PathBuf::from);
    base.join("projects").join(folder_name(root))
}

/// Newest first.
pub fn chats(dir: &Path) -> Vec<Chat> {
    let mut files: Vec<(i64, PathBuf)> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "jsonl"))
        .filter_map(|e| Some((mtime_ms(&e.metadata().ok()?), e.path())))
        .collect();
    files.sort_by_key(|f| std::cmp::Reverse(f.0));
    files
        .into_iter()
        .take(MAX_CHATS)
        .filter_map(|(time_ms, path)| {
            let id = path.file_stem()?.to_str()?.to_owned();
            check_id(&id).ok()?;
            Some(Chat { id, title: title(&path)?, time_ms })
        })
        .collect()
}

/// The name given to it, else what was asked last, else what was asked first. None: no question
/// was ever asked in it.
fn title(path: &Path) -> Option<String> {
    let mut f = std::fs::File::open(path).ok()?;
    let len = f.metadata().ok()?.len();
    let mut end = Vec::new();
    f.seek(SeekFrom::Start(len.saturating_sub(END_BYTES))).ok()?;
    f.by_ref().take(END_BYTES).read_to_end(&mut end).ok()?;
    let end = String::from_utf8_lossy(&end);
    let mut last = None;
    for v in end.lines().rev().filter(|l| l.contains("itle\"") || l.contains("\"last-prompt\"")).filter_map(json) {
        for key in ["customTitle", "aiTitle"] {
            if let Some(t) = v[key].as_str().and_then(short) {
                return Some(t);
            }
        }
        if last.is_none() {
            last = v["lastPrompt"].as_str().and_then(short);
        }
    }
    if last.is_some() {
        return last;
    }
    let mut start = Vec::new();
    f.seek(SeekFrom::Start(0)).ok()?;
    f.take(END_BYTES).read_to_end(&mut start).ok()?;
    String::from_utf8_lossy(&start).lines().filter_map(json).find_map(|v| {
        if v["type"] != "user" || v["isMeta"] == true {
            return None;
        }
        let c = &v["message"]["content"];
        let text = c.as_str().or_else(|| c.as_array()?.iter().find_map(|b| b["text"].as_str()))?;
        // Commands and reminders are written as tags.
        if text.trim_start().starts_with('<') { None } else { short(text) }
    })
}

fn json(line: &str) -> Option<Value> {
    serde_json::from_str(line).ok()
}

fn short(text: &str) -> Option<String> {
    let line = text.trim().lines().next()?.trim();
    let cut: String = line.chars().take(120).collect();
    (!cut.is_empty()).then_some(cut)
}

fn check_id(id: &str) -> AppResult<()> {
    let ok = id.len() == 36 && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-') && !id.starts_with('-');
    if ok { Ok(()) } else { Err(AppError::InvalidPath("not a chat".into())) }
}

/// `remote`: the chat can also be used from claude.ai or the phone app.
/// `chat`: the id a new chat gets, so the page knows it.
/// `settings`: DevLite's own hooks. `prompt`: what is asked at once.
pub fn args(resume: Option<&str>, chat: Option<&str>, remote: bool, settings: Option<&str>, prompt: Option<&str>) -> AppResult<Vec<String>> {
    let mut out = Vec::new();
    if let Some(id) = resume {
        check_id(id)?;
        out.push(format!("--resume={id}"));
    }
    if let (None, Some(id)) = (resume, chat) {
        check_id(id)?;
        out.push(format!("--session-id={id}"));
    }
    if remote {
        out.push("--remote-control".into());
    }
    if let Some(s) = settings {
        out.push(format!("--settings={s}"));
    }
    if let Some(p) = prompt {
        // After `--`, it is never taken for an option, or for the name `--remote-control` accepts.
        out.push("--".into());
        out.push(p.to_owned());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_chats_by_name() {
        let d = tempfile::tempdir().unwrap();
        let w = |n: u8, text: &str| {
            let id = format!("0000000{n}-0000-4000-8000-000000000000");
            std::fs::write(d.path().join(format!("{id}.jsonl")), text).unwrap();
            id
        };
        let user = |t: &str| format!("{{\"type\":\"user\",\"message\":{{\"content\":{}}}}}\n", serde_json::to_string(t).unwrap());
        let long = format!("{}{}", user("first question"), format!("{{\"type\":\"x\",\"p\":\"{}\"}}\n", "é".repeat(70_000)).repeat(3));
        w(1, &format!("{}{{\"type\":\"custom-title\",\"customTitle\":\"Named\"}}\n{{\"type\":\"last-prompt\",\"lastPrompt\":\"later\"}}\n", user("a")));
        w(2, &format!("{}{{\"type\":\"last-prompt\",\"lastPrompt\":\"and then?\\nmore\"}}\n", user("a")));
        w(3, &long);
        w(4, &user("<command-name>/clear</command-name>"));
        std::fs::write(d.path().join("notes.jsonl"), user("x")).unwrap();
        let mut got: Vec<String> = chats(d.path()).into_iter().map(|c| c.title).collect();
        got.sort();
        assert_eq!(got, ["Named", "and then?", "first question"]);
    }

    #[test]
    fn names_and_arguments() {
        assert_eq!(folder_name(Path::new("/Users/a b/my.app")), "-Users-a-b-my-app");
        let id = "0b3f1c2a-0000-4000-8000-00000000000f";
        assert_eq!(args(Some(id), None, true, None, None).unwrap(), [format!("--resume={id}"), "--remote-control".into()]);
        assert!(args(Some("--dangerously-skip-permissions-000000000"), None, false, None, None).is_err());
        assert_eq!(args(None, Some(id), false, None, None).unwrap(), [format!("--session-id={id}")]);
        assert!(args(None, Some("--dangerously-skip-permissions-000000000"), false, None, None).is_err());
        assert!(args(None, None, false, None, None).unwrap().is_empty());
        assert_eq!(args(None, None, true, Some("{}"), Some("-x")).unwrap(), ["--remote-control", "--settings={}", "--", "-x"]);
    }
}

//! What command suggestions need: a zsh that says what is typed, and the commands used before.
//!
//! zsh reads `devlite.zsh` first (`ZDOTDIR` points to it), which then reads the user's own files
//! from where they are. Nothing of the user's is changed, and other shells start as always.

use std::ffi::OsString;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use crate::error::AppResult;

const SCRIPT: &str = include_str!("devlite.zsh");
/// The newest part of a long history is enough.
const MAX_BYTES: u64 = 512 * 1024;
const MAX_COMMANDS: usize = 2_000;
const MAX_LENGTH: usize = 200;

/// Goes with each message of the shell, so that text a program prints is not taken for one.
pub fn is_id(id: &str) -> bool {
    (8..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric())
}

/// The variables for a shell that says what is typed; none for one that cannot.
pub fn env(shell: &Path, data_dir: &Path, id: &str) -> AppResult<Vec<(&'static str, OsString)>> {
    if !is_id(id) || shell.file_name().is_none_or(|n| n != "zsh") {
        return Ok(Vec::new());
    }
    let dir = data_dir.join("zsh");
    let file = dir.join(".zshenv");
    if std::fs::read_to_string(&file).ok().as_deref() != Some(SCRIPT) {
        std::fs::create_dir_all(&dir)?;
        // Another window may start a shell now: it reads the old file or the new one, never half.
        let part = dir.join(format!(".zshenv.{}", std::process::id()));
        std::fs::write(&part, SCRIPT)?;
        std::fs::rename(&part, &file)?;
    }
    let mut env = vec![("ZDOTDIR", dir.into_os_string()), ("DEVLITE_SUGGEST", id.into())];
    if let Some(own) = std::env::var_os("ZDOTDIR") {
        env.push(("DEVLITE_ZDOTDIR", own));
    }
    Ok(env)
}

/// Commands from the shell's history file, the newest first and each once.
pub fn history(shell: &Path) -> Vec<String> {
    let home = |name: &str| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(name));
    let name = shell.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let file = match name.as_str() {
        "zsh" => std::env::var_os("ZDOTDIR").map(|d| PathBuf::from(d).join(".zsh_history")).or_else(|| home(".zsh_history")),
        "bash" => home(".bash_history"),
        _ => None,
    };
    file.and_then(|f| tail(&f).ok()).map(|bytes| commands(&bytes)).unwrap_or_default()
}

fn tail(file: &Path) -> std::io::Result<Vec<u8>> {
    let mut f = std::fs::File::open(file)?;
    let size = f.metadata()?.len();
    let mut out = Vec::new();
    if size > MAX_BYTES {
        f.seek(SeekFrom::Start(size - MAX_BYTES))?;
    }
    f.take(MAX_BYTES).read_to_end(&mut out)?;
    if size > MAX_BYTES {
        // From the first whole line on.
        let line = out.iter().position(|b| *b == b'\n').map_or(out.len(), |i| i + 1);
        out.drain(..line);
    }
    Ok(out)
}

fn commands(bytes: &[u8]) -> Vec<String> {
    // zsh writes some bytes as 0x83 and the byte with a bit turned.
    let mut plain = Vec::with_capacity(bytes.len());
    let mut it = bytes.iter();
    while let Some(b) = it.next() {
        plain.push(if *b == 0x83 { it.next().map_or(0x83, |n| n ^ 0x20) } else { *b });
    }
    let text = String::from_utf8_lossy(&plain);
    let mut all = Vec::new();
    let mut inside = false;
    for line in text.lines() {
        // A command of several lines has a backslash at the end of each but the last.
        let more = line.ends_with('\\');
        if !inside && !more {
            all.push(command(line));
        }
        inside = more;
    }
    let mut seen = std::collections::HashSet::new();
    all.into_iter()
        .rev()
        .filter(|c| c.len() > 2 && c.len() <= MAX_LENGTH && !c.chars().any(char::is_control) && !tells_a_secret(c))
        .filter(|c| seen.insert(*c))
        .take(MAX_COMMANDS)
        .map(str::to_owned)
        .collect()
}

/// `: 1700000000:0;ls` with the time of each command, or just `ls`.
fn command(line: &str) -> &str {
    let rest = line.strip_prefix(": ").and_then(|l| l.split_once(';'));
    match rest {
        Some((time, cmd)) if time.bytes().all(|b| b.is_ascii_digit() || b == b':') => cmd.trim(),
        _ => line.trim(),
    }
}

/// A password or key typed in a command is not shown again.
fn tells_a_secret(cmd: &str) -> bool {
    let c = cmd.to_ascii_lowercase();
    ["password", "passwd", "secret", "token", "api_key", "apikey", "api-key", "authorization", "bearer ", "sk-", "ghp_", "github_pat_", "akia"]
        .iter()
        .any(|w| c.contains(w))
        // A web address with a name and password in it.
        || c.split("://").skip(1).any(|r| r.split('/').next().is_some_and(|host| host.contains('@') && host.contains(':')))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_history_newest_first_and_once() {
        let text = b": 1700000000:0;git status\n: 1700000001:2;npm run dev\nls\n: 1700000002:0;git status\nfor i in 1 2; do\\\necho $i\\\ndone\necho caf\x83\xe3\xa9\ngit push\n";
        assert_eq!(commands(text), ["git push", "echo caf\u{e9}", "git status", "npm run dev"]);
    }

    #[test]
    fn leaves_secrets_out() {
        let text = b"export API_KEY=abc\nmysql --password=x\ngit clone https://me:pw@example.com/a.git\ngit clone git@github.com:a/b.git\ncurl https://example.com/a@b:c\n";
        assert_eq!(commands(text), ["curl https://example.com/a@b:c", "git clone git@github.com:a/b.git"]);
    }

    #[test]
    fn only_zsh_and_only_a_plain_id() {
        let dir = tempfile::tempdir().unwrap();
        assert!(env(Path::new("/bin/bash"), dir.path(), "abcdef012345").unwrap().is_empty());
        assert!(env(Path::new("/bin/zsh"), dir.path(), "a;b\u{7}cdefghijk").unwrap().is_empty());
        let vars = env(Path::new("/bin/zsh"), dir.path(), "abcdef012345").unwrap();
        assert_eq!(vars[0], ("ZDOTDIR", dir.path().join("zsh").into_os_string()));
        assert_eq!(std::fs::read_to_string(dir.path().join("zsh/.zshenv")).unwrap(), SCRIPT);
    }
}

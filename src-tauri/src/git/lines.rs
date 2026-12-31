//! Git for single lines and single files: staging one block of a change, what a file looked like
//! when it was last staged, its history, and who last changed a line.

use super::{
    check_hash, git_message, object, parse, AppError, AppResult, CommitFile, DiffContents, DiffSide, Git, LogCommit,
    LOCAL_TIMEOUT, MAX_DIFF_FILE_BYTES, MAX_LOG_PAGE,
};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::Duration;

/// Blame of one line in a long history can be slow; it is only a hint, so it gives up early.
const BLAME_TIMEOUT: Duration = Duration::from_secs(8);

/// One changed block as the reader saw it. Lines count from 0, ends are exclusive, and the text is
/// split at line ends, so a file that ends in a newline has an empty last line (as in the editor).
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Block {
    pub old_from: usize,
    pub old_to: usize,
    pub new_from: usize,
    pub new_to: usize,
    pub old_lines: Vec<String>,
    pub new_lines: Vec<String>,
}

fn split(bytes: &[u8]) -> Vec<&[u8]> {
    bytes.split(|b| *b == b'\n').collect()
}

/// The lines `from..to`, only if they are what the reader saw (line endings aside).
fn seen<'a>(lines: &[&'a [u8]], from: usize, to: usize, expected: &[String]) -> AppResult<Vec<&'a [u8]>> {
    let stale = || AppError::Git("The file changed since this was shown. Nothing was staged: look at the changes again.".into());
    let part = lines.get(from..to).ok_or_else(stale)?;
    let same = part.len() == expected.len()
        && part.iter().zip(expected).enumerate().all(|(i, (line, want))| {
            let line = line.strip_suffix(b"\r").unwrap_or(line);
            let line = if from + i == 0 { line.strip_prefix(b"\xef\xbb\xbf").unwrap_or(line) } else { line };
            line == want.trim_start_matches('\u{feff}').as_bytes()
        });
    if same {
        Ok(part.to_vec())
    } else {
        Err(stale())
    }
}

fn blob(git: &Git, repo: &Path, spec: &str) -> AppResult<Vec<u8>> {
    Ok(git.ok(repo, &["cat-file", "blob", spec], None, LOCAL_TIMEOUT)?.stdout)
}

fn write_blob(git: &Git, repo: &Path, bytes: &[u8]) -> AppResult<String> {
    let out = git.ok(repo, &["hash-object", "-w", "--stdin"], Some(bytes), LOCAL_TIMEOUT)?;
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// Mode and id of the staged version. A file in conflict has several, or none: refused.
fn staged_entry(git: &Git, repo: &Path, rel: &str) -> AppResult<(String, String)> {
    let out = git.ok(repo, &["ls-files", "-s", "-z", "--", rel], None, LOCAL_TIMEOUT)?;
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    let mut records = text.split('\0').filter(|r| !r.is_empty());
    let (Some(rec), None) = (records.next(), records.next()) else {
        return Err(AppError::Git("Stage the whole file: it is new, or has conflicts.".into()));
    };
    let mut f = rec.split('\t').next().unwrap_or("").split(' ');
    match (f.next(), f.next(), f.next()) {
        (Some(mode), Some(oid), Some("0")) if mode.starts_with("100") => Ok((mode.into(), oid.into())),
        _ => Err(AppError::Git("Stage the whole file: it has conflicts, or is not a plain file.".into())),
    }
}

/// Stages one block (index becomes the working tree's lines there), or with `staged` takes one
/// block back out of the index (HEAD's lines there). The file on disk is never written.
pub fn apply_block(git: &Git, repo: &Path, rel: &str, orig_rel: Option<&str>, staged: bool, block: &Block) -> AppResult<()> {
    let (mode, oid) = staged_entry(git, repo, rel)?;
    let index = blob(git, repo, &oid)?;
    // As `git add` would store the file: line endings and filters applied.
    let other = if staged {
        blob(git, repo, &format!("HEAD:{}", orig_rel.unwrap_or(rel)))?
    } else {
        let out = git.ok(repo, &["hash-object", "-w", "--", rel], None, LOCAL_TIMEOUT)?;
        blob(git, repo, String::from_utf8_lossy(&out.stdout).trim())?
    };
    let (index_lines, other_lines) = (split(&index), split(&other));
    let b = block;
    let (from, to, take) = if staged {
        seen(&index_lines, b.new_from, b.new_to, &b.new_lines)?;
        (b.new_from, b.new_to, seen(&other_lines, b.old_from, b.old_to, &b.old_lines)?)
    } else {
        seen(&index_lines, b.old_from, b.old_to, &b.old_lines)?;
        (b.old_from, b.old_to, seen(&other_lines, b.new_from, b.new_to, &b.new_lines)?)
    };
    let mut next: Vec<&[u8]> = Vec::with_capacity(index_lines.len() + take.len());
    next.extend(&index_lines[..from]);
    next.extend(take);
    next.extend(&index_lines[to..]);
    let id = write_blob(git, repo, &next.join(&b'\n'))?;
    git.ok(
        repo,
        &["update-index", "--cacheinfo", &format!("{mode},{id},{rel}")],
        None,
        LOCAL_TIMEOUT,
    )?;
    Ok(())
}

/// The staged version of a file, for the change marks in the editor.
#[derive(Debug, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Base {
    /// Still the version `known` names: its text is not sent again.
    Same,
    Text { oid: String, text: String },
    /// Not in Git, in conflict, not text, or too large.
    None,
}

pub fn base(git: &Git, repo: &Path, rel: &str, known: Option<&str>) -> AppResult<Base> {
    let out = git.run(
        repo,
        &["rev-parse", "--verify", "--quiet", &format!(":0:{rel}")],
        None,
        LOCAL_TIMEOUT,
    )?;
    let oid = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if out.code != Some(0) || oid.is_empty() {
        return Ok(Base::None);
    }
    if known == Some(oid.as_str()) {
        return Ok(Base::Same);
    }
    Ok(match object(git, repo, &oid)? {
        DiffSide::Text(text) => Base::Text { oid, text },
        _ => Base::None,
    })
}

/// A commit that changed the file, with the file's name in that commit.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileCommit {
    #[serde(flatten)]
    pub commit: LogCommit,
    pub file: CommitFile,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileLog {
    pub commits: Vec<FileCommit>,
    pub has_more: bool,
}

/// The commits that changed one file, newest first, followed through renames. Read-only.
pub fn file_log(git: &Git, repo: &Path, rel: &str, skip: u32, limit: u32) -> AppResult<FileLog> {
    let limit = limit.clamp(1, MAX_LOG_PAGE);
    // Renames are found on the way, so the whole path from the newest commit is needed each time.
    let max = format!("--max-count={}", skip.saturating_add(limit).saturating_add(1));
    let out = git.run(
        repo,
        &[
            "-c",
            "log.showSignature=false",
            "log",
            "--follow",
            "-M",
            "--name-status",
            "-z",
            "--decorate=full",
            "--no-color",
            parse::LOG_FORMAT,
            &max,
            "--",
            rel,
        ],
        None,
        LOCAL_TIMEOUT,
    )?;
    if out.code != Some(0) {
        let no_commits = git.run(repo, &["rev-parse", "--verify", "--quiet", "HEAD"], None, LOCAL_TIMEOUT)?.code != Some(0);
        return if no_commits {
            Ok(FileLog { commits: Vec::new(), has_more: false })
        } else {
            Err(AppError::Git(git_message(&out)))
        };
    }
    let mut all = parse::file_log(&out.stdout, rel);
    all.drain(..(skip as usize).min(all.len()));
    let has_more = all.len() > limit as usize;
    all.truncate(limit as usize);
    Ok(FileLog {
        commits: all.into_iter().map(|(commit, file)| FileCommit { commit, file }).collect(),
        has_more,
    })
}

/// What one commit changed in one file. Read from Git's objects only.
pub fn commit_diff(git: &Git, repo: &Path, hash: &str, rel: &str, orig_rel: Option<&str>) -> AppResult<DiffContents> {
    check_hash(hash)?;
    let short = &hash[..hash.len().min(7)];
    Ok(DiffContents {
        original: object(git, repo, &format!("{hash}^:{}", orig_rel.unwrap_or(rel)))?,
        modified: object(git, repo, &format!("{hash}:{rel}"))?,
        original_label: "Before".into(),
        modified_label: short.into(),
    })
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LineAuthor {
    pub hash: String,
    pub author: String,
    pub time: i64,
    pub summary: String,
    /// The file's name in that commit, and before it (none: the commit added it).
    pub path: String,
    pub orig_path: Option<String>,
}

/// Who last changed line `line` (from 1). `text`: the editor's text when it is not saved yet.
/// None: not committed yet, or not in Git.
pub fn blame_line(git: &Git, repo: &Path, rel: &str, line: u32, text: Option<&str>) -> AppResult<Option<LineAuthor>> {
    if text.is_some_and(|t| t.len() > MAX_DIFF_FILE_BYTES) {
        return Ok(None);
    }
    let range = format!("-L{line},{line}");
    let mut args = vec!["--no-optional-locks", "blame", "--porcelain", &range];
    if text.is_some() {
        args.extend(["--contents", "-"]);
    }
    args.extend(["--", rel]);
    let out = git.run(repo, &args, text.map(str::as_bytes), BLAME_TIMEOUT)?;
    if out.code != Some(0) {
        return Ok(None); // new file, no commits yet, or a line past the end
    }
    Ok(parse::blame(&String::from_utf8_lossy(&out.stdout)))
}

/// Who last changed each line of a file.
#[derive(Debug, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FileAuthors {
    pub commits: Vec<LineAuthor>,
    /// For each line, its place in `commits`; -1 for a line that is not committed.
    pub lines: Vec<i32>,
}

/// `text`: the editor's text when it is not saved yet. None: not in Git, or too large.
pub fn blame_file(git: &Git, repo: &Path, rel: &str, text: Option<&str>) -> AppResult<Option<FileAuthors>> {
    if text.is_some_and(|t| t.len() > MAX_DIFF_FILE_BYTES) {
        return Ok(None);
    }
    let mut args = vec!["--no-optional-locks", "blame", "--porcelain"];
    if text.is_some() {
        args.extend(["--contents", "-"]);
    }
    args.extend(["--", rel]);
    let out = git.run(repo, &args, text.map(str::as_bytes), LOCAL_TIMEOUT)?;
    Ok((out.code == Some(0)).then(|| parse::blame_file(&String::from_utf8_lossy(&out.stdout))))
}

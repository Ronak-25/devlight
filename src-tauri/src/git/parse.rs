//! Parsers for `git status --porcelain=v2 -z --branch` and `git for-each-ref` output.

use serde::Serialize;

#[derive(Debug, Default, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BranchInfo {
    /// Branch name; None when detached.
    pub head: Option<String>,
    /// Commit id; None before the first commit.
    pub oid: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum EntryKind {
    Ordinary,
    Renamed,
    Copied,
    Unmerged,
    Untracked,
    Ignored,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StatusEntry {
    /// Relative to the repository root, `/`-separated.
    pub path: String,
    /// For renames/copies: the path in HEAD (or the index).
    pub orig_path: Option<String>,
    pub kind: EntryKind,
    /// Index (staged) state: one of ". M T A D R C U ?" (porcelain v2 letters; "." = unchanged).
    pub index: char,
    /// Working-tree state, same letters.
    pub worktree: char,
    /// A submodule entry.
    pub submodule: bool,
}

fn xy(field: &str) -> (char, char) {
    let mut c = field.chars();
    (c.next().unwrap_or('.'), c.next().unwrap_or('.'))
}

/// Splits `n` space-separated fields and returns them plus the rest of the record (the path,
/// which may itself contain spaces).
fn fields(record: &str, n: usize) -> Option<(Vec<&str>, &str)> {
    let mut parts = record.splitn(n + 1, ' ');
    let mut out = Vec::with_capacity(n);
    for _ in 0..n {
        out.push(parts.next()?);
    }
    Some((out, parts.next()?))
}

pub fn status_v2(raw: &[u8]) -> (BranchInfo, Vec<StatusEntry>) {
    let text = String::from_utf8_lossy(raw);
    let mut records = text.split('\0').filter(|r| !r.is_empty());
    let mut branch = BranchInfo::default();
    let mut entries = Vec::new();
    while let Some(rec) = records.next() {
        if let Some(h) = rec.strip_prefix("# ") {
            let (key, value) = h.split_once(' ').unwrap_or((h, ""));
            match key {
                "branch.oid" if value != "(initial)" => branch.oid = Some(value.into()),
                "branch.head" if value != "(detached)" => branch.head = Some(value.into()),
                "branch.upstream" => branch.upstream = Some(value.into()),
                "branch.ab" => {
                    for part in value.split(' ') {
                        if let Some(n) = part.strip_prefix('+') {
                            branch.ahead = n.parse().unwrap_or(0);
                        } else if let Some(n) = part.strip_prefix('-') {
                            branch.behind = n.parse().unwrap_or(0);
                        }
                    }
                }
                _ => {}
            }
            continue;
        }
        let (tag, rest) = rec.split_at(1);
        let rest = rest.strip_prefix(' ').unwrap_or(rest);
        let entry = match tag {
            // 1 XY sub mH mI mW hH hI path
            "1" => fields(rest, 7).map(|(f, path)| {
                let (index, worktree) = xy(f[0]);
                StatusEntry {
                    path: path.into(),
                    orig_path: None,
                    kind: EntryKind::Ordinary,
                    index,
                    worktree,
                    submodule: f[1].starts_with('S'),
                }
            }),
            // 2 XY sub mH mI mW hH hI Xscore path NUL origPath
            "2" => fields(rest, 8).map(|(f, path)| {
                let (index, worktree) = xy(f[0]);
                let orig = records.next().map(str::to_string);
                let kind = if f[7].starts_with('C') {
                    EntryKind::Copied
                } else {
                    EntryKind::Renamed
                };
                StatusEntry {
                    path: path.into(),
                    orig_path: orig,
                    kind,
                    index,
                    worktree,
                    submodule: f[1].starts_with('S'),
                }
            }),
            // u XY sub m1 m2 m3 mW h1 h2 h3 path
            "u" => fields(rest, 9).map(|(f, path)| {
                let (index, worktree) = xy(f[0]);
                StatusEntry {
                    path: path.into(),
                    orig_path: None,
                    kind: EntryKind::Unmerged,
                    index,
                    worktree,
                    submodule: f[1].starts_with('S'),
                }
            }),
            "?" => Some(StatusEntry {
                path: rest.into(),
                orig_path: None,
                kind: EntryKind::Untracked,
                index: '?',
                worktree: '?',
                submodule: false,
            }),
            "!" => Some(StatusEntry {
                path: rest.into(),
                orig_path: None,
                kind: EntryKind::Ignored,
                index: '!',
                worktree: '!',
                submodule: false,
            }),
            _ => None,
        };
        if let Some(e) = entry {
            entries.push(e);
        }
    }
    (branch, entries)
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Branch {
    /// `main`, or `origin/main` for remote branches.
    pub name: String,
    pub remote: bool,
    pub oid: String,
    pub upstream: Option<String>,
    pub current: bool,
    pub committed_unix: i64,
}

/// `%(refname)\0%(objectname:short)\0%(upstream:short)\0%(HEAD)\0%(committerdate:unix)` per line.
pub fn branches(text: &str) -> Vec<Branch> {
    text.lines()
        .filter_map(|line| {
            let f: Vec<&str> = line.split('\0').collect();
            let [refname, oid, upstream, head, date] = f.as_slice() else {
                return None;
            };
            let (name, remote) = if let Some(n) = refname.strip_prefix("refs/heads/") {
                (n, false)
            } else {
                let n = refname.strip_prefix("refs/remotes/")?;
                // `origin/HEAD` is a symbolic pointer, not a branch.
                if n.ends_with("/HEAD") {
                    return None;
                }
                (n, true)
            };
            Some(Branch {
                name: name.into(),
                remote,
                oid: (*oid).into(),
                upstream: Some((*upstream).to_string()).filter(|u| !u.is_empty()),
                current: *head == "*",
                committed_unix: date.parse().unwrap_or(0),
            })
        })
        .collect()
}

/// One commit of the history graph.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LogCommit {
    pub hash: String,
    pub parents: Vec<String>,
    pub author: String,
    pub time: i64,
    /// `%D` decorations (`--decorate=full`): `HEAD -> refs/heads/main`, `refs/remotes/origin/main`,
    /// `tag: refs/tags/v1`.
    pub refs: Vec<String>,
    pub subject: String,
}

/// Field and record separators of the `git log` format below (never in names or subjects).
pub const LOG_FORMAT: &str = "--format=%x1e%H%x1f%P%x1f%an%x1f%at%x1f%D%x1f%s";

/// Parses `git log` output written with [`LOG_FORMAT`].
pub fn log(text: &str) -> Vec<LogCommit> {
    text.split('\x1e')
        .filter_map(|rec| {
            let rec = rec.trim_end_matches(['\n', '\r']);
            let mut f = rec.splitn(6, '\x1f');
            let hash = f.next()?.trim();
            if hash.is_empty() {
                return None;
            }
            let parents = f.next()?.split_whitespace().map(str::to_string).collect();
            let author = f.next()?.to_string();
            let time = f.next()?.trim().parse().unwrap_or(0);
            let refs = f
                .next()?
                .split(", ")
                .map(str::trim)
                .filter(|r| !r.is_empty())
                .map(str::to_string)
                .collect();
            let subject = f.next().unwrap_or("").to_string();
            Some(LogCommit {
                hash: hash.into(),
                parents,
                author,
                time,
                refs,
                subject,
            })
        })
        .collect()
}

/// Parses `git log --follow --name-status -z` written with [`LOG_FORMAT`]: each commit with the
/// file's name in it. `rel` is the name now; a commit that lists no file keeps the last one seen.
pub fn file_log(raw: &[u8], rel: &str) -> Vec<(LogCommit, CommitFile)> {
    let text = String::from_utf8_lossy(raw);
    let mut path = rel.to_string();
    let mut out = Vec::new();
    for rec in text.split('\x1e') {
        let (head, files) = rec.split_once(['\0', '\n']).unwrap_or((rec, ""));
        let Some(commit) = log(head).pop() else { continue };
        let file = name_status_z(files.trim_start_matches(['\0', '\n']).as_bytes()).into_iter().next().unwrap_or_else(|| CommitFile {
            status: "M".into(),
            path: path.clone(),
            orig_path: None,
        });
        path = file.orig_path.clone().unwrap_or_else(|| file.path.clone());
        out.push((commit, file));
    }
    out
}

/// Parses `git blame --porcelain` of one line. None for a line that is not committed.
pub fn blame(text: &str) -> Option<super::lines::LineAuthor> {
    let mut lines = text.lines();
    let hash = lines.next()?.split(' ').next()?.to_string();
    if hash.len() < 40 || hash.bytes().all(|b| b == b'0') {
        return None;
    }
    let mut found = super::lines::LineAuthor { hash, author: String::new(), time: 0, summary: String::new(), path: String::new(), orig_path: None };
    for l in lines.take_while(|l| !l.starts_with('\t')) {
        match l.split_once(' ') {
            Some(("author", v)) => found.author = v.into(),
            Some(("author-time", v)) => found.time = v.parse().unwrap_or(0),
            Some(("summary", v)) => found.summary = v.into(),
            Some(("filename", v)) => found.path = v.into(),
            // "previous <commit> <name>"
            Some(("previous", v)) => found.orig_path = v.split_once(' ').map(|(_, p)| p.into()),
            _ => {}
        }
    }
    Some(found)
}

/// Parses `git blame --porcelain` of a whole file: a commit is described at its first line only.
pub fn blame_file(text: &str) -> super::lines::FileAuthors {
    let mut found = super::lines::FileAuthors::default();
    let mut known: std::collections::HashMap<&str, i32> = std::collections::HashMap::new();
    let mut rest = text;
    while !rest.is_empty() {
        // Up to the line's own text, which begins with a tab.
        let end = rest.find("\n\t").map_or(rest.len(), |i| i + 1);
        let (head, tail) = rest.split_at(end);
        let hash = head.split([' ', '\n']).next().unwrap_or("");
        let at = *known.entry(hash).or_insert_with(|| match blame(head) {
            Some(commit) => {
                found.commits.push(commit);
                i32::try_from(found.commits.len() - 1).unwrap_or(-1)
            }
            None => -1,
        });
        found.lines.push(at);
        rest = tail.find('\n').map_or("", |i| &tail[i + 1..]);
    }
    found
}

/// A file changed by a commit (`git diff-tree --name-status`).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CommitFile {
    /// A, M, D, R, C, T (the score of R/C is dropped).
    pub status: String,
    pub path: String,
    pub orig_path: Option<String>,
}

/// Parses `git diff-tree -z --name-status` output.
pub fn name_status_z(raw: &[u8]) -> Vec<CommitFile> {
    let text = String::from_utf8_lossy(raw);
    let mut it = text.split('\0').filter(|s| !s.is_empty());
    let mut out = Vec::new();
    while let Some(code) = it.next() {
        let status: String = code.chars().take(1).collect();
        let Some(first) = it.next() else { break };
        if status == "R" || status == "C" {
            let Some(second) = it.next() else { break };
            out.push(CommitFile {
                status,
                path: second.into(),
                orig_path: Some(first.into()),
            });
        } else {
            out.push(CommitFile {
                status,
                path: first.into(),
                orig_path: None,
            });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_status_records() {
        let raw = "# branch.oid 1234abcd\0# branch.head feature/x\0# branch.upstream origin/feature/x\0# branch.ab +2 -1\0\
1 .M N... 100644 100644 100644 aaa bbb src/a file.ts\0\
1 A. N... 000000 100644 100644 000 ccc new.ts\0\
2 R. N... 100644 100644 100644 ddd ddd R100 renamed now.ts\0old name.ts\0\
u UU N... 100644 100644 100644 100644 e1 e2 e3 conflict.txt\0\
? untracked dir/ü.txt\0";
        let (b, e) = status_v2(raw.as_bytes());
        assert_eq!(
            b,
            BranchInfo {
                head: Some("feature/x".into()),
                oid: Some("1234abcd".into()),
                upstream: Some("origin/feature/x".into()),
                ahead: 2,
                behind: 1
            }
        );
        assert_eq!(e.len(), 5);
        assert_eq!(
            (e[0].path.as_str(), e[0].index, e[0].worktree),
            ("src/a file.ts", '.', 'M')
        );
        assert_eq!((e[1].index, e[1].worktree), ('A', '.'));
        assert_eq!(e[2].kind, EntryKind::Renamed);
        assert_eq!(e[2].path, "renamed now.ts");
        assert_eq!(e[2].orig_path.as_deref(), Some("old name.ts"));
        assert_eq!(
            (e[3].kind, e[3].index, e[3].worktree),
            (EntryKind::Unmerged, 'U', 'U')
        );
        assert_eq!(
            (e[4].kind, e[4].path.as_str()),
            (EntryKind::Untracked, "untracked dir/ü.txt")
        );
    }

    #[test]
    fn initial_and_detached() {
        let (b, e) = status_v2(b"# branch.oid (initial)\0# branch.head main\0");
        assert_eq!((b.oid, b.head.as_deref(), e.len()), (None, Some("main"), 0));
        let (b, _) = status_v2(b"# branch.oid abc\0# branch.head (detached)\0");
        assert_eq!(b.head, None);
    }

    #[test]
    fn parses_branches() {
        let text = "refs/heads/main\x00abc1234\x00origin/main\x00*\x001700000000\n\
                    refs/heads/dev\x00def5678\x00\x00 \x001690000000\n\
                    refs/remotes/origin/HEAD\x00abc1234\x00\x00 \x001700000000\n\
                    refs/remotes/origin/main\x00abc1234\x00\x00 \x001700000000\n";
        let b = branches(text);
        assert_eq!(b.len(), 3);
        assert!(b[0].current && !b[0].remote && b[0].upstream.as_deref() == Some("origin/main"));
        assert_eq!(b[1].upstream, None);
        assert!(b[2].remote && b[2].name == "origin/main");
    }

    #[test]
    fn parses_log_records() {
        let raw = "\x1eaaa\x1fbbb ccc\x1fAnn Lee\x1f1700000000\x1fHEAD -> main, origin/main, tag: v1\x1fMerge it\n\
\x1ebbb\x1f\x1fBo\x1f1690000000\x1f\x1fFirst: a\x1fb\n";
        let c = log(raw);
        assert_eq!(c.len(), 2);
        assert_eq!(c[0].parents, vec!["bbb", "ccc"]);
        assert_eq!(c[0].refs, vec!["HEAD -> main", "origin/main", "tag: v1"]);
        assert_eq!(c[0].subject, "Merge it");
        assert!(c[1].parents.is_empty() && c[1].refs.is_empty());
        assert_eq!(c[1].subject, "First: a\x1fb");
        assert!(log("").is_empty());
    }

    #[test]
    fn parses_name_status() {
        let f = name_status_z(b"M\0src/a.ts\0R087\0old.ts\0new.ts\0A\0b c.txt\0");
        assert_eq!(f.len(), 3);
        assert_eq!(f[1].status, "R");
        assert_eq!(f[1].orig_path.as_deref(), Some("old.ts"));
        assert_eq!(f[1].path, "new.ts");
        assert_eq!(f[2].path, "b c.txt");
    }
}

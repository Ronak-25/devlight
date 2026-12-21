//! Project-wide text search (ripgrep's engine, parallel directory walk). Streams batches of
//! matches and can be cancelled. Result order between files is not deterministic.

use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use grep_matcher::Matcher;
use grep_regex::RegexMatcherBuilder;
use grep_searcher::{sinks::UTF8, BinaryDetection, SearcherBuilder};
use ignore::WalkState;
use serde::{Deserialize, Serialize};

use super::index::workspace_walker;

pub const MAX_MATCHES: usize = 10_000;
const MAX_FILE_SIZE: u64 = 5 * 1024 * 1024;
const PREVIEW_BEFORE: usize = 60;
const PREVIEW_AFTER: usize = 200;
const FLUSH_EVERY: usize = 200;
const FLUSH_INTERVAL: Duration = Duration::from_millis(40);

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchOptions {
    pub query: String,
    pub case_sensitive: bool,
    pub whole_word: bool,
    pub regex: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchMatch {
    pub path: String,
    pub rel_path: String,
    /// 1-based line number.
    pub line: u64,
    /// 0-based UTF-16 column of the match start in the full line.
    pub column: u32,
    /// Match length in UTF-16 units.
    pub length: u32,
    pub preview: String,
    /// UTF-16 offset of the match inside `preview`.
    pub preview_offset: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SearchEvent {
    Matches {
        items: Vec<SearchMatch>,
    },
    #[serde(rename_all = "camelCase")]
    Done {
        files_searched: u64,
        matches: u64,
        truncated: bool,
        cancelled: bool,
        error: Option<String>,
    },
}

pub fn run(
    root: &Path,
    opts: &SearchOptions,
    cancel: &AtomicBool,
    emit: &mut dyn FnMut(SearchEvent),
) {
    let done = |files, matches, truncated, error: Option<String>| SearchEvent::Done {
        files_searched: files,
        matches,
        truncated,
        cancelled: cancel.load(Ordering::Relaxed),
        error,
    };
    if opts.query.is_empty() {
        emit(done(0, 0, false, None));
        return;
    }
    let matcher = match RegexMatcherBuilder::new()
        .case_insensitive(!opts.case_sensitive)
        .word(opts.whole_word)
        .fixed_strings(!opts.regex)
        .line_terminator(Some(b'\n'))
        .build(&opts.query)
    {
        Ok(m) => m,
        Err(e) => {
            emit(done(0, 0, false, Some(format!("invalid pattern: {e}"))));
            return;
        }
    };

    let files = AtomicU64::new(0);
    let total = AtomicUsize::new(0);
    let truncated = AtomicBool::new(false);
    let (tx, rx) = mpsc::channel::<Vec<SearchMatch>>();

    std::thread::scope(|scope| {
        // Producer: parallel walk; each worker searches whole files and sends one batch per file,
        // so a file's matches always arrive together.
        let (files, total, truncated, matcher) = (&files, &total, &truncated, &matcher);
        scope.spawn(move || {
            workspace_walker(root).build_parallel().run(|| {
                let tx = tx.clone();
                let matcher = matcher.clone();
                let mut searcher = SearcherBuilder::new()
                    .binary_detection(BinaryDetection::quit(0))
                    .line_number(true)
                    .build();
                Box::new(move |entry| {
                    if cancel.load(Ordering::Relaxed) || truncated.load(Ordering::Relaxed) {
                        return WalkState::Quit;
                    }
                    let Ok(entry) = entry else {
                        return WalkState::Continue;
                    };
                    if !entry.file_type().is_some_and(|t| t.is_file())
                        || entry.metadata().map_or(true, |m| m.len() > MAX_FILE_SIZE)
                    {
                        return WalkState::Continue;
                    }
                    let path = entry.path();
                    let (Some(path_str), Some(rel)) = (
                        path.to_str(),
                        path.strip_prefix(root).ok().and_then(Path::to_str),
                    ) else {
                        return WalkState::Continue;
                    };
                    files.fetch_add(1, Ordering::Relaxed);
                    let rel = rel.replace('\\', "/");
                    let mut found = Vec::new();
                    // Per-file errors (permissions, invalid UTF-8 in a line, ...) skip the file.
                    let _ = searcher.search_path(
                        &matcher,
                        path,
                        UTF8(|line_no, line| {
                            let text = line.trim_end_matches(['\n', '\r']);
                            let _ = matcher.find_iter(text.as_bytes(), |m| {
                                if total.fetch_add(1, Ordering::Relaxed) >= MAX_MATCHES {
                                    truncated.store(true, Ordering::Relaxed);
                                    return false;
                                }
                                found.push(make_match(
                                    path_str,
                                    &rel,
                                    line_no,
                                    text,
                                    m.start(),
                                    m.end(),
                                ));
                                true
                            });
                            Ok(!truncated.load(Ordering::Relaxed)
                                && !cancel.load(Ordering::Relaxed))
                        }),
                    );
                    if !found.is_empty() && tx.send(found).is_err() {
                        return WalkState::Quit;
                    }
                    WalkState::Continue
                })
            });
            drop(tx);
        });

        // Consumer (this thread): batch results for the IPC channel.
        let mut pending: Vec<SearchMatch> = Vec::new();
        let mut last_flush = Instant::now();
        for batch in rx {
            pending.extend(batch);
            if pending.len() >= FLUSH_EVERY || last_flush.elapsed() >= FLUSH_INTERVAL {
                emit(SearchEvent::Matches {
                    items: std::mem::take(&mut pending),
                });
                last_flush = Instant::now();
            }
        }
        if !pending.is_empty() {
            emit(SearchEvent::Matches { items: pending });
        }
    });

    let matches = total.load(Ordering::Relaxed).min(MAX_MATCHES) as u64;
    emit(done(
        files.load(Ordering::Relaxed),
        matches,
        truncated.load(Ordering::Relaxed),
        None,
    ));
}

fn make_match(
    path: &str,
    rel: &str,
    line: u64,
    text: &str,
    start: usize,
    end: usize,
) -> SearchMatch {
    let mut from = floor_char_boundary(text, start.saturating_sub(PREVIEW_BEFORE));
    let to = ceil_char_boundary(text, (end + PREVIEW_AFTER).min(text.len()));
    // Drop leading indentation from the preview when it is not cut mid-line.
    if from == 0 {
        from = text.len() - text.trim_start().len();
        from = from.min(start);
    }
    SearchMatch {
        path: path.to_owned(),
        rel_path: rel.to_owned(),
        line,
        column: utf16_len(&text[..start]),
        length: utf16_len(&text[start..end]),
        preview: text[from..to].to_owned(),
        preview_offset: utf16_len(&text[from..start]),
    }
}

fn utf16_len(s: &str) -> u32 {
    u32::try_from(s.encode_utf16().count()).unwrap_or(u32::MAX)
}

fn floor_char_boundary(s: &str, mut i: usize) -> usize {
    while i > 0 && !s.is_char_boundary(i) {
        i -= 1;
    }
    i
}

fn ceil_char_boundary(s: &str, mut i: usize) -> usize {
    while i < s.len() && !s.is_char_boundary(i) {
        i += 1;
    }
    i
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn search(
        root: &Path,
        query: &str,
        cs: bool,
        word: bool,
        regex: bool,
    ) -> (Vec<SearchMatch>, SearchEvent) {
        let opts = SearchOptions {
            query: query.into(),
            case_sensitive: cs,
            whole_word: word,
            regex,
        };
        let mut items = Vec::new();
        let mut last = None;
        run(root, &opts, &AtomicBool::new(false), &mut |e| match e {
            SearchEvent::Matches { items: mut i } => items.append(&mut i),
            d => last = Some(d),
        });
        (items, last.unwrap())
    }

    fn fixture() -> tempfile::TempDir {
        let t = tempfile::TempDir::new().unwrap();
        fs::create_dir_all(t.path().join("src")).unwrap();
        fs::create_dir_all(t.path().join("node_modules")).unwrap();
        fs::write(
            t.path().join("src/a.ts"),
            "const Foo = 1;\n    let foo = Foo + 2; // é foo\n",
        )
        .unwrap();
        fs::write(t.path().join("node_modules/x.js"), "foo").unwrap();
        fs::write(t.path().join("bin.dat"), [b'f', b'o', b'o', 0, 1]).unwrap();
        t
    }

    #[test]
    fn finds_matches_with_positions() {
        let t = fixture();
        let (items, done) = search(t.path(), "foo", false, false, false);
        assert_eq!(items.len(), 4, "{items:?}");
        assert!(items.iter().all(|m| m.rel_path == "src/a.ts"));
        let second = &items[1];
        assert_eq!((second.line, second.column, second.length), (2, 8, 3));
        assert_eq!(second.preview, "let foo = Foo + 2; // é foo");
        assert_eq!(second.preview_offset, 4);
        // Column after a non-ASCII char is in UTF-16 units.
        assert_eq!(items[3].column, 28);
        assert!(matches!(
            done,
            SearchEvent::Done {
                matches: 4,
                truncated: false,
                ..
            }
        ));
    }

    #[test]
    fn respects_case_word_and_regex() {
        let t = fixture();
        assert_eq!(search(t.path(), "Foo", true, false, false).0.len(), 2);
        assert_eq!(search(t.path(), "fo", false, true, false).0.len(), 0);
        assert_eq!(search(t.path(), "F.o", true, false, true).0.len(), 2);
        assert_eq!(search(t.path(), "F.o", true, false, false).0.len(), 0);
    }

    #[test]
    fn reports_invalid_regex() {
        let t = fixture();
        let (_, done) = search(t.path(), "(", false, false, true);
        assert!(matches!(done, SearchEvent::Done { error: Some(_), .. }));
    }

    #[test]
    fn honours_cancellation() {
        let t = fixture();
        let opts = SearchOptions {
            query: "foo".into(),
            case_sensitive: false,
            whole_word: false,
            regex: false,
        };
        let mut n = 0;
        run(t.path(), &opts, &AtomicBool::new(true), &mut |e| {
            if let SearchEvent::Matches { items } = e {
                n += items.len();
            }
        });
        assert_eq!(n, 0);
    }
}

//! `.editorconfig`: how a project wants its files indented and saved (editorconfig.org).

use std::collections::HashMap;
use std::path::Path;

use serde::Serialize;

const MAX_BYTES: u64 = 256 * 1024;

#[derive(Debug, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Rules {
    /// "\t" or spaces.
    pub indent: Option<String>,
    pub tab_size: Option<u32>,
    /// "lf" or "crlf".
    pub line_ending: Option<&'static str>,
    pub trim_trailing: Option<bool>,
    pub final_newline: Option<bool>,
}

/// The rules for `file`, from its folder up to the project's; the nearest file wins.
pub fn rules_for(file: &Path, workspace: &Path) -> Option<Rules> {
    let mut found: Vec<(&Path, String)> = Vec::new();
    for dir in file.ancestors().skip(1).take_while(|d| d.starts_with(workspace)) {
        let path = dir.join(".editorconfig");
        let small = std::fs::metadata(&path).is_ok_and(|m| m.is_file() && m.len() <= MAX_BYTES);
        let Some(text) = small.then(|| std::fs::read_to_string(&path).ok()).flatten() else {
            continue;
        };
        let top = is_root(&text);
        found.push((dir, text));
        if top {
            break;
        }
    }
    if found.is_empty() {
        return None;
    }
    let mut props = HashMap::new();
    for (dir, text) in found.iter().rev() {
        let rel = file.strip_prefix(dir).ok()?.to_string_lossy().replace('\\', "/");
        collect(text, &rel, &mut props);
    }
    Some(rules(&props))
}

fn pair(line: &str) -> Option<(String, String)> {
    let line = line.trim();
    if line.is_empty() || line.starts_with(['#', ';', '[']) {
        return None;
    }
    let (k, v) = line.split_once(['=', ':'])?;
    // A comment after the value.
    let v = v.split(" #").next()?.split(" ;").next()?;
    Some((k.trim().to_lowercase(), v.trim().to_lowercase()))
}

fn is_root(text: &str) -> bool {
    text.lines()
        .take_while(|l| !l.trim_start().starts_with('['))
        .filter_map(pair)
        .any(|(k, v)| k == "root" && v == "true")
}

fn collect(text: &str, rel: &str, props: &mut HashMap<String, String>) {
    let mut applies = false;
    for line in text.lines() {
        let l = line.trim();
        if let Some(rest) = l.strip_prefix('[') {
            applies = rest.rfind(']').is_some_and(|end| matches(&rest[..end], rel));
        } else if applies {
            props.extend(pair(l));
        }
    }
}

fn rules(p: &HashMap<String, String>) -> Rules {
    let num = |k: &str| p.get(k).and_then(|v| v.parse::<u32>().ok()).filter(|n| (1..=16).contains(n));
    let flag = |k: &str| match p.get(k).map(String::as_str) {
        Some("true") => Some(true),
        Some("false") => Some(false),
        _ => None,
    };
    let style = p.get("indent_style").map(String::as_str);
    let tab_width = num("tab_width");
    let by_tab = p.get("indent_size").is_some_and(|v| v == "tab");
    let size = num("indent_size").or(if by_tab { tab_width } else { None });
    Rules {
        indent: match style {
            Some("tab") => Some("\t".into()),
            Some("space") => size.or(tab_width).map(|n| " ".repeat(n as usize)),
            _ => None,
        },
        tab_size: tab_width.or(size),
        line_ending: match p.get("end_of_line").map(String::as_str) {
            Some("lf") => Some("lf"),
            Some("crlf") => Some("crlf"),
            _ => None,
        },
        trim_trailing: flag("trim_trailing_whitespace"),
        final_newline: flag("insert_final_newline"),
    }
}

/// A section's pattern: without a `/` it is for a name in any folder.
fn matches(pattern: &str, rel: &str) -> bool {
    let whole = if pattern.contains('/') {
        pattern.trim_start_matches('/').to_owned()
    } else {
        format!("**/{pattern}")
    };
    let mut steps = 200_000;
    expand(&whole).iter().any(|p| {
        let p: Vec<char> = p.chars().collect();
        let r: Vec<char> = rel.chars().collect();
        glob(&p, &r, &mut steps)
    })
}

/// `{a,b}` and `{1..3}`, also one in another.
fn expand(pattern: &str) -> Vec<String> {
    let c: Vec<char> = pattern.chars().collect();
    let mut from = 0;
    while let Some(open) = (from..c.len()).find(|&i| c[i] == '{' && (i == 0 || c[i - 1] != '\\')) {
        let mut depth = 0;
        let mut commas = Vec::new();
        let mut close = None;
        for (i, ch) in c.iter().enumerate().skip(open) {
            match ch {
                '{' => depth += 1,
                '}' => {
                    depth -= 1;
                    if depth == 0 {
                        close = Some(i);
                        break;
                    }
                }
                ',' if depth == 1 => commas.push(i),
                _ => {}
            }
        }
        let Some(close) = close else { break };
        let text = |a: usize, b: usize| c[a..b].iter().collect::<String>();
        let inner = text(open + 1, close);
        let options: Vec<String> = if commas.is_empty() {
            let range = inner.split_once("..").and_then(|(a, b)| Some((a.parse::<i32>().ok()?, b.parse::<i32>().ok()?)));
            match range {
                Some((a, b)) if (0..=1000).contains(&(b - a)) => (a..=b).map(|n| n.to_string()).collect(),
                _ => {
                    from = close + 1; // `{x}`: the braces are part of the name
                    continue;
                }
            }
        } else {
            let mut at = open + 1;
            let mut v = Vec::new();
            for end in commas.into_iter().chain([close]) {
                v.push(text(at, end));
                at = end + 1;
            }
            v
        };
        let (before, after) = (text(0, open), text(close + 1, c.len()));
        return options.iter().flat_map(|o| expand(&format!("{before}{o}{after}"))).take(2000).collect();
    }
    vec![pattern.to_owned()]
}

/// `steps`: a pattern of many stars could take forever.
fn glob(p: &[char], s: &[char], steps: &mut u32) -> bool {
    if *steps == 0 {
        return false;
    }
    *steps -= 1;
    match p {
        [] => s.is_empty(),
        ['*', '*', '/', rest @ ..] => {
            glob(rest, s, steps) || (0..s.len()).any(|i| s[i] == '/' && glob(rest, &s[i + 1..], steps))
        }
        ['*', '*', rest @ ..] => (0..=s.len()).any(|i| glob(rest, &s[i..], steps)),
        ['*', rest @ ..] => {
            for i in 0..=s.len() {
                if glob(rest, &s[i..], steps) {
                    return true;
                }
                if s.get(i) == Some(&'/') {
                    break;
                }
            }
            false
        }
        ['?', rest @ ..] => s.first().is_some_and(|c| *c != '/') && glob(rest, &s[1..], steps),
        ['\\', c, rest @ ..] => s.first() == Some(c) && glob(rest, &s[1..], steps),
        ['[', rest @ ..] => {
            let (Some(end), Some(c)) = (rest.iter().position(|c| *c == ']'), s.first()) else {
                return s.first() == Some(&'[') && glob(rest, &s[1..], steps);
            };
            let (set, not) = match &rest[..end] {
                ['!', set @ ..] => (set, true),
                set => (set, false),
            };
            let mut inside = false;
            let mut i = 0;
            while i < set.len() {
                if i + 2 < set.len() && set[i + 1] == '-' {
                    inside |= (set[i]..=set[i + 2]).contains(c);
                    i += 3;
                } else {
                    inside |= set[i] == *c;
                    i += 1;
                }
            }
            inside != not && *c != '/' && glob(&rest[end + 1..], &s[1..], steps)
        }
        [c, rest @ ..] => s.first() == Some(c) && glob(rest, &s[1..], steps),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn patterns() {
        for (p, f, yes) in [
            ("*", "a/b.ts", true),
            ("*.{ts,tsx}", "src/a.tsx", true),
            ("*.{ts,tsx}", "src/a.js", false),
            ("src/*.js", "src/a.js", true),
            ("src/*.js", "src/b/a.js", false),
            ("src/**.js", "src/b/a.js", true),
            ("/a.md", "a.md", true),
            ("/a.md", "x/a.md", false),
            ("lib/**/x.c", "lib/x.c", true),
            ("[Mm]akefile", "sub/makefile", true),
            ("f[!0-9]", "f1", false),
            ("v{1..3}", "v2", true),
            ("v{1..3}", "v4", false),
            ("{package.json,*.yml}", "a.yml", true),
            ("a{b{c,d},e}", "abd", true),
            ("{single}.b", "{single}.b", true),
            ("???", "abcd", false),
        ] {
            assert_eq!(matches(p, f), yes, "{p} {f}");
        }
        assert!(!matches(&"*a".repeat(60), &"a".repeat(80).replace("aa", "ab")));
    }

    #[test]
    fn nearest_file_wins_and_root_stops() {
        let d = tempfile::tempdir().unwrap();
        let w = d.path();
        std::fs::create_dir_all(w.join("web/src")).unwrap();
        std::fs::write(w.join(".editorconfig"), "root = true\n[*]\nindent_style = space\nindent_size = 4\nend_of_line = lf\ninsert_final_newline = true\n[*.go]\nindent_style=tab\n").unwrap();
        std::fs::write(w.join("web/.editorconfig"), "[*.{ts,js}]\nindent_size = 2 # small\ntrim_trailing_whitespace = true\n").unwrap();
        let ts = rules_for(&w.join("web/src/a.ts"), w).unwrap();
        assert_eq!(
            ts,
            Rules { indent: Some("  ".into()), tab_size: Some(2), line_ending: Some("lf"), trim_trailing: Some(true), final_newline: Some(true) }
        );
        assert_eq!(rules_for(&w.join("main.go"), w).unwrap().indent.as_deref(), Some("\t"));
        std::fs::write(w.join("web/.editorconfig"), "root=true\n[*.css]\nindent_style = tab\n").unwrap();
        assert_eq!(rules_for(&w.join("web/src/a.ts"), w), Some(Rules::default()));
        assert_eq!(rules_for(&w.join("web/a.ts"), &w.join("web/src")), None);
    }
}

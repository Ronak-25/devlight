//! YAML front matter (`---` … `---` at the very top), shown as a small table as GitHub does.
//! Only the top-level `key: value` lines are read; anything nested is shown as written.

use super::escape_attr;

fn key_value(line: &str) -> Option<(&str, &str)> {
    let (key, value) = line.split_once(':')?;
    let plain = |c: char| c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | ' ');
    let ok = key.starts_with(|c: char| c.is_alphanumeric() || c == '_')
        && key.chars().all(plain)
        && (value.is_empty() || value.starts_with([' ', '\t']));
    ok.then(|| (key.trim_end(), value.trim()))
}

/// The front matter and where the document's text starts after it.
pub fn split(text: &str) -> Option<(&str, usize)> {
    let mut lines = text.split_inclusive('\n');
    let first = lines.next()?;
    if first.trim_start_matches('\u{feff}').trim_end() != "---" {
        return None;
    }
    let start = first.len();
    let mut at = start;
    let mut keys = false;
    for line in lines {
        let bare = line.trim_end();
        if bare == "---" || bare == "..." {
            return keys.then(|| (&text[start..at], at + line.len()));
        }
        // The first line decides: a rule at the top followed by text is not front matter.
        if !keys && !bare.starts_with('#') {
            key_value(bare)?;
            keys = true;
        }
        at += line.len();
    }
    None
}

pub fn table(meta: &str) -> String {
    let mut rows: Vec<(&str, String)> = Vec::new();
    for line in meta.lines().map(str::trim_end) {
        if let Some((key, value)) = key_value(line) {
            rows.push((key, unquote(value).to_string()));
        } else if let Some((_, value)) = rows.last_mut() {
            if !value.is_empty() {
                value.push('\n');
            }
            value.push_str(line);
        }
    }
    let mut out = String::from("<table class=\"md-meta\"><tbody>");
    for (key, value) in rows {
        out.push_str(&format!(
            "<tr><th>{}</th><td>{}</td></tr>",
            escape_attr(key),
            escape_attr(&value)
        ));
    }
    out.push_str("</tbody></table>\n");
    out
}

fn unquote(value: &str) -> &str {
    for q in ['"', '\''] {
        if let Some(inner) = value.strip_prefix(q).and_then(|v| v.strip_suffix(q)) {
            return inner;
        }
    }
    value
}

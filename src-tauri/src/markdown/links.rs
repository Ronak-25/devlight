//! Bare addresses in text (`https://…`, `www.…`, `name@example.com`) as links, by the rules of
//! GitHub's autolink extension: punctuation that ends a sentence is not part of the address.

use super::escape_attr;

pub fn opens_anchor(tag: &str) -> bool {
    let b = tag.as_bytes();
    b.len() > 2 && b[0] == b'<' && b[1].eq_ignore_ascii_case(&b'a') && !b[2].is_ascii_alphanumeric()
}

pub fn closes_anchor(tag: &str) -> bool {
    tag.get(..3).is_some_and(|t| t.eq_ignore_ascii_case("</a"))
}

/// The text as HTML with its addresses linked; `None` when there is none (the usual case).
pub fn linkify(text: &str) -> Option<String> {
    if !text.contains("://") && !text.contains("www.") && !text.contains('@') {
        return None;
    }
    let mut out = String::new();
    let mut done = 0;
    let mut start = 0;
    // Word by word: an address never contains white space or "<".
    for part in text.split_inclusive(|c: char| c.is_whitespace() || c == '<') {
        let word = part.trim_end_matches(|c: char| c.is_whitespace() || c == '<');
        if let Some((from, to, href)) = find(word) {
            let (from, to) = (start + from, start + to);
            out.push_str(&escape_attr(&text[done..from]));
            out.push_str(&format!(
                "<a href=\"{}\">{}</a>",
                escape_attr(&href),
                escape_attr(&text[from..to])
            ));
            done = to;
        }
        start += part.len();
    }
    if done == 0 {
        return None;
    }
    out.push_str(&escape_attr(&text[done..]));
    Some(out)
}

fn find(word: &str) -> Option<(usize, usize, String)> {
    let starts = |needle: &str| {
        word.find(needle)
            .filter(|&i| !word[..i].ends_with(|c: char| c.is_alphanumeric() || c == '/'))
    };
    if let Some((from, scheme)) = ["https://", "http://"]
        .into_iter()
        .find_map(|s| starts(s).map(|i| (i, s.len())))
    {
        let to = end(word, from);
        let host = word.get(from + scheme..to)?;
        let ok = host.starts_with(|c: char| c.is_alphanumeric() || c == '[');
        return ok.then(|| (from, to, word[from..to].to_string()));
    }
    if let Some(from) = starts("www.") {
        let to = end(word, from);
        let rest = word.get(from + 4..to)?;
        let ok = rest.starts_with(char::is_alphanumeric) && rest.contains('.');
        return ok.then(|| (from, to, format!("https://{}", &word[from..to])));
    }
    email(word)
}

/// Where an address ends: before closing punctuation, and before a ")" it did not open.
fn end(word: &str, from: usize) -> usize {
    let mut url = &word[from..];
    while let Some(last) = url.chars().next_back() {
        let drop = match last {
            '?' | '!' | '.' | ',' | ':' | ';' | '*' | '_' | '~' | '\'' | '"' | '”' | '’' | '>'
            | ']' | '}' => true,
            ')' => url.matches(')').count() > url.matches('(').count(),
            _ => false,
        };
        if !drop {
            break;
        }
        url = &url[..url.len() - last.len_utf8()];
    }
    from + url.len()
}

fn email(word: &str) -> Option<(usize, usize, String)> {
    let at = word.find('@')?;
    let local = |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '+');
    let host = |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '-');
    let from = word[..at].rfind(|c| !local(c)).map_or(0, |i| {
        i + word[i..].chars().next().map_or(1, char::len_utf8)
    });
    // "user:secret@host" and "path/x@1.2" are not e-mail addresses.
    if word[..from].ends_with([':', '/']) {
        return None;
    }
    let len = word[at + 1..]
        .find(|c| !host(c))
        .unwrap_or(word.len() - at - 1);
    let domain = word[at + 1..at + 1 + len].trim_end_matches(['.', '-']);
    let to = at + 1 + domain.len();
    let tld = domain.rsplit_once('.')?.1;
    let ok = from < at
        && !domain.starts_with('.')
        && tld.len() >= 2
        && tld.chars().all(|c| c.is_ascii_alphabetic())
        && !word[to..].starts_with(['@', '/', ':']);
    ok.then(|| (from, to, format!("mailto:{}", &word[from..to])))
}

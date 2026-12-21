//! Small fuzzy matcher for quick-open. Query characters must appear in order (case-insensitive).
//! Scoring favours matches in the file name, at word boundaries and in consecutive runs.

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FuzzyMatch {
    pub score: i64,
    /// Matched positions as UTF-16 code-unit offsets into the candidate (for JS highlighting).
    pub positions: Vec<u32>,
}

/// `query` must be lowercase with whitespace removed (see `prepare_query`).
pub fn fuzzy_match(query: &[char], candidate: &str) -> Option<FuzzyMatch> {
    if query.is_empty() {
        return Some(FuzzyMatch {
            score: 0,
            positions: Vec::new(),
        });
    }
    let chars: Vec<char> = candidate.chars().collect();
    let base_start = chars.iter().rposition(|&c| c == '/').map_or(0, |i| i + 1);

    // Prefer a match entirely inside the file name; fall back to the whole path.
    let (idx, in_name) = match match_from(query, &chars, base_start) {
        Some(m) => (m, true),
        None => (match_from(query, &chars, 0)?, false),
    };

    let mut score: i64 = 0;
    let mut prev: Option<usize> = None;
    for &i in &idx {
        score += 1;
        if prev.is_some_and(|p| p + 1 == i) {
            score += 5;
        }
        if is_boundary(&chars, i) {
            score += 6;
        }
        if i >= base_start {
            score += 2;
        }
        prev = Some(i);
    }
    if in_name {
        score += 10;
        if idx.first() == Some(&base_start) {
            score += 10;
        }
        if idx.len() == chars.len() - base_start {
            score += 20; // exact file name
        }
    }
    score -= i64::try_from(chars.len() / 8).unwrap_or(i64::MAX);

    let mut positions = Vec::with_capacity(idx.len());
    let mut utf16 = 0u32;
    let mut it = idx.iter().peekable();
    for (ci, c) in chars.iter().enumerate() {
        if it.peek() == Some(&&ci) {
            positions.push(utf16);
            it.next();
        }
        utf16 += u32::try_from(c.len_utf16()).unwrap_or(0);
    }
    Some(FuzzyMatch { score, positions })
}

pub fn prepare_query(query: &str) -> Vec<char> {
    query
        .chars()
        .filter(|c| !c.is_whitespace())
        .flat_map(char::to_lowercase)
        .collect()
}

/// Greedy in-order match starting at `start`, preferring boundary positions when the next
/// query char is available at a boundary before the next non-boundary occurrence would be used.
fn match_from(query: &[char], chars: &[char], start: usize) -> Option<Vec<usize>> {
    let mut out = Vec::with_capacity(query.len());
    let mut pos = start;
    for &q in query {
        let found = (pos..chars.len()).find(|&i| eq_ci(chars[i], q))?;
        out.push(found);
        pos = found + 1;
    }
    Some(out)
}

fn eq_ci(c: char, lower: char) -> bool {
    c == lower || c.to_lowercase().eq(std::iter::once(lower))
}

fn is_boundary(chars: &[char], i: usize) -> bool {
    if i == 0 {
        return true;
    }
    let (p, c) = (chars[i - 1], chars[i]);
    matches!(p, '/' | '_' | '-' | '.' | ' ') || (p.is_lowercase() && c.is_uppercase())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn score(q: &str, c: &str) -> Option<i64> {
        fuzzy_match(&prepare_query(q), c).map(|m| m.score)
    }

    #[test]
    fn requires_in_order_subsequence() {
        assert!(score("abc", "src/a_b_c.ts").is_some());
        assert!(score("cba", "src/abc.ts").is_none());
        assert!(score("", "anything").is_some());
    }

    #[test]
    fn prefers_file_name_and_exact_matches() {
        let name = score("main", "src/main.rs").unwrap();
        let path = score("main", "main/src/other.rs").unwrap();
        assert!(name > path);
        assert!(
            score("main.rs", "src/main.rs").unwrap() > score("main.rs", "src/main.rs.bak").unwrap()
        );
    }

    #[test]
    fn positions_are_utf16_offsets() {
        let m = fuzzy_match(&prepare_query("b"), "😀/b").unwrap();
        assert_eq!(m.positions, vec![3]); // 😀 is 2 UTF-16 units, then '/'
    }

    #[test]
    fn case_insensitive_and_ignores_spaces() {
        assert!(score("App TSX", "src/app/App.tsx").is_some());
    }
}

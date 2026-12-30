//! Cell names in ranges and formulas: "B2:D9", "$A1".

/// The column of a cell's name, from 0: "AB12" is 27.
pub fn column_of(name: &str) -> Option<usize> {
    let mut n = 0;
    for c in name.bytes().take_while(u8::is_ascii_alphabetic) {
        n = n * 26 + usize::from(c.to_ascii_uppercase() - b'A') + 1;
        if n > 20_000 {
            return None;
        }
    }
    n.checked_sub(1)
}

fn column_name(mut n: usize) -> String {
    let mut out = String::new();
    loop {
        out.insert(0, char::from(b'A' + u8::try_from(n % 26).unwrap_or(0)));
        if n < 26 {
            return out;
        }
        n = n / 26 - 1;
    }
}

/// Row (from 1) and column (from 0).
pub fn cell(name: &str) -> Option<(u32, usize)> {
    let name = name.replace('$', "");
    let digits = name.trim_start_matches(|c: char| c.is_ascii_alphabetic());
    Some((digits.parse().ok()?, column_of(&name)?))
}

/// First row, first column, last row, last column.
pub fn range(name: &str) -> Option<(u32, usize, u32, usize)> {
    let (a, b) = name.split_once(':').unwrap_or((name, name));
    let ((r1, c1), (r2, c2)) = (cell(a)?, cell(b)?);
    Some((r1.min(r2), c1.min(c2), r1.max(r2), c1.max(c2)))
}

/// A formula as it reads `rows` further down and `columns` further right: cells that share one
/// formula only store it once. `None`: it names something this does not move (whole columns).
pub fn moved(formula: &str, rows: i64, columns: i64) -> Option<String> {
    let mut out = String::with_capacity(formula.len());
    let bytes = formula.as_bytes();
    let is_word = |b: u8| b.is_ascii_alphanumeric() || matches!(b, b'$' | b'_' | b'.') || b >= 0x80;
    let mut i = 0;
    while i < bytes.len() {
        let start = i;
        if matches!(bytes[i], b'"' | b'\'') {
            let quote = bytes[i];
            i += 1;
            while i < bytes.len() && bytes[i] != quote {
                i += 1;
            }
            i = (i + 1).min(bytes.len());
        } else if is_word(bytes[i]) {
            while i < bytes.len() && is_word(bytes[i]) {
                i += 1;
            }
            let word = &formula[start..i];
            let next = bytes.get(i);
            let beside_colon = next == Some(&b':') || (start > 0 && bytes[start - 1] == b':');
            let bare = word.replace('$', "");
            if !matches!(next, Some(b'(' | b'!')) {
                if let Some(new) = moved_cell(word, rows, columns) {
                    out.push_str(&new?);
                    continue;
                }
                if beside_colon && (bare.bytes().all(|b| b.is_ascii_alphabetic()) || bare.bytes().all(|b| b.is_ascii_digit())) {
                    return None;
                }
            }
        } else {
            i += 1;
        }
        out.push_str(formula.get(start..i)?);
    }
    Some(out)
}

/// `None`: not a cell's name. `Some(None)`: it moves off the sheet.
#[allow(clippy::option_option)]
fn moved_cell(word: &str, rows: i64, columns: i64) -> Option<Option<String>> {
    let (fixed_column, rest) = word.strip_prefix('$').map_or((false, word), |r| (true, r));
    let letters = rest.len() - rest.trim_start_matches(|c: char| c.is_ascii_alphabetic()).len();
    let (name, rest) = rest.split_at(letters);
    let (fixed_row, digits) = rest.strip_prefix('$').map_or((false, rest), |r| (true, r));
    if !(1..=3).contains(&letters) || digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let column = i64::try_from(column_of(name)?).ok()? + if fixed_column { 0 } else { columns };
    let row = digits.parse::<i64>().ok()? + if fixed_row { 0 } else { rows };
    let Ok(column) = usize::try_from(column) else { return Some(None) };
    if row < 1 {
        return Some(None);
    }
    let sign = |fixed| if fixed { "$" } else { "" };
    Some(Some(format!("{}{}{}{row}", sign(fixed_column), column_name(column), sign(fixed_row))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names() {
        assert_eq!([column_of("A1"), column_of("Z9"), column_of("AB12"), column_of("XFD1"), column_of("12")], [Some(0), Some(25), Some(27), Some(16_383), None]);
        assert_eq!([0, 25, 26, 701, 702].map(column_name), ["A", "Z", "AA", "ZZ", "AAA"]);
        assert_eq!(range("$C$9:A2"), Some((2, 0, 9, 2)));
        assert_eq!(range("B4"), Some((4, 1, 4, 1)));
        assert_eq!(range("A:C"), None);
    }

    #[test]
    fn shared_formulas() {
        assert_eq!(moved("SUM(A1:$B$2)*C3", 2, 1).unwrap(), "SUM(B3:$B$2)*D5");
        assert_eq!(moved("IF(A1=\"A1\",'My A1'!B2,LOG10(A1))", 1, 0).unwrap(), "IF(A2=\"A1\",'My A1'!B3,LOG10(A2))");
        assert_eq!(moved("Rate_A1*Sheet1!A1+1.5", 1, 0).unwrap(), "Rate_A1*Sheet1!A2+1.5");
        assert_eq!(moved("SUM(A:A)", 1, 0), None);
        assert_eq!(moved("A1", -1, 0), None);
    }
}

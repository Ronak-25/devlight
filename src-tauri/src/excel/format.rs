//! Number formats: what a cell shows for its number ("#,##0.00", "dd/mm/yyyy", "0%").

#[derive(Debug, Clone, Copy, PartialEq)]
enum Is {
    Less,
    LessOrEqual,
    More,
    MoreOrEqual,
    Equal,
    Not,
}

#[derive(Debug, Clone, PartialEq)]
enum Part {
    Text(String),
    /// A digit before the point: `0`, `#` or `?`.
    Digit(char),
    /// The point and everything after it up to the last digit.
    Decimals,
}

#[derive(Debug, Clone, PartialEq)]
struct Number {
    when: Option<(Is, f64)>,
    parts: Vec<Part>,
    /// Digits after the point: always, and at most.
    least: usize,
    most: usize,
    grouped: bool,
    /// The number is multiplied by 100 this often, or divided by 1000.
    percent: i32,
    thousands: i32,
    exponent: bool,
    /// "General", or something this module does not draw (fractions).
    general: bool,
}

#[derive(Debug, Clone, PartialEq)]
enum Time {
    Text(String),
    Year(usize),
    Month(usize),
    Day(usize),
    Hour(usize),
    Minute(usize),
    Second(usize),
    Fraction(usize),
    /// Hours, minutes or seconds in all: `[h]`.
    All(char, usize),
    HalfDay,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Format {
    General,
    Number(Vec<NumberFormat>),
    Date { parts: Vec<TimePart>, half_day: bool },
}

#[derive(Debug, Clone, PartialEq)]
pub struct NumberFormat(Number);
#[derive(Debug, Clone, PartialEq)]
pub struct TimePart(Time);

/// Excel's own formats, which a workbook only names by their number. The short date follows the
/// computer's region in Excel; here it is year first, which reads the same everywhere.
pub fn built_in(id: u32) -> &'static str {
    match id {
        1 => "0",
        2 => "0.00",
        3 => "#,##0",
        4 => "#,##0.00",
        5 | 6 => "\"$\"#,##0;-\"$\"#,##0",
        7 | 8 => "\"$\"#,##0.00;-\"$\"#,##0.00",
        9 => "0%",
        10 => "0.00%",
        11 => "0.00E+00",
        14 | 27..=31 | 36 | 50..=58 => "yyyy-mm-dd",
        15 => "d-mmm-yy",
        16 => "d-mmm",
        17 => "mmm-yy",
        18 => "h:mm AM/PM",
        19 => "h:mm:ss AM/PM",
        20 | 32 | 34 => "h:mm",
        21 | 33 | 35 => "h:mm:ss",
        22 => "yyyy-mm-dd h:mm",
        37 | 38 => "#,##0;(#,##0)",
        39 | 40 => "#,##0.00;(#,##0.00)",
        41 | 42 => "#,##0;(#,##0);\"-\"",
        43 | 44 => "#,##0.00;(#,##0.00);\"-\"",
        45 => "mm:ss",
        46 => "[h]:mm:ss",
        47 => "mm:ss.0",
        48 => "##0.0E+0",
        _ => "General",
    }
}

/// A format's code as plain characters and quoted text, without colours and spacing.
enum Token {
    Char(char),
    Text(String),
    Bracket(String),
}

fn tokens(code: &str) -> Vec<Vec<Token>> {
    let mut sections = vec![Vec::new()];
    let mut chars = code.chars();
    while let Some(c) = chars.next() {
        let token = match c {
            ';' => {
                sections.push(Vec::new());
                continue;
            }
            '"' => Token::Text(chars.by_ref().take_while(|c| *c != '"').collect()),
            '\\' | '!' => match chars.next() {
                Some(c) => Token::Text(c.into()),
                None => continue,
            },
            // The width of a character, or a character that fills the cell.
            '_' => {
                chars.next();
                Token::Text(" ".into())
            }
            '*' => {
                chars.next();
                continue;
            }
            '[' => Token::Bracket(chars.by_ref().take_while(|c| *c != ']').collect()),
            c => Token::Char(c),
        };
        if let Some(s) = sections.last_mut() {
            s.push(token);
        }
    }
    sections
}

impl Format {
    pub fn parse(code: &str) -> Self {
        let sections = tokens(code);
        let plain = |t: &Token| if let Token::Char(c) = t { Some(c.to_ascii_lowercase()) } else { None };
        let first = &sections[0];
        let is_general = |s: &[Token]| s.iter().filter_map(plain).collect::<String>().contains("general");
        let dated = !is_general(first)
            && first.iter().any(|t| match t {
                Token::Char(c) => matches!(c.to_ascii_lowercase(), 'y' | 'm' | 'd' | 'h' | 's'),
                Token::Bracket(b) => elapsed(b).is_some(),
                Token::Text(_) => false,
            });
        if dated {
            let parts = date_parts(first);
            let half_day = parts.contains(&Time::HalfDay);
            return Self::Date { parts: parts.into_iter().map(TimePart).collect(), half_day };
        }
        if sections.len() == 1 && (is_general(first) || first.is_empty() || matches!(first[..], [Token::Char('@')])) {
            return Self::General;
        }
        // The fourth section is for text.
        Self::Number(sections.iter().take(3).map(|s| NumberFormat(number(s, is_general(s)))).collect())
    }

    /// Whether the text alone does not say how the number sorts.
    pub fn needs_key(&self) -> bool {
        match self {
            Self::General => false,
            Self::Date { .. } => true,
            Self::Number(sections) => {
                sections.len() > 1
                    || sections.iter().any(|n| {
                        n.0.exponent || n.0.thousands > 0 || n.0.parts.iter().any(|p| matches!(p, Part::Text(t) if t.trim() != "" && t != "%"))
                    })
            }
        }
    }

    pub fn is_date(&self) -> bool {
        matches!(self, Self::Date { .. })
    }

    pub fn show(&self, value: f64, from_1904: bool) -> String {
        match self {
            Self::General => general(value),
            Self::Date { parts, half_day } => date(parts, *half_day, value, from_1904).unwrap_or_else(|| general(value)),
            Self::Number(sections) => {
                let (n, sign) = pick(sections, value);
                let text = draw(n, value.abs());
                let text = text.trim();
                // -0.001 as "0.00" has no sign.
                if sign && text.chars().any(|c| matches!(c, '1'..='9')) { format!("-{text}") } else { text.into() }
            }
        }
    }
}

/// The section for a value, and whether it still needs its minus sign.
fn pick(sections: &[NumberFormat], v: f64) -> (&Number, bool) {
    if sections.iter().any(|s| s.0.when.is_some()) {
        let fits = |s: &&NumberFormat| {
            s.0.when.is_none_or(|(is, than)| match is {
                Is::Less => v < than,
                Is::LessOrEqual => v <= than,
                Is::More => v > than,
                Is::MoreOrEqual => v >= than,
                Is::Equal => v == than,
                Is::Not => v != than,
            })
        };
        let found = sections.iter().find(fits).unwrap_or(&sections[sections.len() - 1]);
        return (&found.0, v < 0.0);
    }
    match sections.len() {
        2 | 3 if v < 0.0 => (&sections[1].0, false),
        3 if v == 0.0 => (&sections[2].0, false),
        _ => (&sections[0].0, v < 0.0),
    }
}

fn number(section: &[Token], is_general: bool) -> Number {
    let mut n = Number { when: None, parts: Vec::new(), least: 0, most: 0, grouped: false, percent: 0, thousands: 0, exponent: false, general: is_general };
    let digit = |t: Option<&Token>| matches!(t, Some(Token::Char('0' | '#' | '?')));
    let mut after_point = false;
    let mut skip_word = 0;
    for (i, t) in section.iter().enumerate() {
        if skip_word > 0 {
            skip_word -= 1;
            continue;
        }
        match t {
            Token::Text(s) => n.parts.push(Part::Text(s.clone())),
            Token::Bracket(b) => {
                if let Some(money) = b.strip_prefix('$') {
                    // [$₹-4009]: the sign, then a language.
                    n.parts.push(Part::Text(money.rsplit_once('-').map_or(money, |(sign, _)| sign).into()));
                } else if let Some(when) = condition(b) {
                    n.when = Some(when);
                }
            }
            Token::Char(c @ ('0' | '#' | '?')) => {
                if n.exponent {
                } else if after_point {
                    n.most += 1;
                    if *c == '0' {
                        n.least = n.most;
                    }
                } else {
                    n.parts.push(Part::Digit(*c));
                }
            }
            Token::Char('.') if !after_point => {
                after_point = true;
                n.parts.push(Part::Decimals);
            }
            Token::Char(',') => {
                if digit(section.get(i + 1)) {
                    n.grouped = true;
                } else if i > 0 && (digit(section.get(i - 1)) || matches!(section.get(i - 1), Some(Token::Char(',')))) {
                    n.thousands += 1;
                } else {
                    n.parts.push(Part::Text(",".into()));
                }
            }
            Token::Char('%') => {
                n.percent += 1;
                n.parts.push(Part::Text("%".into()));
            }
            Token::Char('E' | 'e') if matches!(section.get(i + 1), Some(Token::Char('+' | '-'))) => {
                n.exponent = true;
                skip_word = 1;
            }
            Token::Char('/') if i > 0 && digit(section.get(i - 1)) => n.general = true,
            Token::Char('@') => n.general = true,
            Token::Char(c) => n.parts.push(Part::Text((*c).into())),
        }
    }
    n
}

fn condition(b: &str) -> Option<(Is, f64)> {
    let all = [("<=", Is::LessOrEqual), (">=", Is::MoreOrEqual), ("<>", Is::Not), ("<", Is::Less), (">", Is::More), ("=", Is::Equal)];
    all.iter().find_map(|(sign, is)| Some((*is, b.strip_prefix(sign)?.trim().parse().ok()?)))
}

fn draw(n: &Number, value: f64) -> String {
    if n.general {
        return general(value);
    }
    let value = value * 100f64.powi(n.percent) / 1000f64.powi(n.thousands);
    if n.exponent {
        let text = format!("{value:.*e}", n.most);
        let (digits, power) = text.split_once('e').unwrap_or((&text, "0"));
        let power: i32 = power.parse().unwrap_or(0);
        return format!("{digits}E{}{:02}", if power < 0 { '-' } else { '+' }, power.abs());
    }
    // A hair more, so that 1.005 (stored as 1.00499…) rounds as people expect.
    let text = format!("{:.*}", n.most, value * (1.0 + 1e-15));
    let (whole, decimals) = text.split_once('.').unwrap_or((&text, ""));
    let mut decimals = decimals.to_owned();
    while decimals.len() > n.least && decimals.ends_with('0') {
        decimals.pop();
    }
    let places: Vec<char> = n.parts.iter().filter_map(|p| if let Part::Digit(c) = p { Some(*c) } else { None }).collect();
    let zeros = places.iter().position(|c| *c == '0').map_or(0, |first| places.len() - first);
    let mut whole = whole.trim_start_matches('0').to_owned();
    while whole.len() < zeros {
        whole.insert(0, '0');
    }
    let grouped = |s: &str| {
        let mut out = String::new();
        for (i, c) in s.chars().enumerate() {
            if n.grouped && i > 0 && (s.len() - i).is_multiple_of(3) {
                out.push(',');
            }
            out.push(c);
        }
        out
    };
    // Text between the digits (a phone number, or lakhs as ##\,##\,##0) splits them by place.
    let first = n.parts.iter().position(|p| matches!(p, Part::Digit(_)));
    let last = n.parts.iter().rposition(|p| matches!(p, Part::Digit(_)));
    let split = match (first, last) {
        (Some(a), Some(b)) => n.parts[a..b].iter().any(|p| matches!(p, Part::Text(_))),
        _ => false,
    };
    let mut out = String::new();
    let mut place = 0;
    for part in &n.parts {
        match part {
            Part::Text(t) => out.push_str(t),
            Part::Digit(_) if split => {
                let right = places.len() - place - 1;
                let to = whole.len().saturating_sub(right);
                let from = if place == 0 { 0 } else { whole.len().saturating_sub(right + 1) };
                out.push_str(&whole[from..to]);
                place += 1;
            }
            Part::Digit(_) => {
                if place == 0 {
                    out.push_str(&grouped(&whole));
                }
                place += 1;
            }
            Part::Decimals => {
                if places.is_empty() {
                    out.push_str(&whole);
                }
                if !decimals.is_empty() {
                    out.push('.');
                    out.push_str(&decimals);
                }
            }
        }
    }
    out
}

/// A number without a format: 15 digits, as Excel keeps them (0.1 + 0.2 is 0.3).
pub fn general(v: f64) -> String {
    if v == 0.0 {
        return "0".into();
    }
    let v: f64 = format!("{v:.14e}").parse().unwrap_or(v);
    if (1e-9..1e15).contains(&v.abs()) {
        return v.to_string();
    }
    let text = format!("{v:e}");
    let (digits, power) = text.split_once('e').unwrap_or((&text, "0"));
    let power: i32 = power.parse().unwrap_or(0);
    format!("{digits}E{}{:02}", if power < 0 { '-' } else { '+' }, power.abs())
}

/// `h`, `mm` or `ss` in brackets.
fn elapsed(b: &str) -> Option<(char, usize)> {
    let c = b.chars().next()?.to_ascii_lowercase();
    (matches!(c, 'h' | 'm' | 's') && b.chars().all(|x| x.eq_ignore_ascii_case(&c))).then_some((c, b.len()))
}

fn date_parts(section: &[Token]) -> Vec<Time> {
    let mut out: Vec<Time> = Vec::new();
    let mut i = 0;
    while i < section.len() {
        match &section[i] {
            Token::Text(t) => out.push(Time::Text(t.clone())),
            Token::Bracket(b) => {
                if let Some((c, n)) = elapsed(b) {
                    out.push(Time::All(c, n));
                }
            }
            Token::Char(c) => {
                let c = c.to_ascii_lowercase();
                let run = section[i..].iter().take_while(|t| matches!(t, Token::Char(x) if x.eq_ignore_ascii_case(&c))).count();
                let word: String = section[i..].iter().take(5).map_while(|t| if let Token::Char(x) = t { Some(x.to_ascii_lowercase()) } else { None }).collect();
                let used = match c {
                    'a' if word == "am/pm" => {
                        out.push(Time::HalfDay);
                        5
                    }
                    'a' if word.starts_with("a/p") => {
                        out.push(Time::HalfDay);
                        3
                    }
                    'y' => {
                        out.push(Time::Year(run));
                        run
                    }
                    'd' => {
                        out.push(Time::Day(run));
                        run
                    }
                    'h' => {
                        out.push(Time::Hour(run));
                        run
                    }
                    's' => {
                        // The m before seconds is minutes.
                        if let Some(m) = out.iter_mut().rev().find(|p| !matches!(p, Time::Text(_))) {
                            if let Time::Month(n) = *m {
                                *m = Time::Minute(n);
                            }
                        }
                        out.push(Time::Second(run));
                        run
                    }
                    'm' => {
                        // … and so is the m after hours.
                        let after = out.iter().rev().find(|p| !matches!(p, Time::Text(_)));
                        out.push(if matches!(after, Some(Time::Hour(_) | Time::All('h', _))) { Time::Minute(run) } else { Time::Month(run) });
                        run
                    }
                    '.' if matches!(section.get(i + 1), Some(Token::Char('0'))) => {
                        let zeros = section[i + 1..].iter().take_while(|t| matches!(t, Token::Char('0'))).count();
                        out.push(Time::Fraction(zeros));
                        zeros + 1
                    }
                    '@' => 1,
                    _ => {
                        if let Token::Char(c) = section[i] {
                            out.push(Time::Text(c.into()));
                        }
                        1
                    }
                };
                i += used;
                continue;
            }
        }
        i += 1;
    }
    out
}

const MONTHS: [&str; 12] = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS: [&str; 7] = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/// Year, month and day of a day counted from 1970-01-01 (Howard Hinnant's algorithm).
fn civil(day: i64) -> (i64, usize, i64) {
    let z = day + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(month <= 2), usize::try_from(month).unwrap_or(1), doy - (153 * mp + 2) / 5 + 1)
}

#[allow(clippy::cast_possible_truncation)] // checked to be in range first
fn date(parts: &[TimePart], half_day: bool, value: f64, from_1904: bool) -> Option<String> {
    if !(0.0..2_958_466.0).contains(&value) {
        return None;
    }
    let fine = parts.iter().any(|p| matches!(p.0, Time::Fraction(_)));
    let mut ms = (value * 86_400_000.0).round() as i64;
    if !fine {
        ms = (ms + 500) / 1000 * 1000;
    }
    let mut serial = ms / 86_400_000;
    let secs = ms / 1000 % 86_400;
    if from_1904 {
        serial += 1462;
    } else if serial < 60 {
        serial += 1; // Excel has a 29 February 1900.
    }
    let (year, month, day) = civil(serial - 25_569);
    let (hour, minute, second) = (secs / 3600, secs / 60 % 60, secs % 60);
    let two = |n: i64, width: usize| if width >= 2 { format!("{n:02}") } else { n.to_string() };
    let mut out = String::new();
    for p in parts {
        match &p.0 {
            Time::Text(t) => out.push_str(t),
            Time::Year(n) => out.push_str(&if *n <= 2 { format!("{:02}", year % 100) } else { year.to_string() }),
            Time::Month(n) => {
                let name = MONTHS[month - 1];
                match n {
                    1 | 2 => out.push_str(&two(i64::try_from(month).unwrap_or(1), *n)),
                    3 => out.push_str(&name[..3]),
                    5 => out.push_str(&name[..1]),
                    _ => out.push_str(name),
                }
            }
            Time::Day(n) => {
                let name = DAYS[usize::try_from((serial - 1).rem_euclid(7)).unwrap_or(0)];
                match n {
                    1 | 2 => out.push_str(&two(day, *n)),
                    3 => out.push_str(&name[..3]),
                    _ => out.push_str(name),
                }
            }
            Time::Hour(n) => out.push_str(&two(if half_day { (hour + 11) % 12 + 1 } else { hour }, *n)),
            Time::Minute(n) => out.push_str(&two(minute, *n)),
            Time::Second(n) => out.push_str(&two(second, *n)),
            Time::Fraction(n) => out.push_str(&format!(".{}", &format!("{:03}000", ms % 1000)[..(*n).min(6)])),
            Time::All(unit, n) => {
                let all = ms / 1000;
                out.push_str(&two(if *unit == 'h' { all / 3600 } else if *unit == 'm' { all / 60 } else { all }, *n));
            }
            Time::HalfDay => out.push_str(if hour < 12 { "AM" } else { "PM" }),
        }
    }
    Some(out.trim().into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn show(code: &str, v: f64) -> String {
        Format::parse(code).show(v, false)
    }

    #[test]
    fn numbers() {
        assert_eq!(show("General", 0.1 + 0.2), "0.3");
        assert_eq!(show("General", 9_876_543_210.0), "9876543210");
        assert_eq!(show("General", 1.5e20), "1.5E+20");
        assert_eq!(show("0", 2.5), "3");
        assert_eq!(show("0.00", 1.005), "1.01");
        assert_eq!(show("0.00", -0.001), "0.00");
        assert_eq!(show("#,##0.00", 1_234_567.891), "1,234,567.89");
        assert_eq!(show("#,##0", -1234.0), "-1,234");
        assert_eq!(show("0.##", 1.5), "1.5");
        assert_eq!(show("0%", 0.256), "26%");
        assert_eq!(show("0.0%", 0.2564), "25.6%");
        assert_eq!(show("0.00E+00", 123_456.0), "1.23E+05");
        assert_eq!(show("00000", 42.0), "00042");
        assert_eq!(show("#,##0,", 1_234_567.0), "1,235");
        assert_eq!(show("000-0000", 5_551_234.0), "555-1234");
        assert_eq!(show("# ?/?", 0.5), "0.5");
    }

    #[test]
    fn money_and_sections() {
        assert_eq!(show("[$₹-4009]\\ #,##0.00", 1500.0), "₹ 1,500.00");
        assert_eq!(show("\"$\"#,##0_);[Red]\\(\"$\"#,##0\\)", -1500.0), "($1,500)");
        let accounts = "_(* #,##0.00_);_(* \\(#,##0.00\\);_(* \"-\"??_);_(@_)";
        assert_eq!([show(accounts, 12.0), show(accounts, -12.0), show(accounts, 0.0)], ["12.00", "(12.00)", "-"]);
        let lakhs = "[>=10000000]##\\,##\\,##\\,##0;[>=100000]##\\,##\\,##0;##,##0";
        assert_eq!([show(lakhs, 12_345_678.0), show(lakhs, 1_234_567.0), show(lakhs, 1234.0)], ["1,23,45,678", "12,34,567", "1,234"]);
        assert!(Format::parse("\"AED \"0").needs_key());
        assert!(!Format::parse("#,##0.00").needs_key());
        assert!(!Format::parse("0%").needs_key());
    }

    #[test]
    fn dates_and_times() {
        // 46384 is 28 December 2026, a Monday.
        assert_eq!(show(built_in(14), 46_384.0), "2026-12-28");
        assert_eq!(show("dd/mm/yyyy", 46_384.0), "28/12/2026");
        assert_eq!(show("dddd, d mmmm yy", 46_384.0), "Monday, 28 December 26");
        assert_eq!(show("[$-409]d-mmm-yy;@", 46_384.0), "28-Dec-26");
        assert_eq!(show("yyyy-mm-dd hh:mm:ss", 46_384.75), "2026-12-28 18:00:00");
        assert_eq!(show("m/d/yy h:mm AM/PM", 46_384.0), "12/28/26 12:00 AM");
        assert_eq!(show("h:mm AM/PM", 0.5625), "1:30 PM");
        assert_eq!(show("[h]:mm", 1.5), "36:00");
        assert_eq!(show("mm:ss.0", 0.000_706_018_5), "01:01.0");
        // Rounds up into the next day, never to 24:00 or :60.
        assert_eq!(show("yyyy-mm-dd hh:mm:ss", 46_383.999_999_9), "2026-12-28 00:00:00");
        assert_eq!(show("yyyy-mm-dd", 1.0), "1900-01-01");
        assert_eq!(show("yyyy-mm-dd", 61.0), "1900-03-01");
        assert_eq!(show("yyyy-mm-dd", -5.0), "-5");
        assert_eq!(Format::parse("yyyy-mm-dd").show(0.0, true), "1904-01-01");
        assert!(Format::parse("dd/mm/yyyy").is_date());
        assert!(!Format::parse("#,##0 \"days\"").is_date());
        assert!(!Format::parse("[Red]General").is_date());
    }
}

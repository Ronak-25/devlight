//! Excel workbooks (.xlsx, .xlsm and the templates) for the viewer: text and looks of the cells.
//!
//! One sheet at a time is read, as a stream: neither the packed nor the unpacked file is ever
//! held whole, and nothing stays in memory once a sheet was sent to the page.

mod format;
mod look;
mod refs;
mod zip;

use std::collections::{BTreeMap, HashMap};
use std::fs::File;
use std::io::{BufRead, Read, Seek, SeekFrom};
use std::path::Path;

use quick_xml::events::{BytesStart, Event};
use quick_xml::{Reader, XmlVersion};
use serde::Serialize;

use crate::error::{AppError, AppResult};
use format::Format;
use look::{Look, Styles};
use refs::column_of;
use zip::Zip;

const MAX_FILE: u64 = 100 * 1024 * 1024;
/// What one sheet sends to the page at most. The rest is left out, and the page says so.
const MAX_CELLS: usize = 1_000_000;
const MAX_COLUMNS: usize = 1024;
/// Merged cells, links and formulas: more than people put in by hand.
const MAX_EXTRAS: usize = 100_000;
/// The text that cells share.
const MAX_TEXT: usize = 200 * 1024 * 1024;

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Sheet {
    /// The workbook's visible sheets, and which of them this is.
    names: Vec<String>,
    shown: usize,
    /// Only rows with something in them, each up to its last filled cell.
    rows: Vec<Vec<String>>,
    /// For each of them, which of `looks` its cells have. May end before the row does.
    styles: Vec<Vec<u16>>,
    /// The first is a plain cell.
    looks: Vec<Look>,
    /// The number of each row in Excel.
    lines: Vec<u32>,
    width: usize,
    /// Rows or columns were left out.
    more: bool,
    keys: Vec<Keys>,
    /// From and to (columns from 0), and the width in characters: 0 is hidden.
    columns: Vec<(usize, usize, f64)>,
    /// Rows with a height of their own, in points: 0 is hidden.
    heights: Vec<(u32, f64)>,
    usual_width: Option<f64>,
    usual_height: Option<f64>,
    /// First row, first column, last row, last column. Rows are from 1, columns from 0.
    merged: Vec<(u32, usize, u32, usize)>,
    /// Rows and columns that stay in place.
    frozen: (u32, usize),
    /// The row with the filter buttons.
    filter: Option<u32>,
    no_grid: bool,
    /// Row, column and the formula or address.
    formulas: Vec<(u32, usize, String)>,
    links: Vec<(u32, usize, String)>,
}

/// For a column of dates or money: what its rows sort by, as their text does not say it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Keys {
    column: usize,
    dates: bool,
    /// One per row; short when the last rows have none.
    values: Vec<Option<f64>>,
}

fn damaged() -> AppError {
    AppError::Unsupported("The workbook is damaged or was not saved completely.".into())
}

#[allow(clippy::needless_pass_by_value)] // for map_err
fn xml_error(e: quick_xml::Error) -> AppError {
    log::info!("workbook: {e}");
    damaged()
}

/// `sheet`: which of the visible sheets; none is the one that was open when it was saved.
/// `None`: this is a text file with an Excel name, as some websites export.
pub fn read(path: &Path, sheet: Option<usize>) -> AppResult<Option<Sheet>> {
    let mut file = File::open(path)?;
    let size = file.metadata()?.len();
    if size > MAX_FILE {
        return Err(AppError::Unsupported(format!("The workbook is too large to show ({} MB, limit {} MB).", size / 1_048_576, MAX_FILE / 1_048_576)));
    }
    let mut start = Vec::new();
    (&file).take(8 * 1024).read_to_end(&mut start)?;
    if start.starts_with(b"\xD0\xCF\x11\xE0") {
        return Err(AppError::Unsupported(if is_locked(&mut file)? {
            "This workbook is protected with a password.".into()
        } else {
            "This is the old Excel format (.xls). Open it in Excel, Numbers or Google Sheets and save it as .xlsx.".into()
        }));
    }
    if !start.starts_with(b"PK") {
        return if start.contains(&0) || start.is_empty() { Err(damaged()) } else { Ok(None) };
    }
    let mut zip = Zip::open(file)?;
    let book = workbook(&mut zip)?;
    let shown = sheet.unwrap_or(book.active).min(book.sheets.len().saturating_sub(1));
    let Some((_, part)) = book.sheets.get(shown) else {
        return Err(AppError::Unsupported("This workbook has no sheet with cells.".into()));
    };
    let strings = match &book.strings {
        Some(part) => shared_strings(&mut zip, part)?,
        None => Strings::default(),
    };
    let styles = look::styles(&mut zip, book.styles.as_deref(), book.theme.as_deref())?;
    let targets = links(&mut zip, part)?;
    let mut out = cells(zip.read(part)?.ok_or_else(damaged)?, &strings, &styles, &targets, book.from_1904, MAX_CELLS)?;
    out.shown = shown;
    out.names = book.sheets.into_iter().map(|(name, _)| name).collect();
    Ok(Some(out))
}

/// Whether an old-style container holds an encrypted new workbook: it names the part so.
fn is_locked(file: &mut File) -> AppResult<bool> {
    file.seek(SeekFrom::Start(0))?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    let name: Vec<u8> = "EncryptedPackage".encode_utf16().flat_map(u16::to_le_bytes).collect();
    Ok(bytes.windows(name.len()).any(|w| w == name))
}

// ---------------------------------------------------------------------------------------------
// XML

fn attr(e: &BytesStart, name: &str) -> Option<String> {
    let a = e.try_get_attribute(name).ok()??;
    match a.normalized_value(XmlVersion::default()) {
        Ok(v) => Some(v.into_owned()),
        Err(_) => Some(a.value.into_owned()),
    }
}

/// `r:id`, whatever the file calls the namespace.
fn attr_id(e: &BytesStart) -> Option<String> {
    let found = e.attributes().with_checks(false).flatten().find(|a| a.key.as_ref().ends_with(":id"))?;
    Some(found.value.into_owned())
}

fn is_on(e: &BytesStart, name: &str) -> bool {
    matches!(attr(e, name).as_deref(), Some("1" | "true"))
}

fn local(name: &str) -> &str {
    name.rsplit_once(':').map_or(name, |(_, n)| n)
}

/// Calls `on` for every element that opens (also when it is empty).
fn each(source: Box<dyn BufRead + '_>, mut on: impl FnMut(&str, &BytesStart)) -> AppResult<()> {
    let mut xml = Reader::from_reader(source);
    let mut buf = Vec::new();
    loop {
        match xml.read_event_into(&mut buf).map_err(xml_error)? {
            Event::Start(e) | Event::Empty(e) => on(local(e.name().as_ref()), &e),
            Event::Eof => return Ok(()),
            _ => {}
        }
        buf.clear();
    }
}

/// Adds an event's text, with `&amp;` and the like read.
fn add_text(out: &mut String, event: &Event) {
    match event {
        Event::Text(t) => out.push_str(t),
        Event::CData(t) => out.push_str(t),
        Event::GeneralRef(r) => match r.resolve_char_ref() {
            Ok(Some(c)) => out.push(c),
            _ => out.push_str(match r.as_ref() {
                "amp" => "&",
                "lt" => "<",
                "gt" => ">",
                "quot" => "\"",
                "apos" => "'",
                _ => "",
            }),
        },
        _ => {}
    }
}

// ---------------------------------------------------------------------------------------------
// The workbook

struct Workbook {
    /// Name and part of every visible worksheet.
    sheets: Vec<(String, String)>,
    active: usize,
    from_1904: bool,
    strings: Option<String>,
    styles: Option<String>,
    theme: Option<String>,
}

/// A part's links: id to (kind, part).
fn links(zip: &mut Zip, part: &str) -> AppResult<HashMap<String, (String, String)>> {
    let (folder, name) = part.rsplit_once('/').unwrap_or(("", part));
    let list = if folder.is_empty() { format!("_rels/{name}.rels") } else { format!("{folder}/_rels/{name}.rels") };
    let mut out = HashMap::new();
    if let Some(source) = zip.read(&list)? {
        each(source, |tag, e| {
            if let ("Relationship", Some(id), Some(kind), Some(to)) = (tag, attr(e, "Id"), attr(e, "Type"), attr(e, "Target")) {
                let kind = kind.rsplit('/').next().unwrap_or_default().to_owned();
                let outside = attr(e, "TargetMode").as_deref() == Some("External");
                out.insert(id, (kind, if outside { to } else { resolve(folder, &to) }));
            }
        })?;
    }
    Ok(out)
}

/// A link's target from the folder of the part it is in.
fn resolve(folder: &str, target: &str) -> String {
    if let Some(from_top) = target.strip_prefix('/') {
        return from_top.into();
    }
    let mut at: Vec<&str> = folder.split('/').filter(|s| !s.is_empty()).collect();
    for step in target.split('/') {
        match step {
            "." | "" => {}
            ".." => {
                at.pop();
            }
            s => at.push(s),
        }
    }
    at.join("/")
}

fn workbook(zip: &mut Zip) -> AppResult<Workbook> {
    let main = links(zip, "")?.into_values().find(|(kind, _)| kind == "officeDocument").map_or_else(|| "xl/workbook.xml".to_owned(), |(_, part)| part);
    if main.ends_with(".bin") {
        return Err(AppError::Unsupported("This is a binary Excel workbook (.xlsb). Save it as .xlsx to see it here.".into()));
    }
    if zip.has("Index/Document.iwa") {
        return Err(AppError::Unsupported("This is an Apple Numbers file with an Excel name. In Numbers, choose File > Export To > Excel.".into()));
    }
    if !zip.has(&main) {
        return Err(AppError::Unsupported("This file is not an Excel workbook.".into()));
    }
    let parts = links(zip, &main)?;
    let part_of = |kind: &str| parts.values().find(|(k, part)| k == kind && zip.has(part)).map(|(_, part)| part.clone());
    let mut book = Workbook { sheets: Vec::new(), active: 0, from_1904: false, strings: part_of("sharedStrings"), styles: part_of("styles"), theme: part_of("theme") };
    let mut active = 0;
    let mut at = 0;
    each(zip.read(&main)?.ok_or_else(damaged)?, |tag, e| match tag {
        "workbookPr" => book.from_1904 = is_on(e, "date1904"),
        "workbookView" => active = attr(e, "activeTab").and_then(|n| n.parse().ok()).unwrap_or(0),
        "sheet" => {
            let visible = !matches!(attr(e, "state").as_deref(), Some("hidden" | "veryHidden"));
            if let Some((_, part)) = attr_id(e).and_then(|id| parts.get(&id)).filter(|(kind, _)| visible && kind == "worksheet") {
                if at == active {
                    book.active = book.sheets.len();
                }
                book.sheets.push((attr(e, "name").unwrap_or_default(), part.clone()));
            }
            at += 1;
        }
        _ => {}
    })?;
    Ok(book)
}

/// The texts cells share, one after the other in one piece of memory.
#[derive(Default)]
struct Strings {
    all: String,
    ends: Vec<usize>,
}

impl Strings {
    fn get(&self, i: usize) -> &str {
        let from = if i == 0 { 0 } else { self.ends.get(i - 1).copied().unwrap_or(0) };
        self.ends.get(i).map_or("", |to| &self.all[from..*to])
    }
}

fn shared_strings(zip: &mut Zip, part: &str) -> AppResult<Strings> {
    let mut out = Strings::default();
    let Some(source) = zip.read(part)? else { return Ok(out) };
    let mut xml = Reader::from_reader(source);
    let mut buf = Vec::new();
    let (mut in_text, mut in_reading) = (false, false);
    loop {
        match xml.read_event_into(&mut buf).map_err(xml_error)? {
            Event::Start(e) => match local(e.name().as_ref()) {
                "t" => in_text = true,
                // How to pronounce the text (Japanese), beside the text itself.
                "rPh" => in_reading = true,
                _ => {}
            },
            Event::End(e) => match local(e.name().as_ref()) {
                "t" => in_text = false,
                "rPh" => in_reading = false,
                "si" => out.ends.push(out.all.len()),
                _ => {}
            },
            Event::Empty(e) if local(e.name().as_ref()) == "si" => out.ends.push(out.all.len()),
            Event::Eof => return Ok(out),
            event if in_text && !in_reading => add_text(&mut out.all, &event),
            _ => {}
        }
        if out.all.len() > MAX_TEXT {
            return Err(AppError::Unsupported("The workbook has too much text to show.".into()));
        }
        buf.clear();
    }
}

// ---------------------------------------------------------------------------------------------
// Cells

#[derive(Default)]
struct Cell {
    column: usize,
    kind: String,
    style: usize,
    value: String,
}

/// Looks by number, each only once: thousands of cells share a few.
struct Looks<'a> {
    styles: &'a Styles,
    known: HashMap<(usize, Kind), u16>,
    all: HashMap<Look, u16>,
    list: Vec<Look>,
}

/// What decides where a text goes when its style does not.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Kind {
    Text,
    Number,
    /// TRUE, FALSE and errors.
    Word,
}

impl<'a> Looks<'a> {
    fn new(styles: &'a Styles) -> Self {
        Self { styles, known: HashMap::new(), all: HashMap::from([(Look::default(), 0)]), list: vec![Look::default()] }
    }

    fn add(&mut self, look: Look) -> u16 {
        if let Some(id) = self.all.get(&look) {
            return *id;
        }
        let Ok(id) = u16::try_from(self.list.len()) else { return 0 };
        self.all.insert(look.clone(), id);
        self.list.push(look);
        id
    }

    fn of(&mut self, style: usize, kind: Kind) -> u16 {
        if let Some(id) = self.known.get(&(style, kind)) {
            return *id;
        }
        let mut look = self.styles.cells.get(style).map(|(_, look)| look.clone()).unwrap_or_default();
        if !self.styles.placed.get(style).copied().unwrap_or(false) {
            look.across = match kind {
                Kind::Text => None,
                Kind::Number => Some("right"),
                Kind::Word => Some("center"),
            };
        }
        let id = self.add(look);
        self.known.insert((style, kind), id);
        id
    }

    fn is_seen(&self, id: u16) -> bool {
        self.list.get(usize::from(id)).is_some_and(Look::is_seen)
    }
}

/// `highlight cells that are …`: a comparison with a fixed value, and the look it gives.
struct Rule {
    ranges: Vec<(u32, usize, u32, usize)>,
    order: i64,
    change: usize,
    operator: String,
    values: Vec<String>,
}

impl Rule {
    fn fits(&self, text: &str) -> bool {
        let Some(first) = self.values.first() else { return false };
        if let Some(word) = first.strip_prefix('"').and_then(|w| w.strip_suffix('"')) {
            let same = text.to_lowercase() == word.replace("\"\"", "\"").to_lowercase();
            return match self.operator.as_str() {
                "equal" => same,
                "notEqual" => !same,
                _ => false,
            };
        }
        let number = |t: &str| match t.trim().strip_suffix('%') {
            Some(t) => t.replace(',', "").parse::<f64>().ok().map(|n| n / 100.0),
            None => t.trim().replace(',', "").parse::<f64>().ok(),
        };
        let (Some(v), Some(a)) = (number(text), number(first)) else { return false };
        let b = self.values.get(1).and_then(|t| number(t));
        #[allow(clippy::float_cmp)] // both are read from text
        match self.operator.as_str() {
            "equal" => v == a,
            "notEqual" => v != a,
            "greaterThan" => v > a,
            "greaterThanOrEqual" => v >= a,
            "lessThan" => v < a,
            "lessThanOrEqual" => v <= a,
            "between" => b.is_some_and(|b| v >= a.min(b) && v <= a.max(b)),
            "notBetween" => b.is_some_and(|b| v < a.min(b) || v > a.max(b)),
            _ => false,
        }
    }
}

fn number_in(e: &BytesStart, name: &str) -> Option<f64> {
    attr(e, name)?.parse().ok().filter(|n: &f64| n.is_finite() && *n >= 0.0)
}

/// The settings of a sheet that are elements of their own, around its cells.
fn setting(out: &mut Sheet, rules: &mut Vec<Rule>, targets: &HashMap<String, (String, String)>, tag: &str, e: &BytesStart) {
    let place = |name: &str| attr(e, name).and_then(|r| refs::range(&r));
    match tag {
        "sheetView" => out.no_grid = matches!(attr(e, "showGridLines").as_deref(), Some("0" | "false")),
        "pane" if attr(e, "state").is_some_and(|s| s.starts_with("frozen")) => {
            let split = |name| attr(e, name).and_then(|n| n.parse::<f64>().ok()).map_or(0, |n| n.clamp(0.0, 1000.0) as u16);
            out.frozen = (u32::from(split("ySplit")), usize::from(split("xSplit")));
        }
        "sheetFormatPr" => {
            out.usual_height = number_in(e, "defaultRowHeight");
            out.usual_width = number_in(e, "defaultColWidth");
        }
        "col" => {
            let at = |name| attr(e, name).and_then(|n| n.parse::<usize>().ok());
            if let (Some(from), Some(to)) = (at("min"), at("max")) {
                let width = if is_on(e, "hidden") { Some(0.0) } else { number_in(e, "width") };
                if let (Some(width), true) = (width, (1..=MAX_COLUMNS).contains(&from)) {
                    out.columns.push((from - 1, to.min(MAX_COLUMNS) - 1, width));
                }
            }
        }
        "autoFilter" => out.filter = place("ref").map(|r| r.0),
        "mergeCell" if out.merged.len() < MAX_EXTRAS => out.merged.extend(place("ref").filter(|r| r.1 < MAX_COLUMNS)),
        "hyperlink" if out.links.len() < MAX_EXTRAS => {
            let to = attr_id(e).and_then(|id| targets.get(&id)).map(|(_, to)| to.clone());
            if let (Some(to), Some((row, column, _, _))) = (to, place("ref")) {
                if ["https://", "http://", "mailto:"].iter().any(|s| to.starts_with(s)) {
                    out.links.push((row, column, to));
                }
            }
        }
        "conditionalFormatting" => {
            let ranges = attr(e, "sqref").unwrap_or_default().split_whitespace().filter_map(refs::range).collect();
            rules.push(Rule { ranges, order: 0, change: usize::MAX, operator: String::new(), values: Vec::new() });
        }
        "cfRule" => {
            let Some(last) = rules.last() else { return };
            let ranges = last.ranges.clone();
            // The first rule of a list takes the place that was made for its ranges.
            if last.change == usize::MAX && last.operator.is_empty() {
                rules.pop();
            }
            let known = attr(e, "type").as_deref() == Some("cellIs");
            rules.push(Rule {
                ranges,
                order: attr(e, "priority").and_then(|n| n.parse().ok()).unwrap_or(0),
                change: attr(e, "dxfId").and_then(|n| n.parse().ok()).filter(|_| known).unwrap_or(usize::MAX),
                operator: attr(e, "operator").unwrap_or_else(|| "-".into()),
                values: Vec::new(),
            });
        }
        _ => {}
    }
}

/// Text that is being read: of a cell's value, its formula, or a rule's value.
#[derive(PartialEq, Clone, Copy)]
enum In {
    Nothing,
    Value,
    Formula,
    Rule,
}

fn cells(source: Box<dyn BufRead + '_>, strings: &Strings, styles: &Styles, targets: &HashMap<String, (String, String)>, from_1904: bool, limit: usize) -> AppResult<Sheet> {
    let mut xml = Reader::from_reader(source);
    let mut buf = Vec::new();
    let mut out = Sheet::default();
    let mut looks = Looks::new(styles);
    let mut rules: Vec<Rule> = Vec::new();
    let mut keys: BTreeMap<usize, Keys> = BTreeMap::new();
    let mut row: Vec<String> = Vec::new();
    let mut row_looks: Vec<u16> = Vec::new();
    let mut line = 0;
    let mut next_column = 0;
    let mut cell: Option<Cell> = None;
    let mut within = In::Nothing;
    let mut in_reading = false;
    let mut formula = String::new();
    // Formulas that later cells share: where each stands, and its text.
    let mut shared: HashMap<String, (u32, usize, String)> = HashMap::new();
    let mut share: Option<String> = None;
    let mut count = 0;
    loop {
        let event = xml.read_event_into(&mut buf).map_err(xml_error)?;
        // An empty element is one that opens and closes: only here for what is in a row.
        let empty = matches!(event, Event::Empty(_));
        match event {
            Event::Start(e) | Event::Empty(e) => match local(e.name().as_ref()) {
                "row" => {
                    line = attr(&e, "r").and_then(|n| n.parse().ok()).unwrap_or(line + 1);
                    next_column = 0;
                    let height = if is_on(&e, "hidden") { Some(0.0) } else { number_in(&e, "ht") };
                    if let (Some(height), false) = (height, count >= limit) {
                        out.heights.push((line, height));
                    }
                }
                "c" => {
                    let column = attr(&e, "r").and_then(|n| column_of(&n)).unwrap_or(next_column);
                    next_column = column + 1;
                    let style = attr(&e, "s").and_then(|n| n.parse().ok()).unwrap_or(0);
                    let new = Cell { column, kind: attr(&e, "t").unwrap_or_default(), style, value: String::new() };
                    if count >= limit {
                        out.more = true;
                    } else if empty {
                        put(&new, &mut out, &mut row, &mut row_looks, &mut looks, &mut keys, &mut count, strings, from_1904);
                    } else {
                        cell = Some(new);
                    }
                }
                "v" | "t" if !empty => within = In::Value,
                "rPh" if !empty => in_reading = true,
                "f" => {
                    let id = (attr(&e, "t").as_deref() == Some("shared")).then(|| attr(&e, "si").unwrap_or_default());
                    if let (true, Some(id), Some(cell)) = (empty, &id, &cell) {
                        // Shares a formula that is written at another cell.
                        if let Some(text) = shared.get(id).and_then(|(r, c, text)| refs::moved(text, i64::from(line) - i64::from(*r), distance(*c, cell.column))) {
                            if out.formulas.len() < MAX_EXTRAS {
                                out.formulas.push((line, cell.column, text));
                            }
                        }
                    }
                    if !empty {
                        share = id;
                        formula.clear();
                        within = In::Formula;
                    }
                }
                "formula" if !empty => {
                    if let Some(rule) = rules.last_mut() {
                        rule.values.push(String::new());
                        within = In::Rule;
                    }
                }
                tag => setting(&mut out, &mut rules, targets, tag, &e),
            },
            Event::End(e) => match local(e.name().as_ref()) {
                "v" | "t" | "formula" => within = In::Nothing,
                "rPh" => in_reading = false,
                "f" => {
                    within = In::Nothing;
                    if let Some(cell) = &cell {
                        // (Some programs write the shared formula's cells with an open element, too.)
                        let text = match share.take() {
                            Some(id) if formula.is_empty() => shared.get(&id).and_then(|(r, c, text)| refs::moved(text, i64::from(line) - i64::from(*r), distance(*c, cell.column))),
                            Some(id) => {
                                shared.insert(id, (line, cell.column, formula.clone()));
                                Some(formula.clone())
                            }
                            None => Some(formula.clone()),
                        };
                        if let (Some(text), true) = (text, out.formulas.len() < MAX_EXTRAS) {
                            out.formulas.push((line, cell.column, text));
                        }
                    }
                }
                "c" => {
                    if let Some(cell) = cell.take() {
                        put(&cell, &mut out, &mut row, &mut row_looks, &mut looks, &mut keys, &mut count, strings, from_1904);
                    }
                }
                "row" if !row.is_empty() || !row_looks.is_empty() => {
                    out.width = out.width.max(row.len()).max(row_looks.len());
                    out.rows.push(std::mem::take(&mut row));
                    out.styles.push(std::mem::take(&mut row_looks));
                    out.lines.push(line);
                }
                _ => {}
            },
            Event::Eof => break,
            event => {
                let to = match within {
                    In::Value if !in_reading => cell.as_mut().map(|c| &mut c.value),
                    In::Formula => Some(&mut formula),
                    In::Rule => rules.last_mut().and_then(|r| r.values.last_mut()),
                    _ => None,
                };
                if let Some(to) = to {
                    add_text(to, &event);
                }
            }
        }
        buf.clear();
    }
    apply(&mut out, &mut looks, rules);
    out.looks = looks.list;
    out.keys = keys.into_values().collect();
    Ok(out)
}

fn distance(from: usize, to: usize) -> i64 {
    i64::try_from(to).unwrap_or(0) - i64::try_from(from).unwrap_or(0)
}

#[allow(clippy::too_many_arguments)] // the state of `cells`
fn put(cell: &Cell, out: &mut Sheet, row: &mut Vec<String>, row_looks: &mut Vec<u16>, looks: &mut Looks, keys: &mut BTreeMap<usize, Keys>, count: &mut usize, strings: &Strings, from_1904: bool) {
    let (text, key, kind) = shown(cell, strings, looks.styles, from_1904);
    let look = looks.of(cell.style, kind);
    if text.is_empty() && !looks.is_seen(look) {
        return;
    }
    if cell.column >= MAX_COLUMNS {
        out.more |= !text.is_empty();
        return;
    }
    *count += 1;
    if look != 0 {
        if row_looks.len() <= cell.column {
            row_looks.resize(cell.column + 1, 0);
        }
        row_looks[cell.column] = look;
    }
    if text.is_empty() {
        return;
    }
    if row.len() <= cell.column {
        row.resize(cell.column + 1, String::new());
    }
    row[cell.column] = text;
    if let Some((key, dates)) = key {
        let column = keys.entry(cell.column).or_insert_with(|| Keys { column: cell.column, dates, values: Vec::new() });
        column.values.resize(out.rows.len(), None);
        column.values.push(Some(key));
    }
}

/// Conditional formats, the most important (the lowest number) last, so that it wins.
fn apply(out: &mut Sheet, looks: &mut Looks, mut rules: Vec<Rule>) {
    rules.sort_by_key(|r| std::cmp::Reverse(r.order));
    for rule in &rules {
        let Some(change) = looks.styles.changes.get(rule.change) else { continue };
        for (top, left, bottom, right) in &rule.ranges {
            let from = out.lines.partition_point(|l| l < top);
            let to = out.lines.partition_point(|l| l <= bottom);
            for at in from..to {
                for column in *left..=(*right).min(out.width.saturating_sub(1)) {
                    if !out.rows[at].get(column).is_some_and(|t| !t.is_empty() && rule.fits(t)) {
                        continue;
                    }
                    let styles = &mut out.styles[at];
                    if styles.len() <= column {
                        styles.resize(column + 1, 0);
                    }
                    let had = &looks.list[usize::from(styles[column])];
                    let new = had.with(change);
                    styles[column] = looks.add(new);
                }
            }
        }
    }
}

/// A cell's text, and what it sorts by when its text does not say (with whether that is a date).
fn shown(cell: &Cell, strings: &Strings, styles: &Styles, from_1904: bool) -> (String, Option<(f64, bool)>, Kind) {
    let value = cell.value.as_str();
    let mut kind = Kind::Text;
    let text = match cell.kind.as_str() {
        "s" => value.trim().parse().map_or("", |i| strings.get(i)).to_owned(),
        "b" if !value.is_empty() => {
            kind = Kind::Word;
            if value.trim() == "1" { "TRUE" } else { "FALSE" }.to_owned()
        }
        "e" => {
            kind = Kind::Word;
            value.to_owned()
        }
        "d" => value.trim_end_matches("T00:00:00").replacen('T', " ", 1),
        "str" | "inlineStr" => value.to_owned(),
        _ => {
            let Ok(number) = value.trim().parse::<f64>() else { return (value.to_owned(), None, kind) };
            let format = styles.cells.get(cell.style).map_or(&Format::General, |(f, _)| f);
            let key = format.needs_key().then(|| (number, format.is_date()));
            return (format.show(number, from_1904), key, Kind::Number);
        }
    };
    // Carriage returns, and how a workbook writes them.
    let text = if text.contains("_x000D_") { text.replace("_x000D_", "") } else { text };
    (if text.contains('\r') { text.replace("\r\n", "\n").replace('\r', "\n") } else { text }, None, kind)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    /// A workbook from its parts, stored without packing (`packed`: with).
    fn book(dir: &Path, name: &str, parts: &[(&str, &str)], packed: bool) -> std::path::PathBuf {
        let mut out = Vec::new();
        let mut list = Vec::new();
        for (name, text) in parts {
            let data = if packed {
                let mut z = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
                z.write_all(text.as_bytes()).unwrap();
                z.finish().unwrap()
            } else {
                text.as_bytes().to_vec()
            };
            let at = u32::try_from(out.len()).unwrap();
            let mut head = Vec::new();
            head.extend([20, 0, 0, 0, if packed { 8 } else { 0 }, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
            head.extend(u32::try_from(data.len()).unwrap().to_le_bytes());
            head.extend(u32::try_from(text.len()).unwrap().to_le_bytes());
            head.extend(u16::try_from(name.len()).unwrap().to_le_bytes());
            head.extend([0, 0]);
            out.extend(b"PK\x03\x04");
            out.extend(&head);
            out.extend(name.as_bytes());
            out.extend(&data);
            list.extend(b"PK\x01\x02\x14\x00");
            list.extend(&head);
            list.extend([0; 10]);
            list.extend(at.to_le_bytes());
            list.extend(name.as_bytes());
        }
        let at = u32::try_from(out.len()).unwrap();
        let count = u16::try_from(parts.len()).unwrap().to_le_bytes();
        out.extend(&list);
        out.extend(b"PK\x05\x06\0\0\0\0");
        out.extend(count);
        out.extend(count);
        out.extend(u32::try_from(list.len()).unwrap().to_le_bytes());
        out.extend(at.to_le_bytes());
        out.extend([0, 0]);
        let path = dir.join(name);
        std::fs::write(&path, out).unwrap();
        path
    }

    const RELS: &str = r#"<Relationships><Relationship Id="rId1" Type="http://x/officeDocument" Target="xl/workbook.xml"/></Relationships>"#;
    const BOOK: &str = r#"<workbook xmlns:r="x"><bookViews><workbookView activeTab="2"/></bookViews><sheets>
        <sheet name="Orders &amp; more" sheetId="1" r:id="rId1"/><sheet name="Secret" sheetId="2" state="hidden" r:id="rId2"/><sheet name="Notes" sheetId="3" r:id="rId3"/>
        <sheet name="Chart" sheetId="4" r:id="rId6"/></sheets></workbook>"#;
    const BOOK_RELS: &str = r#"<Relationships><Relationship Id="rId1" Type="http://x/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://x/worksheet" Target="worksheets/sheet2.xml"/>
        <Relationship Id="rId3" Type="http://x/worksheet" Target="/xl/worksheets/sheet3.xml"/><Relationship Id="rId4" Type="http://x/sharedStrings" Target="sharedStrings.xml"/>
        <Relationship Id="rId5" Type="http://x/styles" Target="styles.xml"/><Relationship Id="rId6" Type="http://x/chartsheet" Target="chartsheets/sheet1.xml"/></Relationships>"#;
    const STRINGS: &str = r#"<sst><si><t>Order</t></si><si><r><t>Due </t></r><r><rPr><b/></rPr><t xml:space="preserve">date</t></r></si><si><t>漢字</t><rPh sb="0" eb="1"><t>かんじ</t></rPh></si><si/><si><t>Tom &amp; Jerry &#8377;</t></si></sst>"#;
    const STYLES: &str = r#"<styleSheet><numFmts count="1"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/></numFmts><cellStyleXfs><xf numFmtId="9"/></cellStyleXfs>
        <cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="4"/></cellXfs><cellStyles/></styleSheet>"#;
    const SHEET1: &str = r#"<worksheet><cols><col min="1" max="2"/></cols><sheetData>
        <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="D1" t="s"><v>2</v></c></row>
        <row r="2"/>
        <row r="3"><c r="A3" t="s"><v>4</v></c><c r="B3" s="1"><v>46384</v></c><c r="C3" s="2"/><c r="D3" s="2"><f>A1*2</f><v>1234.5</v></c></row>
        <row r="4"><c r="A4" s="1"/></row>
        <row r="7"><c t="inlineStr"><is><t>typed</t></is></c><c t="b"><v>1</v></c><c t="e"><v>#DIV/0!</v></c><c t="str"><f>x</f><v>a_x000D_
b</v></c></row>
        </sheetData><pageMargins left="1"/></worksheet>"#;

    fn parts() -> Vec<(&'static str, &'static str)> {
        vec![
            ("_rels/.rels", RELS),
            ("xl/workbook.xml", BOOK),
            ("xl/_rels/workbook.xml.rels", BOOK_RELS),
            ("xl/sharedStrings.xml", STRINGS),
            ("xl/styles.xml", STYLES),
            ("xl/worksheets/sheet1.xml", SHEET1),
            ("xl/worksheets/sheet3.xml", "<worksheet><sheetData><row><c><v>7</v></c></row></sheetData></worksheet>"),
        ]
    }

    #[test]
    fn reads_a_workbook() {
        let dir = tempfile::tempdir().unwrap();
        for packed in [false, true] {
            let path = book(dir.path(), "a.xlsx", &parts(), packed);
            let s = read(&path, Some(0)).unwrap().unwrap();
            // Without the hidden sheet and the chart.
            assert_eq!(s.names, ["Orders & more", "Notes"]);
            assert_eq!(s.rows[0], ["Order", "Due date", "", "漢字"]);
            assert_eq!(s.rows[1], ["Tom & Jerry ₹", "28/12/2026", "", "1,234.50"]);
            assert_eq!(s.rows[2], ["typed", "TRUE", "#DIV/0!", "a\nb"]);
            assert_eq!((s.lines, s.width, s.more), (vec![1, 3, 7], 4, false));
            assert_eq!(s.keys.len(), 1);
            assert_eq!((s.keys[0].column, s.keys[0].dates, &s.keys[0].values), (1, true, &vec![None, Some(46_384.0)]));
            // The sheet that was open; a number past the last one is the last.
            let open = read(&path, None).unwrap().unwrap();
            assert_eq!((open.shown, open.rows), (1, vec![vec!["7".to_owned()]]));
            assert_eq!(read(&path, Some(9)).unwrap().unwrap().shown, 1);
        }
    }

    #[test]
    fn stops_at_the_limit() {
        let xml = "<sheetData><row><c><v>1</v></c><c><v>2</v></c></row><row><c><v>3</v></c></row></sheetData>";
        let s = cells(Box::new(xml.as_bytes()), &Strings::default(), &Styles::default(), &HashMap::new(), false, 2).unwrap();
        assert_eq!((s.rows.len(), s.more), (1, true));
        let wide = r#"<sheetData><row><c r="A1"><v>1</v></c><c r="XFD1"><v>2</v></c></row></sheetData>"#;
        let s = cells(Box::new(wide.as_bytes()), &Strings::default(), &Styles::default(), &HashMap::new(), false, 9).unwrap();
        assert_eq!((s.width, s.more), (1, true));
    }

    #[test]
    fn says_why_a_file_cannot_be_shown() {
        let dir = tempfile::tempdir().unwrap();
        let why = |name: &str, bytes: &[u8]| {
            let path = dir.path().join(name);
            std::fs::write(&path, bytes).unwrap();
            read(&path, None).map(|s| s.is_none()).map_err(|e| e.to_string())
        };
        let mut old = b"\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1".to_vec();
        assert!(why("old.xls", &old).unwrap_err().contains("old Excel format"));
        old.extend("EncryptedPackage".encode_utf16().flat_map(u16::to_le_bytes));
        assert!(why("locked.xlsx", &old).unwrap_err().contains("password"));
        assert_eq!(why("export.xls", b"<table><tr><td>1</td></tr></table>"), Ok(true));
        assert!(why("empty.xlsx", b"").unwrap_err().contains("damaged"));
        assert!(why("cut.xlsx", b"PK\x03\x04 and no end").unwrap_err().contains("damaged"));
        let whole = std::fs::read(book(dir.path(), "b.xlsx", &parts(), true)).unwrap();
        // Any byte changed: an answer or an error, never a crash.
        for at in 0..whole.len() {
            let mut bytes = whole.clone();
            bytes[at] ^= 0xFF;
            let _ = why("c.xlsx", &bytes);
        }
        let word = book(dir.path(), "d.xlsx", &[("word/document.xml", "<w/>")], false);
        assert!(read(&word, None).unwrap_err().to_string().contains("not an Excel workbook"));
        let numbers = book(dir.path(), "e.xlsx", &[("Index/Document.iwa", "x")], false);
        assert!(read(&numbers, None).unwrap_err().to_string().contains("Apple Numbers"));
    }

    #[test]
    fn links_from_a_folder() {
        assert_eq!(resolve("xl", "../a/./b.xml"), "a/b.xml");
    }

    #[test]
    fn reads_how_it_looks() {
        let dir = tempfile::tempdir().unwrap();
        let styles = r#"<styleSheet><fonts><font><sz val="11"/><color theme="1"/></font><font><b/><sz val="14"/><color rgb="FFFFFFFF"/></font></fonts>
            <fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1F4E78"/><bgColor indexed="64"/></patternFill></fill></fills>
            <borders><border><left/><right/></border><border><left style="thin"><color indexed="64"/></left><right/><top style="medium"><color rgb="FFFF0000"/></top></border></borders>
            <cellStyleXfs><xf fontId="1"/></cellStyleXfs>
            <cellXfs><xf/><xf fontId="1" fillId="2" borderId="0"><alignment horizontal="center" vertical="center" wrapText="1"/></xf><xf borderId="1"/></cellXfs>
            <dxfs><dxf><font><color rgb="FF006100"/></font><fill><patternFill><bgColor rgb="FFC6EFCE"/></patternFill></fill></dxf></dxfs></styleSheet>"#;
        let sheet = r#"<worksheet><sheetViews><sheetView showGridLines="0"><pane xSplit="1" ySplit="2" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>
            <cols><col min="1" max="1" width="20.5"/><col min="3" max="16384" hidden="1"/></cols><sheetData>
            <row r="1" ht="30"><c r="A1" s="1" t="inlineStr"><is><t>Head</t></is></c><c r="B1" s="1"/></row>
            <row r="2" hidden="1"><c r="A2"><v>1</v></c></row>
            <row r="3"><c r="A3" s="2"><f t="shared" ref="A3:A4" si="0">B3*2</f><v>5</v></c><c r="B3" t="str"><v>Pass</v></c></row>
            <row r="4"><c r="A4"><f t="shared" si="0"/><v>6</v></c><c r="B4" t="str"><v>Fail</v></c></row></sheetData>
            <autoFilter ref="A2:B4"/><mergeCells><mergeCell ref="A1:B1"/></mergeCells>
            <conditionalFormatting sqref="B3:B9"><cfRule type="expression" priority="1"><formula>x</formula></cfRule><cfRule type="cellIs" dxfId="0" priority="2" operator="equal"><formula>"pass"</formula></cfRule></conditionalFormatting>
            <hyperlinks><hyperlink ref="B4" r:id="l1"/><hyperlink ref="A4" location="Sheet2!A1"/></hyperlinks></worksheet>"#;
        let mut p = parts();
        p.retain(|(name, _)| !matches!(*name, "xl/styles.xml" | "xl/worksheets/sheet1.xml"));
        p.push(("xl/styles.xml", styles));
        p.push(("xl/worksheets/sheet1.xml", sheet));
        p.push(("xl/worksheets/_rels/sheet1.xml.rels", r#"<Relationships><Relationship Id="l1" Type="x/hyperlink" Target="https://example.com/a" TargetMode="External"/></Relationships>"#));
        let s = read(&book(dir.path(), "looks.xlsx", &p, true), Some(0)).unwrap().unwrap();
        let look = |row: usize, column: usize| &s.looks[usize::from(s.styles[row].get(column).copied().unwrap_or(0))];
        let head = look(0, 0);
        assert_eq!((head.bold, head.size, head.color.as_deref(), head.fill.as_deref()), (true, Some(140), Some("#ffffff"), Some("#1f4e78")));
        assert_eq!((head.across, head.down, head.wrap), (Some("center"), Some("center"), true));
        // A cell without text keeps its fill.
        assert_eq!((s.rows[0].len(), look(0, 1).fill.as_deref()), (1, Some("#1f4e78")));
        let edges = serde_json::to_value(&look(2, 0).edges).unwrap();
        assert_eq!(edges, serde_json::json!([{ "width": 2, "line": "solid", "color": "#ff0000" }, null, null, { "width": 1, "line": "solid" }]));
        assert_eq!(look(1, 0), &Look { across: Some("right"), ..Look::default() });
        assert_eq!((look(2, 1).fill.as_deref(), look(3, 1).fill.as_deref()), (Some("#c6efce"), None));
        assert_eq!(s.formulas, [(3, 0, "B3*2".into()), (4, 0, "B4*2".into())]);
        assert_eq!(s.links, [(4, 1, "https://example.com/a".into())]);
        assert_eq!((s.merged, s.frozen, s.filter, s.no_grid), (vec![(1, 0, 1, 1)], (2, 1), Some(2), true));
        assert_eq!(s.columns, [(0, 0, 20.5), (2, MAX_COLUMNS - 1, 0.0)]);
        assert_eq!((s.heights, s.usual_height), (vec![(1, 30.0), (2, 0.0)], Some(15.0)));
    }

    /// Reads every workbook in the folders of `EXCEL_FILES` (one per line), and says how long each took.
    #[test]
    #[ignore = "needs a folder with workbooks"]
    fn reads_real_workbooks() {
        let mut failed = 0;
        for (i, path) in std::env::var("EXCEL_FILES").unwrap().split('\n').filter(|p| !p.is_empty()).enumerate() {
            let start = std::time::Instant::now();
            match read(Path::new(path), None) {
                Ok(Some(s)) => {
                    println!("ok {} sheets, {} rows × {}, {} keys, {:?}", s.names.len(), s.rows.len(), s.width, s.keys.len(), start.elapsed());
                    // To compare with what another program reads.
                    if let Ok(dir) = std::env::var("EXCEL_OUT") {
                        std::fs::write(Path::new(&dir).join(format!("{i}.json")), serde_json::to_vec(&s).unwrap()).unwrap();
                    }
                }
                Ok(None) => println!("text file"),
                Err(e) => {
                    failed += 1;
                    println!("FAILED {e}");
                }
            }
        }
        assert_eq!(failed, 0);
    }
}

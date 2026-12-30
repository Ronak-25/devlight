//! How cells look: fonts, fills, borders and alignment, with a workbook's theme colours.

use std::collections::HashMap;

use quick_xml::events::BytesStart;
use serde::Serialize;

use super::format::{self, Format};
use super::zip::Zip;
use super::{attr, each, is_on};
use crate::error::AppResult;

/// What a cell shows besides its text. Only what differs from a plain cell is sent.
#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub struct Look {
    #[serde(skip_serializing_if = "is_false")]
    pub bold: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub italic: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub underline: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub strike: bool,
    /// The font's size in tenths of a point, when it is not the workbook's normal one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u32>,
    /// `#rrggbb`. None: the normal colour of text (black on paper).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill: Option<String>,
    /// `center` or `right`; `top` or `center`. None: left, and bottom.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub across: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub down: Option<&'static str>,
    #[serde(skip_serializing_if = "is_false")]
    pub wrap: bool,
    #[serde(skip_serializing_if = "is_zero")]
    pub indent: u32,
    /// Top, right, bottom, left.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub edges: Option<[Option<Edge>; 4]>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub struct Edge {
    width: u32,
    line: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    color: Option<String>,
}

#[allow(clippy::trivially_copy_pass_by_ref)] // the signature serde calls
fn is_false(b: &bool) -> bool {
    !*b
}

#[allow(clippy::trivially_copy_pass_by_ref)]
fn is_zero(n: &u32) -> bool {
    *n == 0
}

impl Look {
    /// Whether it shows in a cell without text.
    pub fn is_seen(&self) -> bool {
        self.fill.is_some() || self.edges.is_some()
    }

    /// With a conditional format's changes on top.
    pub fn with(&self, over: &Self) -> Self {
        let mut out = self.clone();
        out.bold |= over.bold;
        out.italic |= over.italic;
        out.strike |= over.strike;
        for (to, from) in [(&mut out.color, &over.color), (&mut out.fill, &over.fill)] {
            if from.is_some() {
                to.clone_from(from);
            }
        }
        out
    }
}

// ---------------------------------------------------------------------------------------------
// Colours

#[derive(Debug, Clone, PartialEq)]
enum Color {
    Rgb(String),
    Theme(usize, f64),
    Indexed(usize),
}

fn color_of(e: &BytesStart) -> Option<Color> {
    if let Some(rgb) = attr(e, "rgb") {
        // With or without the (unused) transparency in front.
        let hex = rgb.get(rgb.len().checked_sub(6)?..)?;
        return hex.bytes().all(|b| b.is_ascii_hexdigit()).then(|| Color::Rgb(hex.to_ascii_lowercase()));
    }
    if let Some(i) = attr(e, "theme").and_then(|n| n.parse().ok()) {
        return Some(Color::Theme(i, attr(e, "tint").and_then(|n| n.parse().ok()).unwrap_or(0.0)));
    }
    attr(e, "indexed").and_then(|n| n.parse().ok()).map(Color::Indexed)
}

/// Excel's colours by number, from 8 on; 0 to 7 are the same as 8 to 15.
const PALETTE: &str = "000000ffffffff000000ff000000ffffff00ff00ff00ffff800000008000000080808000800080008080c0c0c08080809999ff993366ffffccccffff660066ff80800066ccccccff000080ff00ffffff0000ffff8000808000000080800000ff00ccffccffffccffccffff9999ccffff99cccc99ffffcc993366ff33cccc99cc00ffcc00ff9900ff6600666699969696003366339966003300333300993300993366333399333333";

/// Office's own theme: light 1, dark 1, light 2, dark 2, the accents, links.
const THEME: [&str; 12] = ["ffffff", "000000", "e7e6e6", "44546a", "4472c4", "ed7d31", "a5a5a5", "ffc000", "5b9bd5", "70ad47", "0563c1", "954f72"];

struct Colors {
    theme: Vec<String>,
    palette: Vec<String>,
}

impl Colors {
    fn hex(&self, c: &Color) -> Option<String> {
        match c {
            Color::Rgb(hex) => Some(format!("#{hex}")),
            Color::Theme(i, tint) => Some(format!("#{}", tinted(self.theme.get(*i)?, *tint))),
            // 64 and 65 are "the window's colours".
            Color::Indexed(i) if *i >= 64 => None,
            Color::Indexed(i) => {
                if let Some(own) = self.palette.get(*i) {
                    return Some(format!("#{own}"));
                }
                let at = (if *i < 8 { *i } else { i - 8 }) * 6;
                PALETTE.get(at..at + 6).map(|hex| format!("#{hex}"))
            }
        }
    }

    /// Black text is the normal colour: on a dark background it is not black.
    fn ink(&self, c: Option<&Color>) -> Option<String> {
        self.hex(c?).filter(|hex| hex != "#000000")
    }
}

/// Lighter (above 0) or darker, by the lightness of the colour alone.
#[allow(clippy::many_single_char_names, clippy::cast_possible_truncation, clippy::cast_sign_loss)] // a colour's parts, 0 to 1
fn tinted(hex: &str, tint: f64) -> String {
    if tint == 0.0 {
        return hex.into();
    }
    let part = |i: usize| f64::from(u8::from_str_radix(hex.get(i..i + 2).unwrap_or("00"), 16).unwrap_or(0)) / 255.0;
    let (r, g, b) = (part(0), part(2), part(4));
    let (max, min) = (r.max(g).max(b), r.min(g).min(b));
    let (light, d) = (f64::midpoint(max, min), max - min);
    let sat = if d == 0.0 { 0.0 } else { d / (1.0 - (2.0 * light - 1.0).abs()) };
    let hue = if d == 0.0 {
        0.0
    } else if max == r {
        ((g - b) / d).rem_euclid(6.0)
    } else if max == g {
        (b - r) / d + 2.0
    } else {
        (r - g) / d + 4.0
    };
    let light = (if tint < 0.0 { light * (1.0 + tint) } else { light * (1.0 - tint) + tint }).clamp(0.0, 1.0);
    let c = (1.0 - (2.0 * light - 1.0).abs()) * sat;
    let x = c * (1.0 - (hue.rem_euclid(2.0) - 1.0).abs());
    let m = light - c / 2.0;
    let (r, g, b) = match hue as u8 {
        0 => (c, x, 0.0),
        1 => (x, c, 0.0),
        2 => (0.0, c, x),
        3 => (0.0, x, c),
        4 => (x, 0.0, c),
        _ => (c, 0.0, x),
    };
    let out = |v: f64| ((v + m) * 255.0).round() as u8;
    format!("{:02x}{:02x}{:02x}", out(r), out(g), out(b))
}

fn theme(zip: &mut Zip, part: Option<&str>) -> AppResult<Vec<String>> {
    let mut found: HashMap<String, String> = HashMap::new();
    if let Some(source) = part.map(|p| zip.read(p)).transpose()?.flatten() {
        let mut name = None;
        each(source, |tag, e| match tag {
            "dk1" | "lt1" | "dk2" | "lt2" | "accent1" | "accent2" | "accent3" | "accent4" | "accent5" | "accent6" | "hlink" | "folHlink" => name = Some(tag.to_owned()),
            "srgbClr" | "sysClr" => {
                if let (Some(name), Some(hex)) = (name.take(), attr(e, if tag == "sysClr" { "lastClr" } else { "val" })) {
                    if hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
                        found.insert(name, hex.to_ascii_lowercase());
                    }
                }
            }
            // The rest of a theme has colours of its own.
            "fontScheme" => name = None,
            _ => {}
        })?;
    }
    let names = ["lt1", "dk1", "lt2", "dk2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"];
    Ok(names.iter().zip(THEME).map(|(name, usual)| found.remove(*name).unwrap_or_else(|| usual.into())).collect())
}

// ---------------------------------------------------------------------------------------------
// Styles

#[derive(Default, Clone)]
struct Font {
    bold: bool,
    italic: bool,
    underline: bool,
    strike: bool,
    size: Option<u32>,
    color: Option<Color>,
}

#[derive(Default, Clone)]
struct Fill {
    pattern: Option<String>,
    front: Option<Color>,
    back: Option<Color>,
}

#[derive(Default, Clone)]
struct Side {
    style: String,
    color: Option<Color>,
}

#[derive(Default, Clone)]
struct Style {
    font: usize,
    fill: usize,
    border: usize,
    format: u32,
    across: String,
    down: String,
    wrap: bool,
    indent: u32,
}

#[derive(Default)]
pub struct Styles {
    /// Per cell style: its number format, and its look without what the kind of value decides.
    pub cells: Vec<(Format, Look)>,
    /// Whether `cells` says where the text goes; otherwise numbers go right.
    pub placed: Vec<bool>,
    /// The changes conditional formats make.
    pub changes: Vec<Look>,
}

/// The size in tenths of a point.
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)] // clamped
fn tenths(e: &BytesStart) -> Option<u32> {
    let size: f64 = attr(e, "val")?.parse().ok()?;
    Some((size.clamp(1.0, 409.0) * 10.0).round() as u32)
}

pub fn styles(zip: &mut Zip, part: Option<&str>, theme_part: Option<&str>) -> AppResult<Styles> {
    let theme = theme(zip, theme_part)?;
    let Some(source) = part.map(|p| zip.read(p)).transpose()?.flatten() else { return Ok(Styles::default()) };
    let mut own: HashMap<u32, String> = HashMap::new();
    let (mut fonts, mut fills, mut borders): (Vec<Font>, Vec<Fill>, Vec<[Side; 4]>) = Default::default();
    let mut cells: Vec<Style> = Vec::new();
    let mut changes: Vec<(Font, Fill)> = Vec::new();
    let mut palette = Vec::new();
    let mut section = String::new();
    let mut side: Option<usize> = None;
    each(source, |tag, e| {
        match tag {
            "numFmts" | "fonts" | "fills" | "borders" | "cellStyleXfs" | "cellXfs" | "cellStyles" | "dxfs" | "tableStyles" | "indexedColors" | "mruColors" | "extLst" => {
                section = tag.into();
                return;
            }
            "dxf" => {
                changes.push(Default::default());
                return;
            }
            _ => {}
        }
        let changing = section == "dxfs";
        match (section.as_str(), tag) {
            ("numFmts", "numFmt") => {
                if let (Some(id), Some(code)) = (attr(e, "numFmtId").and_then(|n| n.parse().ok()), attr(e, "formatCode")) {
                    own.insert(id, code);
                }
            }
            ("fonts", "font") => fonts.push(Font::default()),
            ("fills", "fill") => fills.push(Fill::default()),
            ("borders", "border") => {
                borders.push(Default::default());
                side = None;
            }
            ("borders", "top" | "right" | "end" | "bottom" | "left" | "start" | "diagonal" | "vertical" | "horizontal") => {
                side = match tag {
                    "top" => Some(0),
                    "right" | "end" => Some(1),
                    "bottom" => Some(2),
                    "left" | "start" => Some(3),
                    _ => None,
                };
                if let (Some(i), Some(border)) = (side, borders.last_mut()) {
                    border[i].style = attr(e, "style").unwrap_or_default();
                }
            }
            ("borders", "color") => {
                if let (Some(i), Some(border)) = (side, borders.last_mut()) {
                    border[i].color = color_of(e);
                }
            }
            ("fills" | "dxfs", "patternFill" | "fgColor" | "bgColor") => {
                let fill = if changing { changes.last_mut().map(|c| &mut c.1) } else { fills.last_mut() };
                if let Some(fill) = fill {
                    match tag {
                        "patternFill" => fill.pattern = attr(e, "patternType"),
                        "fgColor" => fill.front = color_of(e),
                        _ => fill.back = color_of(e),
                    }
                }
            }
            ("fonts" | "dxfs", "b" | "i" | "u" | "strike" | "sz" | "color") => {
                let font = if changing { changes.last_mut().map(|c| &mut c.0) } else { fonts.last_mut() };
                let on = !matches!(attr(e, "val").as_deref(), Some("0" | "false" | "none"));
                if let Some(font) = font {
                    match tag {
                        "b" => font.bold = on,
                        "i" => font.italic = on,
                        "u" => font.underline = on,
                        "strike" => font.strike = on,
                        "sz" => font.size = tenths(e),
                        // (A border's colour in a change is not a font's.)
                        _ if font.color.is_none() => font.color = color_of(e),
                        _ => {}
                    }
                }
            }
            ("cellXfs", "xf") => {
                let id = |name| attr(e, name).and_then(|n| n.parse().ok()).unwrap_or(0);
                cells.push(Style { font: id("fontId"), fill: id("fillId"), border: id("borderId"), format: attr(e, "numFmtId").and_then(|n| n.parse().ok()).unwrap_or(0), ..Style::default() });
            }
            ("cellXfs", "alignment") => {
                if let Some(style) = cells.last_mut() {
                    style.across = attr(e, "horizontal").unwrap_or_default();
                    style.down = attr(e, "vertical").unwrap_or_default();
                    style.wrap = is_on(e, "wrapText");
                    style.indent = attr(e, "indent").and_then(|n| n.parse().ok()).unwrap_or(0).min(50);
                }
            }
            ("indexedColors", "rgbColor") => {
                if let Some(Color::Rgb(hex)) = color_of(e) {
                    palette.push(hex);
                }
            }
            _ => {}
        }
    })?;

    let colors = Colors { theme, palette };
    let normal = fonts.first().and_then(|f| f.size);
    let mut out = Styles::default();
    for s in &cells {
        let font = fonts.get(s.font).cloned().unwrap_or_default();
        let look = Look {
            bold: font.bold,
            italic: font.italic,
            underline: font.underline,
            strike: font.strike,
            size: font.size.filter(|size| Some(*size) != normal),
            color: colors.ink(font.color.as_ref()),
            fill: fills.get(s.fill).and_then(|f| fill_of(f, &colors)),
            across: match s.across.as_str() {
                "center" | "centerContinuous" | "distributed" => Some("center"),
                "right" => Some("right"),
                _ => None,
            },
            down: match s.down.as_str() {
                "top" => Some("top"),
                "center" | "distributed" | "justify" => Some("center"),
                _ => None,
            },
            wrap: s.wrap,
            indent: s.indent,
            edges: borders.get(s.border).and_then(|b| edges_of(b, &colors)),
        };
        out.cells.push((Format::parse(own.get(&s.format).map_or_else(|| format::built_in(s.format), String::as_str)), look));
        out.placed.push(!matches!(s.across.as_str(), "" | "general"));
    }
    for (font, fill) in &changes {
        out.changes.push(Look {
            bold: font.bold,
            italic: font.italic,
            strike: font.strike,
            color: colors.ink(font.color.as_ref()),
            // In a change, the colour behind is the fill.
            fill: fill.back.as_ref().or(fill.front.as_ref()).and_then(|c| colors.hex(c)),
            ..Look::default()
        });
    }
    Ok(out)
}

fn fill_of(f: &Fill, colors: &Colors) -> Option<String> {
    match f.pattern.as_deref() {
        None | Some("none" | "gray125") => None,
        // A pattern of dots or lines shows as its background, or else as its colour.
        Some("solid") => f.front.as_ref().and_then(|c| colors.hex(c)),
        Some(_) => f.back.as_ref().and_then(|c| colors.hex(c)).or_else(|| f.front.as_ref().and_then(|c| colors.hex(c))),
    }
}

fn edges_of(border: &[Side; 4], colors: &Colors) -> Option<[Option<Edge>; 4]> {
    let edge = |s: &Side| {
        let (width, line) = match s.style.as_str() {
            "" | "none" => return None,
            "medium" => (2, "solid"),
            "thick" => (3, "solid"),
            "double" => (3, "double"),
            "dotted" | "hair" => (1, "dotted"),
            "dashed" | "dashDot" | "dashDotDot" => (1, "dashed"),
            "mediumDashed" | "mediumDashDot" | "mediumDashDotDot" | "slantDashDot" => (2, "dashed"),
            _ => (1, "solid"),
        };
        Some(Edge { width, line, color: colors.ink(s.color.as_ref()) })
    };
    let out = [edge(&border[0]), edge(&border[1]), edge(&border[2]), edge(&border[3])];
    out.iter().any(Option::is_some).then_some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colors() {
        let c = Colors { theme: THEME.iter().map(|s| (*s).to_owned()).collect(), palette: Vec::new() };
        // As Excel shows "Blue, Accent 1, Lighter 80%" and "White, Darker 25%".
        assert_eq!(c.hex(&Color::Theme(4, 0.799_981_688_894_314_4)).unwrap(), "#dae3f3");
        assert_eq!(c.hex(&Color::Theme(0, -0.249_977_111_117_893)).unwrap(), "#bfbfbf");
        assert_eq!(c.hex(&Color::Indexed(10)).unwrap(), "#ff0000");
        assert_eq!(c.hex(&Color::Indexed(2)).unwrap(), "#ff0000");
        assert_eq!(c.hex(&Color::Indexed(63)).unwrap(), "#333333");
        assert_eq!(c.hex(&Color::Indexed(64)), None);
        assert_eq!(c.ink(Some(&Color::Theme(1, 0.0))), None);
        assert_eq!(PALETTE.len(), 56 * 6);
    }
}

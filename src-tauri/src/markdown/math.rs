//! LaTeX → MathML. The WebView draws MathML itself, so formulas cost no JavaScript and no fonts.
//!
//! `<math>` written in a document never survives the sanitiser (it is a known way around
//! sanitisers). A formula made here takes a numbered placeholder through it instead, and is put
//! in its place afterwards, itself cleaned to the tags and attributes below.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use math_core::{LatexToMathML, MathCoreConfig, MathDisplay};

use super::escape_attr;

const TAGS: [&str; 24] = [
    "math", "mrow", "mi", "mn", "mo", "ms", "mtext", "mspace", "mfrac", "msqrt", "mroot", "mstyle",
    "msub", "msup", "msubsup", "munder", "mover", "munderover", "mmultiscripts", "mprescripts",
    "mtable", "mtr", "mtd", "mpadded",
];

/// Layout only: nothing here loads or runs anything.
const ATTRIBUTES: [&str; 28] = [
    "accent", "accentunder", "columnalign", "columnspan", "depth", "dir", "display",
    "displaystyle", "fence", "form", "height", "largeop", "linethickness", "lspace", "mathvariant",
    "maxsize", "minsize", "movablelimits", "rowspan", "rspace", "scriptlevel", "separator",
    "stretchy", "style", "symmetric", "voffset", "width", "mathsize",
];

const STYLES: [&str; 7] = [
    "color",
    "justify-items",
    "padding-left",
    "padding-right",
    "padding-top",
    "padding-bottom",
    "math-style",
];

/// Never found in sanitised text or attributes: there "<" or the quote is escaped.
const PLACEHOLDER: &str = "<span data-math=\"";

fn sanitizer() -> &'static ammonia::Builder<'static> {
    static B: OnceLock<ammonia::Builder<'static>> = OnceLock::new();
    B.get_or_init(|| {
        let mut b = ammonia::Builder::empty();
        b.tags(HashSet::from(TAGS))
            .tag_attributes(
                TAGS.into_iter()
                    .map(|t| (t, HashSet::from(ATTRIBUTES)))
                    .collect::<HashMap<_, _>>(),
            )
            .filter_style_properties(HashSet::from(STYLES));
        b
    })
}

/// A formula longer than this, or nested deeper, is shown as its source.
const MAX_LEN: usize = 4_000;
const MAX_DEPTH: usize = 60;

/// The converter recurses, and "\\sqrt\\sqrt…" nests without a brace to count. A formula with more
/// commands than this gets a stack that the longest one allowed cannot use up.
const MANY_COMMANDS: usize = 40;
const BIG_STACK: usize = 64 * 1024 * 1024;

/// Made with the first formula of a document; one without formulas never pays for it.
#[derive(Default)]
pub struct Converter {
    latex: Option<LatexToMathML>,
    formulas: Vec<String>,
}

impl Converter {
    pub fn inline(&mut self, source: &str) -> String {
        self.convert(source, MathDisplay::Inline)
            .unwrap_or_else(|| format!("<code>${}$</code>", escape_attr(source)))
    }

    pub fn block(&mut self, source: &str) -> String {
        self.convert(source, MathDisplay::Block)
            .unwrap_or_else(|| format!("<code>$${}$$</code>", escape_attr(source.trim())))
    }

    fn convert(&mut self, source: &str, display: MathDisplay) -> Option<String> {
        if source.len() > MAX_LEN || depth(source) > MAX_DEPTH {
            return None;
        }
        if self.latex.is_none() {
            self.latex = LatexToMathML::new(MathCoreConfig::default(), vec![]).ok();
        }
        let latex = self.latex.as_ref()?;
        let run = || {
            let out = latex.convert_with_local_state(source, display);
            out.ok().map(|r| r.mathml)
        };
        let mathml = if source.matches(['\\', '^', '_']).count() <= MANY_COMMANDS {
            run()
        } else {
            std::thread::scope(|scope| {
                std::thread::Builder::new()
                    .stack_size(BIG_STACK)
                    .spawn_scoped(scope, run)
                    .ok()
                    .and_then(|t| t.join().ok())
                    .flatten()
            })
        }?;
        if nesting(&mathml) > MAX_DEPTH * 2 {
            return None;
        }
        let clean = sanitizer().clean(&mathml).to_string();
        self.formulas.push(clean);
        Some(format!(
            "{PLACEHOLDER}{}\"></span>",
            self.formulas.len() - 1
        ))
    }

    /// Puts the formulas in sanitised HTML. Each goes in once, whatever the document contains.
    pub fn place(mut self, html: String) -> String {
        if self.formulas.is_empty() {
            return html;
        }
        let mut out = String::with_capacity(
            html.len() + self.formulas.iter().map(String::len).sum::<usize>(),
        );
        let mut parts = html.split(PLACEHOLDER);
        out.push_str(parts.next().unwrap_or_default());
        for part in parts {
            // N"></span>rest
            let (number, rest) = part.split_once("\">").unwrap_or((part, ""));
            if let Some(f) = number
                .parse::<usize>()
                .ok()
                .and_then(|i| self.formulas.get_mut(i))
            {
                out.push_str(&std::mem::take(f));
            }
            out.push_str(rest.strip_prefix("</span>").unwrap_or(rest));
        }
        out
    }
}

/// How deep the elements of generated MathML nest.
fn nesting(mathml: &str) -> usize {
    let (mut now, mut max) = (0usize, 0usize);
    for tag in mathml.split('<').skip(1) {
        if tag.starts_with('/') {
            now = now.saturating_sub(1);
        } else if !tag.split('>').next().unwrap_or_default().ends_with('/') {
            now += 1;
            max = max.max(now);
        }
    }
    max
}

/// How deep groups, environments and \left…\right nest at most (an upper bound).
fn depth(source: &str) -> usize {
    let (mut now, mut max) = (0usize, 0usize);
    let mut rest = source;
    while let Some(c) = rest.chars().next() {
        let opens = c == '{' || c == '[' || rest.starts_with("\\begin") || rest.starts_with("\\left");
        let closes = c == '}' || c == ']' || rest.starts_with("\\end") || rest.starts_with("\\right");
        if opens {
            now += 1;
            max = max.max(now);
        } else if closes {
            now = now.saturating_sub(1);
        }
        rest = &rest[c.len_utf8()..];
    }
    max
}

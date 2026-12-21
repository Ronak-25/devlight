//! Markdown → sanitised HTML for the preview (ARCHITECTURE.md §6 item 11, §7).
//!
//! `pulldown-cmark` renders GitHub-flavoured Markdown (tables, task lists, strikethrough,
//! footnotes, alerts). The result always goes through `ammonia`, so raw HTML in a document cannot
//! inject scripts, event handlers, `javascript:` URLs, iframes, forms or styles. On top of that:
//!
//! - every top-level block is preceded by `<span data-line="N">` (0-based source line) for
//!   editor → preview scroll sync;
//! - headings get GitHub-style ids; every id is prefixed `md-` by the sanitiser, so document ids
//!   cannot clobber globals in the WebView;
//! - images inside the workspace are inlined as `data:` URIs (the CSP allows only `self` and
//!   `data:` images; remote images are never fetched, which also blocks tracking pixels).

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::OnceLock;

use pulldown_cmark::{html, CowStr, Event, Options, Parser, Tag, TagEnd};

pub const MAX_IMAGE_BYTES: u64 = 5 * 1024 * 1024;
pub const MAX_INLINED_BYTES: u64 = 20 * 1024 * 1024;

/// Resolves a relative image URL to a file the caller is allowed to read (path-guarded).
pub trait ImageResolver {
    fn resolve(&self, url: &str) -> Option<std::path::PathBuf>;
}

pub struct NoImages;
impl ImageResolver for NoImages {
    fn resolve(&self, _url: &str) -> Option<std::path::PathBuf> {
        None
    }
}

fn options() -> Options {
    Options::ENABLE_TABLES
        | Options::ENABLE_FOOTNOTES
        | Options::ENABLE_STRIKETHROUGH
        | Options::ENABLE_TASKLISTS
        | Options::ENABLE_GFM
}

/// GitHub-style heading slug: lowercase, spaces → '-', punctuation dropped.
pub fn slugify(text: &str) -> String {
    text.trim()
        .chars()
        .filter_map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' {
                Some(c.to_lowercase().collect::<String>())
            } else if c.is_whitespace() {
                Some("-".to_string())
            } else {
                None
            }
        })
        .collect()
}

fn is_remote(url: &str) -> bool {
    let lower = url.trim_start().to_ascii_lowercase();
    lower.contains("://")
        || lower.starts_with("data:")
        || lower.starts_with("//")
        || lower.starts_with("mailto:")
}

fn image_mime(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "svg" => Some("image/svg+xml"), // inert inside <img>: no scripts, no external loads
        "avif" => Some("image/avif"),
        "bmp" => Some("image/bmp"),
        "ico" => Some("image/x-icon"),
        _ => None,
    }
}

fn base64(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b = [
            chunk[0],
            *chunk.get(1).unwrap_or(&0),
            *chunk.get(2).unwrap_or(&0),
        ];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        for (i, shift) in [18u32, 12, 6, 0].into_iter().enumerate() {
            if i <= chunk.len() {
                out.push(char::from(T[((n >> shift) & 63) as usize]));
            } else {
                out.push('=');
            }
        }
    }
    out
}

struct Inliner<'r> {
    resolver: &'r dyn ImageResolver,
    budget: u64,
}

impl Inliner<'_> {
    fn inline(&mut self, url: &str) -> Option<String> {
        if is_remote(url) || url.is_empty() {
            return None;
        }
        // Strip a fragment/query and percent-encoded spaces ("my%20pic.png").
        let clean = url
            .split(['#', '?'])
            .next()
            .unwrap_or(url)
            .replace("%20", " ");
        let path = self.resolver.resolve(&clean)?;
        let mime = image_mime(&path)?;
        let size = std::fs::metadata(&path).ok()?.len();
        if size > MAX_IMAGE_BYTES || size > self.budget {
            return None;
        }
        let bytes = std::fs::read(&path).ok()?;
        self.budget -= size;
        Some(format!("data:{mime};base64,{}", base64(&bytes)))
    }
}

fn line_starts(text: &str) -> Vec<usize> {
    std::iter::once(0)
        .chain(text.match_indices('\n').map(|(i, _)| i + 1))
        .collect()
}

fn line_of(starts: &[usize], offset: usize) -> usize {
    starts.partition_point(|&s| s <= offset).saturating_sub(1)
}

fn escape_attr(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

/// Renders Markdown to unsanitised HTML with line markers, heading ids and inlined images.
fn render_raw(text: &str, resolver: &dyn ImageResolver) -> String {
    let starts = line_starts(text);
    let mut inliner = Inliner {
        resolver,
        budget: MAX_INLINED_BYTES,
    };
    let mut slugs: HashMap<String, usize> = HashMap::new();
    let mut events: Vec<Event<'_>> = Vec::new();
    let mut depth = 0usize;
    let mut heading: Option<(pulldown_cmark::HeadingLevel, Vec<Event<'_>>)> = None;

    for (event, range) in Parser::new_ext(text, options()).into_offset_iter() {
        // Top-level block boundaries get a scroll-sync marker.
        let block_start = matches!(&event, Event::Start(_)) && depth == 0
            || matches!(&event, Event::Rule) && depth == 0;
        if block_start {
            events.push(Event::Html(CowStr::from(format!(
                "<span data-line=\"{}\"></span>",
                line_of(&starts, range.start)
            ))));
        }
        match &event {
            Event::Start(_) => depth += 1,
            Event::End(_) => depth = depth.saturating_sub(1),
            _ => {}
        }

        // Headings: buffer the inline content to compute the slug.
        if let Event::Start(Tag::Heading { level, .. }) = &event {
            heading = Some((*level, Vec::new()));
            continue;
        }
        if let Some((level, inner)) = heading.as_mut() {
            if let Event::End(TagEnd::Heading(_)) = event {
                let plain: String = inner
                    .iter()
                    .filter_map(|e| match e {
                        Event::Text(t) | Event::Code(t) => Some(t.as_ref()),
                        _ => None,
                    })
                    .collect();
                let base = slugify(&plain);
                let n = slugs.entry(base.clone()).or_insert(0);
                let id = if *n == 0 {
                    base.clone()
                } else {
                    format!("{base}-{n}")
                };
                *n += 1;
                let mut inner_html = String::new();
                html::push_html(&mut inner_html, std::mem::take(inner).into_iter());
                let tag = format!("{level}"); // "h1".."h6"
                events.push(Event::Html(CowStr::from(format!(
                    "<{tag} id=\"{}\">{inner_html}</{tag}>\n",
                    escape_attr(&id)
                ))));
                heading = None;
            } else {
                inner.push(event);
            }
            continue;
        }

        let event = match event {
            Event::Start(Tag::Image {
                link_type,
                dest_url,
                title,
                id,
            }) => {
                let dest_url = match inliner.inline(&dest_url) {
                    Some(data) => CowStr::from(data),
                    None => dest_url,
                };
                Event::Start(Tag::Image {
                    link_type,
                    dest_url,
                    title,
                    id,
                })
            }
            // Footnotes: ids that survive the `md-` prefix and links that match them.
            Event::FootnoteReference(name) => {
                let id = escape_attr(&slugify(&name));
                Event::Html(CowStr::from(format!(
                    "<sup class=\"footnote-reference\"><a href=\"#fn-{id}\">{}</a></sup>",
                    escape_attr(&name)
                )))
            }
            Event::Start(Tag::FootnoteDefinition(name)) => {
                let id = escape_attr(&slugify(&name));
                Event::Html(CowStr::from(format!(
                    "<div class=\"footnote-definition\" id=\"fn-{id}\"><sup class=\"footnote-definition-label\">{}</sup>",
                    escape_attr(&name)
                )))
            }
            Event::End(TagEnd::FootnoteDefinition) => Event::Html(CowStr::from("</div>\n")),
            other => other,
        };
        events.push(event);
    }
    let mut out = String::with_capacity(text.len() * 3 / 2);
    html::push_html(&mut out, events.into_iter());
    out
}

fn allowed_class(element: &str, class: &str) -> bool {
    match element {
        "code" => class.starts_with("language-") && class.len() < 64,
        "blockquote" => class.starts_with("markdown-alert"),
        "sup" => matches!(class, "footnote-reference" | "footnote-definition-label"),
        "div" => class == "footnote-definition",
        _ => false,
    }
}

fn sanitizer() -> &'static ammonia::Builder<'static> {
    static B: OnceLock<ammonia::Builder<'static>> = OnceLock::new();
    B.get_or_init(|| {
        let mut b = ammonia::Builder::default();
        b.add_tags(["input"])
            .set_tag_attribute_value("input", "type", "checkbox")
            .set_tag_attribute_value("input", "disabled", "")
            .add_tag_attributes("input", ["checked"])
            .add_tag_attributes("span", ["data-line"])
            .add_tag_attributes("th", ["style"])
            .add_tag_attributes("td", ["style"])
            .add_tag_attributes("code", ["class"])
            .add_tag_attributes("blockquote", ["class"])
            .add_tag_attributes("sup", ["class"])
            .add_tag_attributes("div", ["class"])
            .add_generic_attributes(["id"])
            .id_prefix(Some("md-"))
            .filter_style_properties(HashSet::from(["text-align"]))
            .url_schemes(HashSet::from(["http", "https", "mailto", "data"]))
            .link_rel(Some("noopener noreferrer"))
            .attribute_filter(|element, attribute, value| match (element, attribute) {
                // data: only for images, and only image types.
                ("img", "src") => {
                    let v = value.trim_start().to_ascii_lowercase();
                    (!v.starts_with("data:") || v.starts_with("data:image/"))
                        .then_some(Cow::Borrowed(value))
                }
                (_, "href") if value.trim_start().to_ascii_lowercase().starts_with("data:") => None,
                (_, "class") => {
                    let kept: Vec<&str> = value
                        .split_whitespace()
                        .filter(|c| allowed_class(element, c))
                        .collect();
                    (!kept.is_empty()).then(|| Cow::Owned(kept.join(" ")))
                }
                ("span", "data-line") => {
                    value.parse::<u32>().is_ok().then_some(Cow::Borrowed(value))
                }
                _ => Some(Cow::Borrowed(value)),
            });
        b
    })
}

/// Markdown → sanitised HTML.
pub fn render(text: &str, resolver: &dyn ImageResolver) -> String {
    sanitizer().clean(&render_raw(text, resolver)).to_string()
}

#[cfg(test)]
mod tests;

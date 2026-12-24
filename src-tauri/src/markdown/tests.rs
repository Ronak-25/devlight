use super::*;
use std::path::PathBuf;

fn md(s: &str) -> String {
    render(s, &NoImages)
}

/// Lowercased output with whitespace collapsed, for robust `contains` checks.
fn norm(s: &str) -> String {
    s.to_ascii_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

// ---------- GFM rendering

#[test]
fn tables_with_alignment() {
    let out = md("| a | b |\n|:--|--:|\n| 1 | 2 |\n");
    assert!(out.contains("<table>"), "{out}");
    assert!(
        out.contains("<th style=\"text-align:left\">a</th>")
            || out.contains("<th style=\"text-align: left\">a</th>"),
        "{out}"
    );
    assert!(
        out.contains("<td style=\"text-align:right\">2</td>")
            || out.contains("<td style=\"text-align: right\">2</td>"),
        "{out}"
    );
}

#[test]
fn task_lists_are_disabled_checkboxes() {
    let out = md("- [x] done\n- [ ] todo\n");
    let n = norm(&out);
    assert_eq!(n.matches("type=\"checkbox\"").count(), 2, "{out}");
    assert_eq!(n.matches("disabled").count(), 2, "{out}");
    assert_eq!(n.matches("checked").count(), 1, "{out}");
}

#[test]
fn fenced_code_keeps_language_class_and_escapes() {
    let out = md("```rust\nfn main() { let a = 1 < 2; }\n```\n");
    assert!(out.contains("<pre><code class=\"language-rust\">"), "{out}");
    assert!(out.contains("1 &lt; 2"), "{out}");
}

#[test]
fn strikethrough_footnotes_alerts() {
    let out = md("~~gone~~ text[^1]\n\n[^1]: the note\n\n> [!NOTE]\n> careful\n");
    assert!(out.contains("<del>gone</del>"), "{out}");
    assert!(out.contains("href=\"#fn-1\""), "{out}");
    assert!(out.contains("id=\"md-fn-1\""), "{out}");
    assert!(out.contains("class=\"markdown-alert-note\""), "{out}");
}

#[test]
fn headings_get_prefixed_unique_ids() {
    let out = md("# Hello, World!\n\n## Hello, World!\n\n### `code` Title\n");
    assert!(out.contains("<h1 id=\"md-hello-world\">"), "{out}");
    assert!(out.contains("<h2 id=\"md-hello-world-1\">"), "{out}");
    assert!(out.contains("<h3 id=\"md-code-title\">"), "{out}");
}

#[test]
fn line_markers_for_top_level_blocks() {
    let out = md("# Title\n\npara one\n\n- a\n- b\n\n---\n\n```\ncode\n```\n");
    for line in [0, 2, 4, 7, 9] {
        assert!(
            out.contains(&format!("<span data-line=\"{line}\"></span>")),
            "line {line}: {out}"
        );
    }
    // Not inside list items.
    assert!(!out.contains("data-line=\"5\""), "{out}");
}

#[test]
fn email_autolinks_get_mailto() {
    let out = md("<me@example.com>");
    assert!(out.contains("href=\"mailto:me@example.com\""), "{out}");
}

// ---------- XSS (the exit criterion): none of these may survive sanitisation.

const XSS: &[&str] = &[
    "<script>alert(1)</script>",
    "<SCRIPT SRC=//evil.example/x.js></SCRIPT>",
    "<img src=x onerror=alert(1)>",
    "<img src=\"javascript:alert(1)\">",
    "<a href=\"javascript:alert(1)\">x</a>",
    "<a href=\"JaVaScRiPt:alert(1)\">x</a>",
    "<a href=\"&#106;avascript:alert(1)\">x</a>",
    "<a href=\" javascript:alert(1)\">x</a>",
    "[x](javascript:alert(1))",
    "[x](vbscript:msgbox(1))",
    "[x](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)",
    "![x](javascript:alert(1))",
    "<iframe src=\"https://evil.example\"></iframe>",
    "<object data=\"x.swf\"></object><embed src=\"x.swf\">",
    "<svg onload=alert(1)><circle/></svg>",
    "<svg><script>alert(1)</script></svg>",
    "<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>",
    "<div style=\"background:url(javascript:alert(1))\">x</div>",
    "<style>body{display:none}</style>",
    "<link rel=stylesheet href=//evil.example/x.css>",
    "<meta http-equiv=\"refresh\" content=\"0;url=javascript:alert(1)\">",
    "<base href=\"https://evil.example/\">",
    "<form action=\"https://evil.example\"><input name=p type=password></form>",
    "<button formaction=\"javascript:alert(1)\">x</button>",
    "<details open ontoggle=alert(1)>x</details>",
    "<a href=\"#\" onclick=\"alert(1)\">x</a>",
    "<p onmouseover=alert(1)>x</p>",
    "<input type=\"text\" autofocus onfocus=alert(1)>",
    "<textarea><script>alert(1)</script></textarea>",
    "<noscript><p title=\"</noscript><img src=x onerror=alert(1)>\">",
    "<template><script>alert(1)</script></template>",
    "<span data-line=\"1\" onmouseenter=alert(1)>x</span>",
    "<code class=\"language-x\" onclick=alert(1)>x</code>",
    "<h1 id=\"__proto__\">x</h1>",
    "```js\n</code></pre><script>alert(1)</script>\n```",
    "`<script>alert(1)</script>`",
    "<img src=\"data:text/html;base64,PHNjcmlwdD4=\">",
    "<a href=\"data:text/html,<script>alert(1)</script>\">x</a>",
];

#[test]
fn xss_vectors_are_neutralised() {
    for (i, input) in XSS.iter().enumerate() {
        let out = norm(&md(input));
        let bad = [
            "<script",
            "javascript:",
            "vbscript:",
            "onerror",
            "onload",
            "onclick",
            "onmouse",
            "onfocus",
            "ontoggle",
            "<iframe",
            "<object",
            "<embed",
            "<style",
            "<link",
            "<meta",
            "<base",
            "<form",
            "formaction",
            "<template",
            "<svg",
            "<math",
            "data:text",
            "type=\"password\"",
            "type=\"text\"",
            "id=\"__proto__\"",
        ];
        for b in bad {
            // Escaped text (e.g. `&lt;script`) is harmless; only live markup counts.
            assert!(
                !out.contains(b),
                "vector {i} {input:?} left {b:?} in output:\n{out}"
            );
        }
    }
}

#[test]
fn raw_html_ids_are_prefixed() {
    let out = md("<div id=\"ipc\">x</div>");
    assert!(out.contains("id=\"md-ipc\""), "{out}");
}

#[test]
fn safe_raw_html_is_kept() {
    let out = md("<details><summary>More</summary>\n\nHidden <kbd>⌘</kbd>\n\n</details>");
    assert!(
        out.contains("<details>")
            && out.contains("<summary>More</summary>")
            && out.contains("<kbd>⌘</kbd>"),
        "{out}"
    );
}

// ---------- Images

struct Dir(PathBuf);
impl ImageResolver for Dir {
    fn resolve(&self, url: &str) -> Option<PathBuf> {
        let p = self.0.join(url);
        p.starts_with(&self.0).then_some(p).filter(|p| p.is_file())
    }
}

#[test]
fn local_images_are_inlined_remote_left_alone() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("pic.png"), [0x89, b'P', b'N', b'G']).unwrap();
    std::fs::write(dir.path().join("my pic.gif"), b"GIF89a").unwrap();
    let r = Dir(dir.path().to_path_buf());
    let out = render("![a](pic.png) ![b](my%20pic.gif) ![c](https://x.example/t.png) ![d](missing.png) ![e](notes.txt)", &r);
    assert!(
        out.contains("src=\"data:image/png;base64,iVBORw==\""),
        "{out}"
    );
    assert!(
        out.contains("src=\"data:image/gif;base64,R0lGODlh\""),
        "{out}"
    );
    assert!(out.contains("src=\"https://x.example/t.png\""), "{out}");
    assert!(out.contains("src=\"missing.png\""), "{out}");
}

#[test]
fn base64_matches_reference() {
    assert_eq!(base64(b""), "");
    assert_eq!(base64(b"f"), "Zg==");
    assert_eq!(base64(b"fo"), "Zm8=");
    assert_eq!(base64(b"foo"), "Zm9v");
    assert_eq!(base64(b"foobar"), "Zm9vYmFy");
}

#[test]
fn slugs() {
    assert_eq!(slugify("Hello, World!"), "hello-world");
    assert_eq!(slugify("Über café"), "über-café");
    assert_eq!(slugify("a_b-c"), "a_b-c");
}

// ---------- front matter

#[test]
fn front_matter_is_a_table_and_lines_still_match_the_source() {
    let out = md("---\ntitle: \"A <b>\"\ndate: 2026-12-22\nauthors:\n  - name: x\n---\n\n# Head\n");
    assert!(out.contains("<table class=\"md-meta\">"), "{out}");
    assert!(
        out.contains("<th>title</th><td>A &lt;b&gt;</td>"),
        "{out}"
    );
    assert!(out.contains("<td>  - name: x</td>"), "{out}");
    assert!(!out.contains("<h2"), "{out}");
    assert!(
        out.contains("<span data-line=\"7\"></span><h1 id=\"md-head\">"),
        "{out}"
    );
}

#[test]
fn a_rule_at_the_top_is_not_front_matter() {
    for s in [
        "---\n\ntext: a\n\n---\n",
        "---\nSome words here\n---\n",
        "---\ntitle: open\n",
    ] {
        assert!(!md(s).contains("md-meta"), "{s}");
    }
    assert!(md("---\r\ntitle: x\r\n---\r\nbody\r\n").contains("md-meta"));
}

// ---------- links

#[test]
fn bare_addresses_become_links() {
    let out = md(
        "Visit https://example.com/a_b_c?x=1&y=2. Or www.example.com/docs, mail me@example.com.\n",
    );
    for link in [
        "Visit <a href=\"https://example.com/a_b_c?x=1&amp;y=2\" rel=\"noopener noreferrer\">https://example.com/a_b_c?x=1&amp;y=2</a>. Or",
        "<a href=\"https://www.example.com/docs\" rel=\"noopener noreferrer\">www.example.com/docs</a>, mail",
        "<a href=\"mailto:me@example.com\" rel=\"noopener noreferrer\">me@example.com</a>.",
    ] {
        assert!(out.contains(link), "{link}\n{out}");
    }
    assert!(md("(https://a.io/b_(c))").contains(">https://a.io/b_(c)</a>)"));
    assert!(md("**https://a.io**").contains("<strong><a href=\"https://a.io\""));
}

#[test]
fn addresses_are_not_linked_twice_or_in_code() {
    for (s, links) in [
        ("[https://a.io](https://b.io)", 1),
        ("<https://a.io>", 1),
        ("<a href=\"https://b.io\">https://a.io</a>", 1),
        ("`https://a.io`", 0),
        ("```\nhttps://a.io\n```", 0),
        ("    https://a.io", 0),
        ("a@b, @name, x@1.2, https://, www., http://.", 0),
    ] {
        assert_eq!(md(s).matches("<a ").count(), links, "{s}: {}", md(s));
    }
    let out = md("https://a.io/<script>alert(1)</script>\n");
    assert!(!out.contains("<script"), "{out}");
}

// ---------- footnotes

#[test]
fn footnotes_are_numbered_and_link_back_once() {
    let out = md("One[^b] two[^a] again[^b].\n\n[^a]: first\n\n[^b]: second\n\n    more\n");
    assert_eq!(out.matches("id=\"md-fnref-b\"").count(), 1, "{out}");
    let to_b = "href=\"#fn-b\" rel=\"noopener noreferrer\">1</a>";
    assert_eq!(out.matches(to_b).count(), 2, "{out}");
    assert!(
        out.contains("href=\"#fn-a\" rel=\"noopener noreferrer\">2</a>"),
        "{out}"
    );
    assert!(out.contains("href=\"#fnref-b\""), "{out}");
    assert!(out.contains("<div class=\"footnote-text\">"), "{out}");
    assert!(out.contains("<p>second</p>\n<p>more</p>"), "{out}");
}

// ---------- math

#[test]
fn formulas_become_mathml() {
    let out =
        md("# On $E$\n\nInline $a^2$.\n\n$$\n\\frac{1}{2}\n$$\n\n| f |\n| --- |\n| $x_1$ |\n");
    assert!(
        out.contains("<math><msup><mi>a</mi><mn>2</mn></msup></math>"),
        "{out}"
    );
    assert!(out.contains("<math display=\"block\"><mfrac>"), "{out}");
    assert!(out.contains("<td><math><msub>"), "{out}");
    assert!(
        out.contains("<h1 id=\"md-on-e\">On <math><mi>E</mi></math></h1>"),
        "{out}"
    );
    assert!(!out.contains("data-math"), "{out}");
}

#[test]
fn money_is_not_a_formula() {
    for s in [
        "It costs $5 and $10.",
        "Between $5/$10 each",
        "\\$25 and \\$100",
        "one $ sign",
    ] {
        assert!(!md(s).contains("<math"), "{s}: {}", md(s));
    }
}

#[test]
fn formulas_that_cannot_be_read_show_their_source() {
    let deep = format!("$${}x{}$$", "{".repeat(3_000), "}".repeat(3_000));
    let long = format!("$${}$$", "x+".repeat(10_000));
    // Nested without a brace: these used up the stack, which ends the app.
    let chains = ["\\sqrt", "\\frac1", "\\v", "\\hat", "\\not", "x^\\frac", "\\left("]
        .map(|c| format!("$${}x$$", c.repeat(3_900 / c.len())));
    let few = ["$$\\ce{2H2 + O2}$$", "$\\nosuch{1}$", &deep, &long];
    for s in few.into_iter().chain(chains.iter().map(String::as_str)) {
        let out = md(s);
        assert!(!out.contains("<math"), "{}", &out[..out.len().min(200)]);
        assert!(
            out.contains("<code>$"),
            "{}",
            &out[..out.len().min(200)]
        );
    }
}

#[test]
fn formulas_cannot_carry_html_and_placeholders_cannot_be_forged() {
    let n = norm(&md("$\\text{<img src=x onerror=1>}$"));
    assert!(n.contains("<mtext>") && !n.contains("<img"), "{n}");
    let n = norm(&md("$\\href{javascript:alert(1)}{x}$ <math><mi>a</mi></math>"));
    assert!(!n.contains("href=") && !n.contains("<math"), "{n}");
    let forged = "<span data-math=\"0\"></span>".repeat(5) + " <span data-math=\"99\">k</span> $q$";
    let out = md(&forged);
    assert_eq!(out.matches("<math>").count(), 1, "{out}");
}

// ---------- media

#[test]
fn video_and_audio_keep_only_their_address() {
    let out = md("<video controls autoplay onplay=\"x()\" src=\"https://a.io/v.mp4\" poster=\"https://a.io/p\"></video>\n\n<audio><source src=\"javascript:x\"></audio>\n");
    assert!(
        out.contains("<video src=\"https://a.io/v.mp4\"></video>"),
        "{out}"
    );
    assert!(out.contains("<audio><source></audio>"), "{out}");
}

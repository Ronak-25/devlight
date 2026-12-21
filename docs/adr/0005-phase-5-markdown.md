# ADR 0005 — Phase 5: Markdown preview

## Rendering and sanitising (Rust)

- `pulldown-cmark` with tables, footnotes, strikethrough, task lists and GFM alerts. Not
  supported by pulldown-cmark: bare-URL autolinks (`https://x` without `<>`) stay plain text.
- Output always passes through `ammonia` (default allow-list plus `input` forced to
  `type=checkbox disabled`, `span[data-line]` digits only, `code.language-*`, alert/footnote
  classes, `text-align` in table cells). Scripts, event handlers, `style`, iframes, forms, SVG/MathML,
  `javascript:`/`vbscript:` URLs and `data:` links are removed. 38 XSS vectors are tested
  (`src-tauri/src/markdown/tests.rs`).
- Every id is prefixed `md-` by the sanitiser, so a document cannot clobber globals in the
  WebView (`<div id="ipc">` → `md-ipc`). Heading ids are GitHub-style slugs; `#slug` links are
  resolved to `md-slug` by the preview.
- Images: files inside the workspace (path-guarded, ≤ 5 MB each, ≤ 20 MB per render) are inlined
  as `data:` URIs. SVG is safe there because `<img>` never runs scripts. Remote images are never
  fetched (CSP `img-src 'self' data:`); the preview shows `[image: alt]` with the URL on hover.
  This also blocks tracking pixels. No asset-protocol permission was added.
- Scroll sync: Rust inserts `<span data-line="N">` before every top-level block.

## Preview (frontend)

- Lazy chunk (`React.lazy`), mounted only while the side panel is open (⌘⇧V or "Open Preview" in
  the status bar). It follows the focused editor's document.
- Re-renders 150 ms + 2 × last render time after the last edit; no live updates above 2 MB.
- Editor → preview scroll sync (one way), interpolating between block markers.
- Code blocks are highlighted with the editor's own grammars (same lazily loaded chunks) using
  `highlightCode`; the HTML is never re-parsed, only text nodes are replaced with spans.
- Links never navigate the WebView: `http(s)`/`mailto` open in the system browser via
  `open_external` (scheme allow-list, the URL is one argv entry, no shell); relative links open the
  file in the editor if it is inside the workspace; `#anchors` scroll the preview.

## Not done (later or out of scope)

- Preview → editor scroll sync, and clicking in the preview to jump to the source.
- Mermaid, math, and other renderers.

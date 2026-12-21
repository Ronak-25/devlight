# Phase 5 measurements — Markdown preview

Machine: MacBook Air M1, macOS (Darwin 27). Release build. Method: [METHOD.md](METHOD.md).
Raw output: `raw/phase-5-*.json`.

## Results

| Metric | Phase 4 | Phase 5 |
|---|---|---|
| Startup to first paint, median | 483 ms | **492 ms** (run 2, 9 launches); run 1: 617 ms during high system load (load avg ≈ 5) |
| Idle, welcome screen, footprint (app + WebKit) | 84.5 MB | **81.6 MB** |
| Idle CPU | 0.0% | **0.0%** |
| App bundle | 8.25 MiB | **9.20 MiB** (+0.95: `ammonia` / `html5ever` sanitiser and `pulldown-cmark`) |
| Startup JS (index chunk), gzip | 222 KB | **222.5 KB** |
| Preview chunk (JS + CSS), gzip, loaded when the preview panel first opens | — | **2.1 + 0.8 KB** |

A third startup run hung: the window opened behind another app and WebKit never painted it
(see METHOD.md). The benchmark now stops the app and counts such runs as `timed_out` instead of
crashing and leaving it running.

## Render time (Rust, release, `tests/markdown_perf.rs`, median of 5)

Mixed GFM content (headings, emphasis, links, task lists, tables, fenced code, quotes, raw HTML):

| Document | Render + sanitise |
|---|---|
| 10 KB | 2.8 ms |
| 100 KB | 15.9 ms |
| 1 MB | 165.6 ms |
| 5 MB | 878 ms |

Roughly linear (~165 ms/MB). The preview re-renders 150 ms + 2 × the last render time after the
last keystroke, so a 1 MB document waits ~480 ms. Above 2 MB (the editor's large-file threshold)
the preview stops updating while typing and shows a Refresh button. Above 10 MB it is not
rendered.

## Not measured yet

- Time from render result to painted preview in the WebView (DOM insertion + layout +
  code-block highlighting) for large documents.
- Memory with the preview open on a large document.

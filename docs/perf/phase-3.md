# Phase 3 measurements — syntax highlighting

Machine: MacBook Air M1, macOS (Darwin 27). Release build (`npx tauri build --bundles app`).
Method: [METHOD.md](METHOD.md). Raw output: `raw/phase-3-*.json`.

## Results

| Metric | Phase 2 | Phase 3 |
|---|---|---|
| Startup to first paint, median | 508 ms | **488 ms** (run 1), **478 ms** (run 2) |
| Startup outliers | — | 1033, 1531, 17648 ms (run 1); 1424 ms (run 2) — see below |
| Idle, welcome screen, footprint (app + WebKit) | 83.5 / 86.4 MB | **85.6 MB** |
| Idle CPU | 0.0–0.5% | **0.0%** |
| App bundle | 7.68 MiB | **7.97 MiB** |
| Startup JS (index chunk), gzip | 206 KB | **220 KB** |

Startup outliers: the first run after a build is slower (cold caches, signature check). The
17.6 s run is the window opening behind another app and WebKit throttling the hidden page until it
became visible; it is not time spent by DevLite. The median is reported with every run listed.

## Where the grammars are

Every language grammar is a separate chunk, fetched from the app bundle only when a file of that
language is first opened (or a Markdown code fence needs it). None is in the startup chunk;
verified with a source-map breakdown of `index-*.js`, which contains only the editor core
(@codemirror/view, state, language, commands, search, autocomplete), React and the app.

The startup chunk grew 14 KB gzip: `@lezer/highlight` and the stream-parser runtime (needed by the
shared highlight style and by every legacy mode), plus the registry/detection code.

Largest grammar chunks (minified, gzip in brackets): C/C++ 104 KB (35), PHP 98 KB (29),
JavaScript/TypeScript 85 KB (34), Rust 84 KB (31), Java 53 KB (21), Markdown 45 KB, Python 44 KB,
Svelte 43 KB. Languages that embed others (HTML, Vue, Svelte, PHP, Markdown) load the embedded
grammars' chunks as well. Smallest: diff 0.3 KB, properties 0.7 KB.

## Not measured yet

- Time from opening a file to colours appearing (chunk fetch + parse) in the real window. In tests
  (jsdom) every grammar loads and highlights its sample; real-window timing needs scripted GUI
  input, planned with the other GUI measurements in Phase 9.
- Memory after opening one file of each language. Each loaded grammar stays cached for the session
  (it is shared by every file of that language); this cost has not been measured.
- Typing latency with highlighting on.

# Phase 2 — editor and file explorer

**Date:** 2026-12-13 · **Build:** release, DevLite 0.1.0 · **Machine:** MacBook Air (M1, 2020), 8 GB RAM, macOS 27.0 · **Rust:** 1.100.1
Raw data: [`raw/`](raw/). Method: [METHOD.md](METHOD.md).

## App-level measurements

| Metric | Phase 1 | Phase 2 |
|---|---|---|
| Startup to first paint, median of 5 (min–max) | 670 ms (605–2035) | **508 ms** (469–715) |
| Startup with a 50k-file folder passed on the command line | — | **505 ms** (489–542)¹ |
| Idle footprint, welcome screen (60 s settle) | 79.5 MB | **83.5 MB** (run 1) / **86.4 MB** (run 2) |
| Idle footprint, 50k-file workspace open + watcher running | — | **86.5 MB** = app 25.0 + WebContent 42.0 + GPU 13.0 + Networking 6.5 |
| Idle CPU (30 s window) | 0.0 % | welcome: 0.5 % (run 1), **0.0 %** (run 2) · 50k workspace: **0.0 %** |
| `.app` size | 5.7 MB | **7.7 MB** |
| Frontend JS | 229 KB (72 KB gzip) | 651 KB (206 KB gzip) — CodeMirror core |

¹ The ready marker fires after first paint. Opening the folder happens right after, asynchronously, so this number does not include explorer population.

## Large workspace (backend, release build)

Fixture: `scripts/bench/make_fixture.py --files 50000`. That gives 50,000 `.ts` files in 2,000 folders, **plus 50,000 files in `node_modules`** that must be ignored.
Test: `DEVLITE_FIXTURE=… cargo test --release --test large_workspace -- --ignored --nocapture`. Two consecutive runs:

| Operation | Run 1 | Run 2 |
|---|---|---|
| List workspace root (what opening a folder does) | 0.31 ms | 0.05 ms |
| Build quick-open index (first ⌘P only; 50,001 files; node_modules excluded) | 352 ms | 63 ms (warm FS cache) |
| Quick-open query (fuzzy over 50k paths) | 10–11 ms | 10–11 ms |
| Full-text search, rare literal, all 50k files | 937 ms | 613 ms |
| Full-text search, common literal (stops at the 10,000-match cap) | 30 ms | 29 ms |

Full-text search was **4.2 s** with a single-threaded walk. It now uses ripgrep's parallel walker.

**Exit criterion "50k-file repo opens without freezing": met for the backend path.** Opening lists one directory (< 1 ms). Indexing and search run off the UI thread and stream results.

## Not measured yet (honest gaps)
- **RAM with 10 / 30 open tabs, and after closing them.** This needs scripted GUI interaction, which isn't automated yet. Coverage today:
  - `editorActions.test.ts` verifies that closing a document's last tab drops its text, CodeMirror states, undo history, timers and metadata from every registry.
  - A real-window memory measurement is still to do, either manually per the steps below or automated in Phase 9.
- **Typing latency / CPU while editing.**
- **GUI click-through** (open, edit, save, split, rename, trash, conflict banner) was not driven by automation in this phase. The behaviour is covered by unit tests on the document manager and Rust file operations. It still needs a manual run in the real window.

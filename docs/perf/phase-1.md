# Phase 1 — baseline measurements

**Date:** 2026-12-13 · **Build:** release, DevLite 0.1.0 · **Machine:** MacBook Air (M1, 2020, `MacBookAir10,1`), 8 GB RAM, macOS 27.0 · **Rust:** 1.100.1
**Workload:** empty shell, welcome screen, no folder open. (There is no editor, terminal or LSP yet.)

| Metric | Result |
|---|---|
| Startup to first paint (5 runs) | median **670 ms** · min 605 · max 2035 (run 1, cold cache) |
| Launch → exit wall clock (5 runs) | median 696 ms |
| Idle physical footprint (60 s settle) | **79.5 MB** total = app 25.0 + WebContent 35.0 + GPU 13.0 + Networking 6.5 |
| Idle RSS (same run) | 48.2 MB total (WebKit RSS under-counts, see METHOD.md) |
| Idle CPU (30 s window) | **0.0 %** for all 4 processes |
| `.app` bundle size | **5.7 MB** (VS Code 1.137.0 on the same machine: 1.4 GB) |
| Frontend bundle | JS 229 KB (72 KB gzip), CSS 4 KB |

## Notes
- The WebKit processes (≈55 MB footprint) are the WebView floor described as risk #1 in ARCHITECTURE.md §10. They are about 2/3 of idle memory.
- Most of the JS bundle is React 19 + react-dom. Later phases must keep feature code in lazy chunks so this entry bundle doesn't grow.
- **VS Code RAM comparison is not done yet.** The running VS Code instance had a different, real workload (17 processes), so comparing would be misleading. A controlled side-by-side comparison is scheduled for Phase 9.

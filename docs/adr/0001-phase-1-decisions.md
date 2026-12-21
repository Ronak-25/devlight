# ADR 0001 — Phase 1 foundation decisions

**Status:** accepted (2026-12-13)

1. **The workspace folder picker runs from Rust, not the WebView.** A root can only be authorised through a native dialog the user interacts with, or through the recent-projects list, which only contains picker results. The WebView has no command that takes an arbitrary path and authorises it.
2. **No Tauri `fs`, `shell` or `dialog` permissions in the WebView capability.** Only `core:event:default` and `core:window:allow-start-dragging` are granted.
3. **CSP allows `style-src 'unsafe-inline'`.** CodeMirror 6 injects its styles at runtime. Scripts stay `'self'` only (no inline, no eval). `freezePrototype` is enabled.
4. **Path guard:** absolute paths only, canonicalised, `starts_with` on whole path components (so `/ws-evil` is not inside `/ws`), symlink escapes rejected. New entries = validated parent + validated single file name.
5. **Panel resizing writes CSS variables directly during a drag** and commits to the Zustand store once on pointer up. A drag causes no React renders.
6. **SQLite schema migrations** are an ordered list keyed by `PRAGMA user_version`.
7. **Release profile:** LTO, `codegen-units = 1`, `panic = "abort"`, stripped.
8. **TypeScript 5.9** (not 7.x) for ecosystem compatibility. `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess` are on.

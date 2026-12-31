# Developing DevLite

DevLite is Tauri 2 and Rust behind, React 19 and CodeMirror 6 in front.

- Architecture: [ARCHITECTURE.md](ARCHITECTURE.md)
- Decisions: [adr/](adr/)
- Measurements: [perf/](perf/)

## Prerequisites (macOS)

- Xcode Command Line Tools
- Rust stable (`brew install rustup && rustup default stable`; Homebrew's rustup is keg-only, so add `/opt/homebrew/opt/rustup/bin` to `PATH`)
- Node.js ≥ 20

## Commands

```bash
npm install
npm run tauri dev                 # run in development
npm test                          # frontend unit tests
(cd src-tauri && cargo test)      # Rust unit tests
(cd src-tauri && cargo test --release --test lsp_live -- --ignored --nocapture --test-threads=1)  # real language servers
DEVLITE_LSP_LIVE=1 npx vitest run src/modules/lsp/client.live.test.ts                          # frontend client vs real servers
npm run typecheck                 # TypeScript (app, build config, e2e tests)
npx playwright install webkit     # once, for the e2e tests
npm run test:e2e                  # end-to-end smoke tests (WebKit)
(cd src-tauri && cargo clippy --all-targets -- -D warnings)
npx tauri build --bundles app     # release .app
scripts/make-dmg.sh src-tauri/target/release/bundle/macos/DevLite.app DevLite.dmg   # its installer (design: src-tauri/dmg, npm run dmg:picture)
python3 scripts/bench/measure.py startup   # benchmarks (see docs/perf/METHOD.md)
python3 scripts/bench/measure.py idle
python3 scripts/bench/make_fixture.py /tmp/devlite-50k     # large-workspace fixture
python3 scripts/bench/make_phase9_fixtures.py /tmp/devlite-phase9   # inputs for the GUI workloads
scripts/bench/run_phase9.sh /tmp/devlite-phase9 docs/perf/raw      # every Phase 9 measurement (~1 h)
```

A locally built `.dmg` is only ad-hoc signed. It opens on the machine that built it; on another Mac, Gatekeeper blocks the downloaded copy (it can be allowed once in System Settings → Privacy & Security). Distribution needs a Developer ID signature and notarization, which CI does when the secrets listed in `ci.yml` are set.

Open a folder from the terminal: `DevLite.app/Contents/MacOS/devlite /path/to/folder`.

Without database support (a smaller program): `cd src-tauri && cargo build --release --no-default-features`.

## Publish a version

```bash
node scripts/set-version.mjs 0.2.0
git commit -am "Version 0.2.0"
git tag v0.2.0
git push origin HEAD v0.2.0
```

The tag starts [release.yml](../.github/workflows/release.yml), which builds the Apple silicon app, puts it in the `.dmg` with `scripts/make-dmg.sh`, and publishes it on the releases page. Without the Apple Developer ID secrets the `.dmg` is only ad-hoc signed, so macOS blocks each download until it is allowed in System Settings → Privacy & Security.

## What was built in each phase

- Phase 1 (foundation): app shell, resizable layout, workspace picker + recent projects (SQLite), path guard, benchmarks.
- Phase 2 (editor + explorer): CodeMirror tabs, split view, save / auto-save, find & replace, indentation folding, bracket matching, virtualized explorer with file operations, file watching, quick-open, project search, light/dark theme.
- Phase 3 (syntax highlighting): 35 language modes with detection by extension, file name and shebang; each grammar is a separate chunk loaded on first use; Change Language picker (status bar); highlighting off by default for files over 2 MB.
- Phase 4 (terminal + runtimes): PTY terminals running your login shell (multiple tabs, resize, scrollback 5,000 lines), clean shutdown of every process on close/quit, runtime detection (31 tools) with the login-shell PATH, run tasks (package.json, Cargo, Go, Makefile, active file, `.devlite/tasks.json`).
- Phase 5 (Markdown preview): GitHub-flavoured Markdown rendered and sanitised in Rust, live side preview (⌘⇧V), editor → preview scroll sync, code-block highlighting, workspace images inlined, LaTeX formulas (as MathML, no fonts or scripts shipped), front matter, footnotes, links open in the browser / editor; Mermaid diagrams (ER, flowchart, sequence and the rest) drawn in place with zoom, drag, a large view, and a click on a table or box to highlight what it is connected to, and a search that goes to a table by name; an outline of the headings; find in the preview (⌘F).
- Phase 6 (language servers + diagnostics): LSP completion, hover, go to definition, find references, formatting and diagnostics; servers start when the first file of their language opens and stop 5 minutes after the last one closes; Problems panel; ESLint / `tsc --noEmit` / Prettier from the project's own `node_modules`, run only on request. Tested with typescript-language-server, pyright, clangd and jdtls (gopls and rust-analyzer: configured but not tested).
- Phase 7 (Git): Source Control view (⌃⇧G) with staged / changes / untracked / conflict groups, stage and unstage (per file or all), commit (⌘Enter, amend), push (publishes a new branch), pull, fetch, branch switching and creation, side-by-side diff view, branch and ahead/behind in the status bar. Uses your `git` CLI and its configuration.
- Phase 8 (Database): Database panel (bottom panel) with saved PostgreSQL, MySQL, SQLite and MongoDB connections, passwords in the OS keychain, Test / Connect / Disconnect, a query box (⌘Enter) and ⌘⇧Enter to run the editor selection, multi-statement results in a windowed grid, row limit, Cancel and a time limit, read-only connections. Optional Cargo feature `db` (on by default).
- Phase 9 (resource manager + optimization): Resources panel (bottom panel) with memory and CPU per resource (app, WebView processes, each terminal, each language server, database connections, other child processes), sampled every 2 s only while the panel is open; stop actions, "Stop idle language servers", "Close idle terminals". Process figures on macOS, Windows and Linux. A project tab left in the background for 5 minutes goes to sleep: its page closes and gives its memory back, and a click opens it again with its files, cursors, scroll positions and panels (undo history is not kept). Tabs with unsaved files, terminals, a commit message, a search, a database or an API response stay loaded. `DEVLITE_TAB_SLEEP_SECS` changes the wait (0 turns it off).
- Phase 10 (testing + production builds): end-to-end smoke tests (Playwright + WebKit against the real frontend with a mocked backend), a CI workflow that tests on macOS, Windows and Linux and builds the `.dmg`, NSIS/MSI and deb/AppImage/rpm installers ([.github/workflows/ci.yml](../.github/workflows/ci.yml)). The macOS `.dmg` is signed and notarized in CI once the Apple Developer ID secrets are added; local builds are unsigned. See [perf/phase-10.md](perf/phase-10.md).

# DevLite — Team Handoff

Written: 2026-12-21. Project folder: `DevLite/` (Tauri 2 + Rust + React 19 + CodeMirror 6 desktop code editor for low RAM/CPU use).

## 1. Status at a glance

The plan has **10 phases** (`docs/ARCHITECTURE.md` §12).

| | Count | Phases |
|---|---|---|
| ✅ Complete | **8** | 1–8 (all finished 2026-12-13) |
| 🟡 In progress | **1** | 9 — Resource manager + optimization pass (code done, measurements and report not done) |
| ⬜ Not started | **1** | 10 — Testing + production builds |

Estimated remaining effort (from the architecture plan, one engineer): Phase 9 finish ≈ 3–4 days, Phase 10 ≈ 1.5 weeks.

## 2. Phase details

| # | Phase | Status | What was delivered | Records |
|---|---|---|---|---|
| 1 | Foundation | ✅ | Tauri scaffold, strict TS, CSP + minimal capabilities, AppError, SQLite (migrations), workspace roots + path guard, resizable layout shell, benchmark scripts | ADR 0001, perf/phase-1 |
| 2 | Editor + explorer | ✅ | Tabs, split view, save/auto-save, find & replace, folding, virtualized explorer + file ops, file watcher, quick-open (⌘P), project search, light/dark theme | ADR 0002, perf/phase-2 |
| 3 | Syntax highlighting | ✅ | 35 language modes, detection by extension/file name/shebang, one lazy chunk per grammar, language picker, highlighting off > 2 MB | ADR 0003, perf/phase-3 |
| 4 | Terminal + runtimes | ✅ | PTY terminals (login shell, multi-tab, resize, 5,000-line scrollback), clean process shutdown, runtime detection (31 tools), run tasks (package.json, Cargo, Go, Makefile, `.devlite/tasks.json`) | ADR 0004, perf/phase-4 |
| 5 | Markdown preview | ✅ | GFM rendered + sanitized in Rust (pulldown-cmark + ammonia), live side preview (⌘⇧V), scroll sync, code highlighting | ADR 0005, perf/phase-5 |
| 6 | LSP + diagnostics | ✅ | Custom LSP client: completion, hover, definition, references, formatting, diagnostics; on-demand start, 5-min idle stop; Problems panel; ESLint / tsc / Prettier on request | ADR 0006, perf/phase-6 |
| 7 | Git | ✅ | Source Control view, stage/unstage, commit/amend, push/pull/fetch, branches, side-by-side diff, status bar branch + ahead/behind (uses system `git`) | ADR 0007, perf/phase-7 |
| 8 | Database | ✅ | PostgreSQL, MySQL, SQLite (native), MongoDB (via `mongosh`); passwords in OS keychain; query box, result grid, cancel, time limit, read-only connections; Cargo feature `db` | ADR 0008, perf/phase-8 |
| 9 | Resource manager + optimization | 🟡 | See §3 | ADR 0009 (no perf report yet) |
| 10 | Testing + production builds | ⬜ | See §4 | — |

## 3. Phase 9 — what is done and what is left

**Done (2026-12-13):**
- Rust `src-tauri/src/resources/` — macOS process reader (`procs.rs`, physical footprint + CPU via `proc_pid_rusage`, WebKit attribution via `responsibility_get_pid_responsible_for_pid`), pure grouping function `resources::build` with unit tests, Tauri command `commands/resources.rs`.
- Frontend lazy Resources panel `src/modules/resources/ResourcesView.tsx` (samples every 2 s only while open, pauses when the window is hidden), stop actions (close terminal, stop language server, disconnect DB, "Stop idle language servers", "Close idle terminals"), `resourceModel.test.ts`.
- Live test `src-tauri/tests/resources_live.rs` — figures match `footprint(1)` within 0.5 MB per process.
- Decision record `docs/adr/0009-phase-9-resources.md`.
- Dev-only browser e2e harness `e2e/harness.ts` (real frontend + mocked Tauri IPC; open `http://localhost:1420/e2e/` with `npm run dev`).
- `scripts/bench/measure.py vscode` subcommand (measures VS Code with `--launch FOLDER` using a throwaway profile).
- Release `.app` rebuilt (2026-12-13 18:56).

**Left to do:**
1. Run the **full performance comparison vs VS Code** (same machine, same project, same files; 5 runs, median + range) using `measure.py startup|idle|vscode`.
2. Do the GUI measurements deferred from earlier phases (listed in the "Not measured" sections of `docs/perf/phase-2…8.md`):
   - RAM with 10 / 30 open tabs and after closing them
   - Typing latency / CPU while editing (with and without highlighting, with an LSP attached)
   - Time to colours on first open of a language; memory per loaded grammar
   - Terminal throughput and memory with large output; memory per terminal
   - Markdown preview on a large document; Source Control on thousands of changes; DB grid with 10,000 rows
3. Verify the Resources panel in the running app against Activity Monitor.
4. Write `docs/perf/phase-9.md` with raw data in `docs/perf/raw/phase-9-*.json`.
5. Add Phase 9 to the `docs/DEVELOPMENT.md` phase list.

## 4. Phase 10 — scope (not started)

- End-to-end smoke tests (the `e2e/` harness is a starting point).
- Signed and notarized macOS `.dmg` — **needs an Apple Developer ID certificate and notarization credentials** from the company.
- Windows x64 and Linux x64 builds.
- Windows/Linux process readers for the Resources panel (macOS-only today).
- Exit criteria: installable artifacts, all tests green.

## 5. Current health (verified 2026-12-21)

| Check | Result |
|---|---|
| `npm run typecheck` | clean |
| `npm test` (Vitest) | 174 passed, 2 skipped |
| `cargo test` | 109 passed; 11 live tests ignored by default (need real servers) |
| `cargo clippy --all-targets` | no warnings |

Latest measurements (Phase 8, MacBook Air M1, release build):
- Startup to first paint: **488 ms** median
- Idle memory (app + WebKit, footprint): **85.5–87.5 MB**
- Idle CPU: **0.0 %**
- App bundle: **10.59 MiB** (binary 10.53 MiB with `db`, 9.06 MiB without)

## 6. Setup for the new team (macOS)

Prerequisites: Xcode Command Line Tools, Rust stable via rustup, Node.js ≥ 20 (used: Node 22.23, rustc 1.100.1).

```bash
export PATH=/opt/homebrew/opt/rustup/bin:$PATH   # Homebrew rustup is keg-only
npm install
npm run tauri dev                                # run the app
npm test                                         # frontend tests
(cd src-tauri && cargo test)                     # Rust tests
(cd src-tauri && cargo clippy --all-targets)
npx tauri build --bundles app                    # release .app
python3 scripts/bench/measure.py startup         # benchmarks (docs/perf/METHOD.md)
python3 scripts/bench/measure.py idle
python3 scripts/bench/measure.py vscode --launch /path/to/project
```

Live tests (ignored by default):
- **Language servers:** install `typescript-language-server`, `pyright` (into git-ignored `.devtools/lsp` or globally) and `jdtls` (Homebrew, needs Java 21+). Run `env -u JAVA_HOME cargo test --release --test lsp_live -- --ignored --nocapture --test-threads=1`. gopls and rust-analyzer are configured but **never tested**.
- **Databases:** Docker containers postgres:16-alpine, mysql:8.4, mongo:8 on 127.0.0.1 ports 55432 / 53306 / 57017. The `docker run` commands are in the header of `src-tauri/tests/db_live.rs`.
- **Keychain:** `DEVLITE_KEYCHAIN_TEST=1 cargo test keychain` (uses service `com.devlite.editor.test`).
- **Resources:** `src-tauri/tests/resources_live.rs` (needs a running DevLite).

Benchmark tip: launch the app with `open -n -a` (measure.py does this). If started from a shell, the window can open behind a full-screen app, WebKit throttles it, and first paint never fires. Close Safari during idle measurements.

## 7. Working rules used so far (please keep)

- After every phase: `npm test`, `cargo test`, clippy, release build, `measure.py`, then write `docs/perf/phase-N.md` and an ADR in `docs/adr/`.
- **Measure, never assume.** No performance claim without raw data in `docs/perf/raw/`. Gaps are written down under "Not measured".
- Nothing starts at launch except the editor, explorer and status bar; every other module is lazy.
- Security: no Tauri `fs`/`shell` plugins in the WebView; every file path goes through the Rust path guard; no "execute string" command; DB passwords only in the OS keychain.

## 8. Where to look

| Need | File |
|---|---|
| Overall design, requirements, timeline | `docs/ARCHITECTURE.md` |
| Why each decision was made | `docs/adr/0001…0009` |
| Measurements and known gaps per phase | `docs/perf/phase-1…8.md`, `docs/perf/METHOD.md` |
| Features and config | `README.md`, `docs/GUIDE.md` |
| Build, test, publish, phase list | `docs/DEVELOPMENT.md` |
| Rust backend | `src-tauri/src/` (commands, filesystem, workspace, terminal, runtimes, tasks, markdown, lsp, git, database, resources) |
| Frontend | `src/modules/` (editor, explorer, languages, search, terminal, markdown, lsp, git, database, resources, settings, workspace) |

## 9. Risks and open items

- **The project is not under version control** (no `.git`). Run `git init` and make a first commit before handing it over, or share it as an archive without `node_modules/` and `src-tauri/target/`.
- `docs/ARCHITECTURE.md` still has the header "pending approval", but it was approved on 2026-12-13.
- Project **license** is not decided (ARCHITECTURE §13 item 6).
- Bundle id `com.devlite.editor` — change to the company's domain before signing, if needed.
- gopls and rust-analyzer support is untested.
- Phase 7: app process memory rose 25 → 28 MB and later did not reproduce; cause unknown.
- Feature gaps intentionally left out:
  - Git: discard, stash, merge/rebase UI, per-hunk staging, blame, gutter markers, history view.
  - Database: schema browser, row editing, export, query history, SSH tunnels, client certs, MySQL `sha256_password`, `mongodb+srv`.
  - Only macOS Apple Silicon has been built and tested.

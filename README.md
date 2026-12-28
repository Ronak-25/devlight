# DevLite

A universal, lightweight desktop code editor (Tauri 2 + Rust + React + CodeMirror 6) designed for low RAM/CPU use.

<a href="https://github.com/Ronak-25/devlight/releases/latest/download/DevLite.dmg"><img src="assets/download-mac.svg" alt="Download DevLite for Mac" width="260" height="56"></a>

For Macs with Apple silicon (M1 or newer), macOS 12 or later.

1. Open the downloaded `DevLite.dmg` and drag DevLite to Applications.
2. Open DevLite. If macOS blocks it, go to System Settings → Privacy & Security, scroll down and click **Open Anyway**. This is needed as long as DevLite is not signed with an Apple Developer ID.

- Architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Decisions: [docs/adr/](docs/adr/)
- Performance: [docs/perf/](docs/perf/)

## Status
- Phase 1 (foundation): app shell, resizable layout, workspace picker + recent projects (SQLite), path guard, benchmarks.
- Phase 2 (editor + explorer): CodeMirror tabs, split view, save / auto-save, find & replace, indentation folding, bracket matching, virtualized explorer with file operations, file watching, quick-open, project search, light/dark theme.
- Phase 3 (syntax highlighting): 35 language modes with detection by extension, file name and shebang; each grammar is a separate chunk loaded on first use; Change Language picker (status bar); highlighting off by default for files over 2 MB.
- Phase 4 (terminal + runtimes): PTY terminals running your login shell (multiple tabs, resize, scrollback 5,000 lines), clean shutdown of every process on close/quit, runtime detection (31 tools) with the login-shell PATH, run tasks (package.json, Cargo, Go, Makefile, active file, `.devlite/tasks.json`).
- Phase 5 (Markdown preview): GitHub-flavoured Markdown rendered and sanitised in Rust, live side preview (⌘⇧V), editor → preview scroll sync, code-block highlighting, workspace images inlined, LaTeX formulas (as MathML, no fonts or scripts shipped), front matter, footnotes, links open in the browser / editor; Mermaid diagrams (ER, flowchart, sequence and the rest) drawn in place with zoom, drag, a large view, and a click on a table or box to highlight what it is connected to, and a search that goes to a table by name; an outline of the headings; find in the preview (⌘F).
- Phase 6 (language servers + diagnostics): LSP completion, hover, go to definition, find references, formatting and diagnostics; servers start when the first file of their language opens and stop 5 minutes after the last one closes; Problems panel; ESLint / `tsc --noEmit` / Prettier from the project's own `node_modules`, run only on request. Tested with typescript-language-server, pyright, clangd and jdtls (gopls and rust-analyzer: configured but not tested).
- Phase 7 (Git): Source Control view (⌃⇧G) with staged / changes / untracked / conflict groups, stage and unstage (per file or all), commit (⌘Enter, amend), push (publishes a new branch), pull, fetch, branch switching and creation, side-by-side diff view, branch and ahead/behind in the status bar. Uses your `git` CLI and its configuration.
- Phase 8 (Database): Database panel (bottom panel) with saved PostgreSQL, MySQL, SQLite and MongoDB connections, passwords in the OS keychain, Test / Connect / Disconnect, a query box (⌘Enter) and ⌘⇧Enter to run the editor selection, multi-statement results in a windowed grid, row limit, Cancel and a time limit, read-only connections. Optional Cargo feature `db` (on by default).
- Phase 9 (resource manager + optimization): Resources panel (bottom panel) with memory and CPU per resource (app, WebView processes, each terminal, each language server, database connections, other child processes), sampled every 2 s only while the panel is open; stop actions, "Stop idle language servers", "Close idle terminals". Process figures on macOS, Windows and Linux. Full measurements against VS Code, including scripted GUI workloads: [docs/perf/phase-9.md](docs/perf/phase-9.md). A project tab left in the background for 5 minutes goes to sleep: its page closes and gives its memory back, and a click opens it again with its files, cursors, scroll positions and panels (undo history is not kept). Tabs with unsaved files, terminals, a commit message, a search, a database or an API response stay loaded. `DEVLITE_TAB_SLEEP_SECS` changes the wait (0 turns it off).
- Phase 10 (testing + production builds): end-to-end smoke tests (Playwright + WebKit against the real frontend with a mocked backend), a CI workflow that tests on macOS, Windows and Linux and builds the `.dmg`, NSIS/MSI and deb/AppImage/rpm installers ([.github/workflows/ci.yml](.github/workflows/ci.yml)). The macOS `.dmg` is signed and notarized in CI once the Apple Developer ID secrets are added; local builds are unsigned. See [docs/perf/phase-10.md](docs/perf/phase-10.md).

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
CI=true npx tauri build           # release .app + .dmg (unsigned locally; CI=true skips Finder styling)
python3 scripts/bench/measure.py startup   # benchmarks (see docs/perf/METHOD.md)
python3 scripts/bench/measure.py idle
python3 scripts/bench/make_fixture.py /tmp/devlite-50k     # large-workspace fixture
python3 scripts/bench/make_phase9_fixtures.py /tmp/devlite-phase9   # inputs for the GUI workloads
scripts/bench/run_phase9.sh /tmp/devlite-phase9 docs/perf/raw      # every Phase 9 measurement (~1 h)
```

A locally built `.dmg` is only ad-hoc signed. It opens on the machine that built it; on another Mac, Gatekeeper blocks the downloaded copy (it can be allowed once in System Settings → Privacy & Security). Distribution needs a Developer ID signature and notarization, which CI does when the secrets listed in `ci.yml` are set.

Open a folder from the terminal: `DevLite.app/Contents/MacOS/devlite /path/to/folder`.

## Shortcuts
| | |
|---|---|
| `⌘O` | Open folder |
| `⌘P` | Go to file |
| `⌘⇧F` | Search in files |
| `⌘S` / `⌘⌥S` | Save / Save all |
| `⌘W` | Close tab |
| `⌘\` | Split editor / close split |
| `⌘1` / `⌘2` | Focus left / right editor |
| `⌃Tab` / `⌃⇧Tab` | Next / previous tab |
| `⌘F` / `⌘G` | Find (with replace) / next match |
| `⌘⌥[` / `⌘⌥]` | Fold / unfold |
| `⌥Z` | Toggle word wrap |
| `⌘=` / `⌘-` | Font size |
| `⌘B` / `⌘J` / `⌘⌥B` | Toggle sidebar / bottom panel / side panel |
| `` ⌃` `` | Open / focus the terminal |
| `⌘⇧V` | Toggle the Markdown preview |
| `⌃⇧G` | Source Control |
| `⌘Enter` | Commit (in the commit message box); run (in the database query box) |
| `⌘⇧Enter` | Run the editor selection (or the whole `.sql` / `.mongodb` file) on the active database connection |
| `F12` / `⇧F12` | Go to definition / find references (language server) |
| `⇧⌥F` | Format document (project Prettier, else the language server) |
| `⌃Space` | Trigger completion |
| Explorer | Arrows to move, Enter to open, F2 to rename, ⌘⌫ to move to Trash, right-click for more |

## Language servers

DevLite does not bundle language servers; it uses the ones on your login-shell `PATH`. A server starts when you open the first file of its language (never at launch) and stops 5 minutes after the last such file closes. If a server is missing, the status bar shows its name struck through, and the editor keeps syntax highlighting only.

| Language | Server | Install (example) |
|---|---|---|
| JavaScript / TypeScript | `typescript-language-server` | `npm i -g typescript typescript-language-server` |
| Python | `pyright-langserver` | `npm i -g pyright` |
| Go | `gopls` | `go install golang.org/x/tools/gopls@latest` |
| Rust | `rust-analyzer` | `rustup component add rust-analyzer` |
| Java | `jdtls` (needs Java 21+) | `brew install jdtls` |
| C / C++ | `clangd` | Xcode Command Line Tools |

Others are configured too (HTML/CSS/JSON, YAML, Bash, Markdown, PHP, Ruby, C#, TOML, Dockerfile, XML, SQL, Vue, Svelte, GraphQL); see `src-tauri/src/lsp/registry.rs`.

Override or add servers in `~/Library/Application Support/com.devlite.editor/language_servers.json` (edited by you only; the app never writes it):

```json
{
  "pyright": { "idleShutdownSecs": 60 },
  "jdtls": { "args": ["--java-executable", "/opt/homebrew/opt/openjdk/bin/java", "-data", "${dataDir}"] },
  "gopls": { "enabled": false },
  "zls": { "command": "zls", "languages": ["zig"], "rootMarkers": ["build.zig"] }
}
```

Fields: `command`, `args`, `languages`, `rootMarkers`, `initializationOptions`, `idleShutdownSecs` (0 = stop as soon as the last file closes), `enabled`.

**Problems panel** (bottom panel): language-server diagnostics, plus **ESLint: File**, **ESLint: Project** and **tsc --noEmit** buttons. These run the project's own `node_modules/.bin` tools (nearest package up to the workspace root) only when clicked. Note that ESLint loads the project's config file, which is JavaScript. Nothing runs on save or on a timer.

## Git

DevLite runs your own `git` (found on the login-shell `PATH`), so your config, hooks, credential helpers and SSH agent apply. Status refreshes after git operations, when `.git/HEAD`, the index or refs change, and when files change while Source Control is visible (debounced 300 ms); nothing polls.

- Git never waits for input inside DevLite (`GIT_TERMINAL_PROMPT=0`). If push or pull needs a password, passphrase or host-key confirmation, DevLite says so; run the command once in the terminal (or set up a credential helper / SSH agent).
- Commit hooks run, as with the CLI. Every git command has a timeout (3 minutes for commit/push/pull) and is stopped together with its child processes.
- Not in this phase: discarding changes, stash, merge/rebase UI, per-line staging, blame, change markers in the editor gutter.

## Databases

Open **Database** in the bottom panel and add a connection with **+**. Nothing connects until you press Test, Connect or Run.

| Type | How | Notes |
|---|---|---|
| PostgreSQL | native driver (tokio-postgres) | TLS off / if available / required (certificate verified) |
| MySQL / MariaDB | native driver (mysql_async) | TLS off / required. `sha256_password` accounts are not supported |
| SQLite | the bundled SQLite | Opens existing files only: one you choose in the file dialog, or one inside the open folder |
| MongoDB | your `mongosh` | Scripts run as in mongosh; the last value is shown (cursors are read up to the row limit) |

- **Passwords** are stored in the macOS Keychain (Windows Credential Manager / Secret Service on other systems), one entry per connection under `com.devlite.editor`. They are never written to DevLite's database or logs and never sent back to the UI. MongoDB gets its connection string through mongosh's environment, not its command line.
- **Results**: every statement of a script gives a result (rows, or the affected-row count). At most the chosen row limit (100–10,000) is kept per result; the rest is counted. Cells are cut at 10,000 characters, and one run keeps at most 64 MB.
- **Stopping**: Cancel asks the server to stop the query (PostgreSQL cancel request, MySQL `KILL QUERY`, SQLite interrupt, mongosh is killed). Queries stop after 5 minutes. A connection that does not stop is closed.
- **Read-only** connections make the server refuse writes (PostgreSQL `default_transaction_read_only`, MySQL `SET SESSION TRANSACTION READ ONLY`, SQLite read-only open). Not available for MongoDB.
- One query runs at a time per connection. Connections close on Disconnect, when the connection is edited or deleted, and when DevLite quits.
- Build without database support (smaller binary): `cd src-tauri && cargo build --release --no-default-features`.
- Not in this phase: schema browser, editing rows in the grid, export to files, query history, SSH tunnels, client certificates.

## Updates

DevLite asks GitHub for the newest release when it starts and when you come back to it (at most every 6 hours). A newer version opens a card once, with **Download** and **What’s New**, and shows as **Update to x.y.z** in the status bar until it is installed. Download gets the `.dmg` in your browser; quit DevLite, open it and drag DevLite to Applications. Turn the check off in Settings → Updates; **Check for Updates** in the command palette (⌘⇧P) always works.

To publish a version:

```bash
node scripts/set-version.mjs 0.2.0
git commit -am "Version 0.2.0"
git tag v0.2.0
git push origin HEAD v0.2.0
```

The tag starts [release.yml](.github/workflows/release.yml), which builds the Apple silicon `.dmg` and publishes it on the releases page. Without the Apple Developer ID secrets the `.dmg` is only ad-hoc signed, so macOS blocks each download until it is allowed in System Settings → Privacy & Security.

## Run tasks (`.devlite/tasks.json`)

```json
{ "tasks": [{ "label": "Lint", "command": "npx eslint ." }] }
```

Tasks appear in the bottom panel's **Tasks** tab with their full command line. A task runs only when you click **Run**: it opens a new terminal in the workspace folder and types the command there. Commands containing line breaks or control characters are refused.

# DevLite — Technical Architecture (v0.1, approved 2026-12-13)

> Status: **Approved** on 2026-12-13 and implemented in phases 1–10 (decisions in `docs/adr/`,
> measurements in `docs/perf/`). Still open from §13: the license and the final bundle id.
> Primary target: macOS Apple Silicon. Secondary: Windows x64, Linux x64.
> Every performance number here is a **target to be measured**. None of them are claims.

---

## 0. Guiding principles

1. **Nothing runs until the user needs it.** Every subsystem except the editor core, the file explorer and the status bar starts lazily and can be stopped.
2. **Rust owns processes, files and I/O. The WebView owns rendering.** The frontend never gets raw shell or raw filesystem access. It calls narrow, validated commands.
3. **Push instead of poll.** File-watcher and process events drive updates. Nothing uses timers to check state.
4. **One editor engine.** CodeMirror 6 for every language. A language is data (a descriptor) plus an optional LSP server, not new code.
5. **Use what is installed on the system.** DevLite bundles no language runtimes, compilers or language servers. It finds them, reports them and lets the user set their paths.
6. **Measure, then optimize.** Each phase ends with a memory/CPU check using the method in §11.

---

## 1. Technical architecture

### 1.1 Process model

```
┌──────────────────────────────── DevLite.app ─────────────────────────────────┐
│                                                                              │
│  Rust core process (Tauri 2, tokio runtime shared with Tauri)                │
│  ┌────────────┐ ┌──────────┐ ┌───────────┐ ┌──────────┐ ┌────────────────┐   │
│  │ workspace  │ │filesystem│ │ terminal  │ │   lsp    │ │resource_manager│   │
│  │ (roots,    │ │(read/    │ │ (PTY      │ │ (spawn,  │ │ (registry of   │   │
│  │  settings, │ │ write,   │ │  sessions)│ │  route,  │ │  every child   │   │
│  │  SQLite)   │ │ watch,   │ │           │ │  idle-   │ │  process and   │   │
│  │            │ │ search)  │ │           │ │  kill)   │ │  heavy feature)│   │
│  └────────────┘ └──────────┘ └───────────┘ └──────────┘ └────────────────┘   │
│  ┌────────────┐ ┌──────────┐ ┌───────────┐ ┌──────────┐                      │
│  │ git (CLI)  │ │ markdown │ │ runtimes  │ │ database │  ← lazily initialised │
│  └────────────┘ └──────────┘ └───────────┘ └──────────┘                      │
│            ▲  Tauri IPC: invoke() commands + Channels for streams            │
│            ▼                                                                 │
│  System WebView (WKWebView on macOS, WebView2 on Windows, WebKitGTK on Linux)│
│  React shell + CodeMirror 6 + lazily loaded panels (xterm.js, markdown, …)   │
└──────────────────────────────────────────────────────────────────────────────┘
        │ spawns on demand (each tracked by resource_manager)
        ▼
   login shell in PTY · language servers (stdio) · git · eslint/prettier/tsc · psql/mongosh
```

- **Tauri 2 uses the operating system's WebView.** It does not bundle Chromium, so the app binary is small. The WebView still runs separate WebKit processes on macOS (`com.apple.WebKit.WebContent`, plus GPU/Networking). Our measurements must include them (§11).
- **One window, one WebView.** We do not create a WebView per panel. Panels are React components that mount only when they are opened.

### 1.2 Frontend layers

| Layer | Responsibility | Notes |
|---|---|---|
| `app/` | Shell layout, panel registry, command palette, keybindings | Always loaded |
| `modules/editor` | CodeMirror views, tab model, split panes | Always loaded |
| `modules/explorer` | Virtualized tree, file operations | Always loaded |
| `modules/languages` | Language registry, lazy grammar loader, LSP client adapter | Grammar per language loaded on first use |
| `modules/terminal`, `markdown`, `diagnostics`, `git`, `database`, `settings` | Feature panels | `React.lazy` + dynamic `import()`; each is a separate Vite chunk |
| `services/` | Typed wrappers around Tauri `invoke` / `Channel` | The only code that touches IPC |
| `stores/` | Zustand stores (tabs, layout, workspace, diagnostics) | Small, sliced, selector-based |

**Editor state lives outside React.** CodeMirror `EditorState` objects stay in a plain `Map<tabId, EditorState>` held by the editor module. React holds only tab metadata (id, path, dirty flag, language). Keystrokes never cause a React render. Cursor position reaches the status bar through a throttled (~50 ms) store update.

### 1.3 IPC design

- **Request/response:** `#[tauri::command]` functions with typed, serde-validated arguments. They return `Result<T, AppError>`. `AppError` is a `thiserror` enum that serializes to `{ kind, message }`.
- **Streams** (PTY output, LSP messages, search results, long git ops): `tauri::ipc::Channel<T>`. Batched on the Rust side, at most 1 flush per ~8 ms or 32 KB. This avoids one IPC event per byte.
- **Large file contents:** returned as `tauri::ipc::Response` (raw bytes). This avoids JSON-encoding megabytes of text.
- **No generic "exec" or "read any path" command exists.** See §7 (Security).

### 1.4 Persistence

| Data | Store | Why |
|---|---|---|
| Recent projects, last session (open tabs, layout, cursor), runtime-detection cache, DB connection profiles (no secrets) | SQLite (`rusqlite`, bundled) in the app data dir | Structured, transactional, single small file |
| User settings, keybindings | `settings.json` / `keybindings.json` in the config dir | Human-editable, diff-friendly |
| Project settings | `<project>/.devlite/settings.json` | Committable per project |
| DB passwords, tokens | OS keychain (`keyring` crate) | Never stored in SQLite or logs |

SQLite opens at startup with a single connection and WAL mode. It is written only on meaningful events (debounced session save), not continuously.

---

## 2. Technology selection justification

| Choice | Why | Rejected alternative |
|---|---|---|
| **Tauri 2** | Uses the system WebView, so no bundled Chromium. Has a Rust backend, a capability-based permission model and first-class macOS ARM builds. | Electron: bundles Chromium + Node, which means a large binary and a high memory floor. |
| **Rust** | Predictable memory with no GC. Mature crates for PTY, file watching, gitignore-aware walking and markdown. Safe concurrency for process management. | Go/Node sidecars: an extra runtime and an extra process. |
| **React + TS (strict)** | You asked for it. A large talent pool. Discipline is required: no editor text in React state. | Solid/Svelte would be slightly lighter. Kept as an option only if profiling shows React is a problem. |
| **Vite** | Fast dev server. Native ES-module code splitting for lazy panels and grammars. | — |
| **CodeMirror 6** | Modular. Renders only the viewport. Handles large documents with a rope-like text structure. Each language is a small separate package. | Monaco: a monolithic bundle, heavy workers, a high memory floor. |
| **xterm.js** (terminal renderer) | The only mature web terminal emulator. Loaded only when the first terminal opens. | Writing our own VT parser is not realistic for an MVP. |
| **SCSS** | You asked for it. Compiles to plain CSS with no runtime. | CSS-in-JS: has a runtime cost. |
| **Zustand** | Tiny. Selector-based subscriptions avoid broad re-renders. | Redux: more boilerplate. Context: re-render storms. |
| **SQLite** | Embedded, zero-config, one file. | — |
| **portable-pty** | Cross-platform PTY (macOS/Linux openpty, Windows ConPTY). Used by WezTerm. | — |
| **LSP over stdio** | The industry standard. Gives us dozens of languages with no per-language editor code. | — |
| **Git CLI** | Respects the user's config, hooks, credential helpers and SSH agent. No libgit2 binary weight. | `git2`/libgit2: a larger binary and behaviour that differs from the CLI. |

---

## 3. Universal language support strategy

### 3.1 Language descriptor (data, not code)

Each language is one entry in `modules/languages/registry.ts`:

```ts
interface LanguageDescriptor {
  id: string;                    // "typescript", "python", ...
  name: string;
  extensions: string[];          // [".ts", ".mts", ".cts"]
  filenames?: string[];          // ["Dockerfile", "Makefile"]
  shebangs?: string[];           // ["python", "python3"]
  loadSyntax: () => Promise<Extension>; // dynamic import → separate chunk
  lspServerId?: string;          // key into the server registry (§4)
  comment?: { line?: string; block?: [string, string] };
  indentUnit?: string;
}
```

**Detection order:** exact filename → extension → shebang (first line) → plain text.
Detection is pure and synchronous. Only the grammar load is async.

### 3.2 Capability tiers (graceful degradation)

| Tier | Available when | Features |
|---|---|---|
| **0 – Text** | Always | Editing, search/replace, bracket matching, auto-indent (generic), line numbers, folding by indentation |
| **1 – Syntax** | Grammar chunk loaded (instant, bundled) | Highlighting, language-aware folding/indentation, comment toggling, local word completion |
| **2 – Intelligence** | Language server installed **and** the user opened a file of that language | Completion, diagnostics, hover, go-to-definition, references, formatting, symbols |

Tier 2 never blocks Tier 1. If a server is missing, crashes or is slow, the user still has a fully working editor. The status bar shows the reason ("pyright not found — configure").

### 3.3 Language matrix (MVP)

| Language / format | CM6 syntax source | Default LSP server (user-installed, optional) |
|---|---|---|
| JavaScript, TypeScript, JSX, TSX, Node.js | `@codemirror/lang-javascript` | `typescript-language-server` |
| HTML | `@codemirror/lang-html` | `vscode-html-language-server` |
| CSS / SCSS | `@codemirror/lang-css` / `@codemirror/lang-sass` | `vscode-css-language-server` |
| JSON | `@codemirror/lang-json` | `vscode-json-language-server` |
| Vue | `@codemirror/lang-vue` | `vue-language-server` |
| Svelte | `@replit/codemirror-lang-svelte` | `svelteserver` |
| Python | `@codemirror/lang-python` | `pyright-langserver` (alt: `pylsp`) |
| Java | `@codemirror/lang-java` | `jdtls` |
| PHP | `@codemirror/lang-php` | `intelephense` (alt: `phpactor`) |
| Go | `@codemirror/lang-go` | `gopls` |
| Rust | `@codemirror/lang-rust` | `rust-analyzer` |
| C / C++ | `@codemirror/lang-cpp` | `clangd` |
| Ruby | `@codemirror/legacy-modes` (ruby) | `ruby-lsp` (alt: `solargraph`) |
| C# | `@codemirror/legacy-modes` (clike/csharp) | `csharp-ls` |
| SQL, PostgreSQL, MySQL, SQLite | `@codemirror/lang-sql` (dialect chosen by extension or by the DB connection) | `sqls` (optional) |
| MongoDB query files (`.mongodb`, `.mongodb.js`) | JavaScript grammar | — |
| YAML | `@codemirror/lang-yaml` | `yaml-language-server` |
| XML | `@codemirror/lang-xml` | `lemminx` |
| Markdown | `@codemirror/lang-markdown` | `marksman` |
| Dockerfile | legacy-modes (dockerfile) | `docker-langserver` |
| Shell / Bash | legacy-modes (shell) | `bash-language-server` |
| PowerShell | legacy-modes (powershell) | PowerShell Editor Services (advanced, later) |
| TOML | legacy-modes (toml) | `taplo` |
| GraphQL | `cm6-graphql` | `graphql-lsp` |

Each grammar is its **own Vite chunk**. Opening a `.py` file downloads (from the local bundle) and parses only the Python grammar. JavaScript users never load Java's grammar.

### 3.4 Linters and formatters outside LSP

- **ESLint:** prefer `vscode-eslint-language-server` when it is installed. Otherwise, a "Run ESLint" command runs the **project-local** `node_modules/.bin/eslint --format json <file>`.
- **Prettier:** "Format document" runs the project-local Prettier over stdin when it exists. Otherwise it falls back to the LSP `textDocument/formatting`.
- **Project-wide checks** (`tsc --noEmit`, `eslint .`, `mypy`, `cargo check`): run on demand only, from the Diagnostics panel. Never on a timer.

---

## 4. LSP architecture

### 4.1 Components

```
Frontend                                   Rust (src-tauri/src/language_servers)
┌──────────────────────────────┐          ┌───────────────────────────────────────┐
│ LspClient (per server inst.) │  invoke  │ LspManager                            │
│  - document sync (didOpen/   │ ───────► │  - ServerRegistry (from config)       │
│    didChange incremental)    │          │  - instances: (serverId, root) → Inst │
│  - CM6 extensions:           │ Channel  │  - refcount of open documents         │
│    completion, hover, lint,  │ ◄─────── │  - idle-shutdown timers               │
│    goto-def, references,     │          │ ServerInstance                        │
│    format                    │          │  - child process (stdio)              │
└──────────────────────────────┘          │  - Content-Length framing             │
                                          │  - stderr → ring buffer (debug only)  │
                                          └───────────────────────────────────────┘
```

- **Rust handles transport and lifecycle only:** spawn, framing, routing and shutdown. It forwards JSON-RPC payloads without understanding them (no deserialize/re-serialize of large messages beyond the envelope).
- **The frontend handles protocol semantics** with a small, purpose-written client (~600–900 LOC). It maps LSP results to CodeMirror's `autocompletion`, `hoverTooltip`, `linter` and keymap commands. We are not adopting a generic LSP library that assumes WebSockets.

### 4.2 Server registry (`language_servers.json`, user-overridable)

```json
{
  "pyright": {
    "command": "pyright-langserver",
    "args": ["--stdio"],
    "languages": ["python"],
    "rootMarkers": ["pyproject.toml", "setup.py", "requirements.txt", ".git"],
    "initializationOptions": {},
    "idleShutdownSecs": 300
  }
}
```

The user can override `command` with an absolute path in settings. `PATH` resolution uses the user's **login-shell PATH**, which is captured once at startup. GUI apps on macOS do not inherit the terminal PATH, so this step is required to find `nvm` or `pyenv` binaries.

### 4.3 Lifecycle (the key to not loading unneeded services)

1. **No server starts at app launch or when a folder opens.**
2. When the **first document of language L opens** and L has a server configured: resolve the executable. If it is missing, show a status-bar hint and stay at Tier 1. If it is present, spawn one instance per `(serverId, workspaceRoot)`.
3. Each open document increments the instance's refcount. Closing it decrements.
4. When the refcount reaches 0, start an **idle timer** (default 5 min, configurable, 0 = immediate). If it expires: send `shutdown` → `exit`, wait 2 s, then kill.
5. **Hard limits:** a maximum number of concurrent servers (default 4). The resource manager can stop any server manually. Crash-restart uses backoff, with a maximum of 3 attempts.
6. **Diagnostics only for open documents.** We send `didOpen` only for files the user actually opened. We never open the whole project into the server.
7. App quit: every server is shut down gracefully, with a parallel timeout.

So a TypeScript-only session never spawns a Java/Python/Go server. A session that only reads a README spawns nothing.

---

## 5. Terminal and runtime architecture

### 5.1 Terminal

- **Rust:** `portable-pty` opens a PTY. It spawns the user's **login shell** (`$SHELL -l` on macOS/Linux; PowerShell or `cmd` on Windows) with `cwd` set to the workspace root (or a chosen folder).
- **Read loop:** one blocking reader thread per PTY. Output goes into a buffer that is flushed to a `Channel<Vec<u8>>` (≤ 8 ms / 32 KB batches).
- **Input:** `terminal_write(id, bytes)` writes to the PTY master. `terminal_resize(id, cols, rows)` resizes it.
- **Cleanup:** closing a tab sends SIGHUP to the **process group**, waits, then sends SIGKILL. Then the reader thread is joined and the session is removed from the resource registry. App quit closes all sessions. An optional "close idle terminals after N minutes" setting is off by default.
- **Frontend:** xterm.js plus the fit addon. Both are lazy-loaded with the first terminal. Scrollback is capped (default 5,000 lines, configurable). The WebGL renderer is **not** used by default (it costs GPU memory). Use the DOM/canvas renderer and measure.

### 5.2 Runtime detection

- `runtimes` module: a static table of known tools (node, npm, pnpm, yarn, bun, python3, python, pip, java, javac, mvn, gradle, go, cargo, rustc, gcc, g++, clang, clang++, php, composer, ruby, gem, dotnet, docker, psql, mysql, mongosh, sqlite3, git).
- Detection runs **only when needed**: when the Runtimes panel opens, or when a run task needs a tool. It does not run at startup. It resolves the path via the login-shell PATH or a user override, then runs `<tool> --version` with a 3 s timeout, in parallel.
- Results are cached in SQLite, keyed by `(path, mtime)`. A cached entry is reused until the binary changes.
- A missing tool gives a clear error: *"`go` was not found on PATH (/usr/local/bin:…). Install Go or set its path in Settings → Runtimes."*

### 5.3 Running code (explicit user action only)

- **Run tasks** come from three sources:
  1. Detected templates (`package.json` scripts → `npm run <x>`; `Cargo.toml` → `cargo run`; `main.go` → `go run .`; `*.py` → `python3 <file>`; `Main.java` → `javac` + `java`; `*.c/*.cpp` → `gcc/g++ -o` then run; `*.php` → `php <file>`).
  2. User-defined `.devlite/tasks.json`.
  3. The user typing in the terminal.
- **Running a task opens or uses a terminal and types the command into it**, so the user sees exactly what runs. That always happens after a click or keybinding. Nothing runs on file open, save or project open.
- The frontend sends `{ taskId }` or a template id plus a file path, **not a free-form command string**. Rust builds the argv from the template and quotes the file path safely for the target shell.

---

## 6. Memory and CPU optimization strategy

Mapped to your 20 requirements:

| # | Requirement | Mechanism |
|---|---|---|
| 1 | Lazy-load non-essential modules | Terminal, markdown, git, diagnostics, database and settings UI are separate chunks behind `React.lazy`. The Rust DB module is behind a Cargo feature and initialized on first use. |
| 2 | On-demand LSP | §4.3: spawn on first document of that language. |
| 3 | Terminate inactive LSP | Refcount + idle timer + manual stop. |
| 4 | No continuous background checking | Diagnostics come only from LSP push for open files, plus explicit "Check project". No timers. |
| 5 | Efficient React rendering | Editor text and selection are outside React. Zustand selectors with shallow equality. `memo` on tree rows and tabs. No context that holds fast-changing values. |
| 6 | Avoid unneeded state updates | Cursor/status updates are throttled. File-watcher events are coalesced in Rust before they reach JS. |
| 7 | Virtualized explorer | A flattened "visible rows" array with fixed row height and a custom windowing component (~100 LOC, no library). Only ~40 DOM rows exist at any time. |
| 8 | Efficient FS watchers | `notify` (FSEvents on macOS, a single recursive stream) + `notify-debouncer-full` (100 ms). Events are filtered against ignore rules **in Rust**. |
| 9 | Ignore generated dirs | Default excludes: `node_modules`, `.git`, `dist`, `build`, `coverage`, `target`, `.next`, `.venv`, `__pycache__`, plus `.gitignore` (via the `ignore` crate). User-configurable. |
| 10 | No repeated directory scans | The explorer lists **one directory at a time**, on expand. Listings are cached in Rust and invalidated by watcher events. No full-tree walk at project open. |
| 11 | Lazy Markdown preview | Rendered in Rust (`pulldown-cmark` + `ammonia`) only while the preview pane is open, debounced (150 ms). Only the visible doc. |
| 12 | Release terminal processes | §5.1 process-group kill + reader-thread join. |
| 13 | No polling | Git refresh is triggered by watcher events on `.git/HEAD`, `.git/index` and working-tree changes (debounced 300 ms), or manually. |
| 14 | Efficient caching | Directory listings, runtime detection and git status are cached with explicit invalidation. Caches are bounded (LRU where unbounded growth is possible). |
| 15 | Memory cleanup on tab close | Drop `EditorState`, notify the LSP (`didClose`), clear that file's diagnostics, release undo history. Closed tabs keep only the path for "reopen closed tab". |
| 16 | No unnecessary workers | No Web Workers in the MVP. CodeMirror parses incrementally on the main thread within time slices. |
| 17 | No telemetry | None. No network calls except user-initiated git push/pull and DB connections. The update check asks GitHub for the newest release (at most every 6 h, when DevLite starts or gets focus) and can be turned off in Settings; it never downloads or installs by itself. |
| 18 | Don't load the whole project into memory | Files are read only on open. Search streams results from Rust (`ignore` + `grep-searcher`) without loading files into JS. |
| 19 | Diagnostics only for relevant files | Only open documents are sent to the LSP. The diagnostics panel shows open files by default, with an optional "workspace" toggle when the server supports it. |
| 20 | Profile Rust and frontend separately | Rust: RSS of the main process + `dhat`/Instruments allocations in dev builds. WebView: RSS of the WebKit processes + Safari Web Inspector heap snapshots. Reported as separate rows in the perf report. |

**Large files:**
- > 2 MB: disable syntax highlighting by default and offer a one-click enable.
- > 20 MB: open read-only with a warning.
- > 100 MB: refuse, and suggest the terminal (`less`).
- Binary files are detected (NUL-byte sniff) and not opened as text.

**Inactive tabs:** an `EditorState` is cheap (text + history), but with many tabs we cap undo history depth for background tabs. Only the **visible** pane(s) have an `EditorView` (DOM). Switching tabs swaps state into the existing view.

### 6.1 Resource manager

Rust `resource_manager` keeps a registry:

```rust
struct ResourceEntry {
    id: ResourceId,
    kind: ResourceKind,        // Terminal | LanguageServer | Task | GitOp | DbConnection | Feature
    label: String,             // "pyright (/proj)", "zsh — tab 2"
    pid: Option<u32>,
    started_at: Instant,
    last_active: Instant,
}
```

- Every module registers and deregisters through this registry. There is no other way to spawn children.
- The **Resources panel** (lazy) shows entries with per-process RSS/CPU. These are sampled **only while the panel is open** (`sysinfo`, refreshed only for the listed PIDs, every 2 s).
- Actions: stop individual entries, "Stop all idle language servers", "Close idle terminals".
- The frontend also reports open tabs and mounted heavy panels, so the panel shows the whole picture.

---

## 7. Security

| Area | Measure |
|---|---|
| Workspace scoping | Rust keeps a set of **authorized roots** (folders the user opened via the native dialog). Every fs command canonicalizes the path (`dunce::canonicalize` on Windows), resolves symlinks and rejects anything outside the authorized roots. New-file paths: canonicalize the parent, validate the name (no `..`, no NUL, no separators). |
| Tauri capabilities | Minimal capability file: only our custom commands + `dialog:open`. **The generic `fs` and `shell` plugins are not enabled.** |
| Command injection | Processes are spawned with `Command::new(program).args([...])`, never via `sh -c` with interpolated strings. Task templates build argv in Rust. |
| Shell access | The only shell is the interactive PTY the user opens. There is no "execute string" IPC command. |
| XSS → RCE path | Strict CSP (`default-src 'self'`, no `unsafe-eval`, no remote origins). Markdown HTML sanitized with `ammonia`. Links open in the system browser. No remote content in the WebView. |
| Secrets | DB passwords go in the OS keychain. Logging never includes env vars, command env or file contents. LSP stderr is kept in memory only (ring buffer) and shown on request. |
| Git | `GIT_TERMINAL_PROMPT=0` for UI-driven ops. If auth is needed, tell the user to run the command in the terminal. |

---

## 8. Complete folder structure

```
DevLite/
├── docs/
│   ├── ARCHITECTURE.md          ← this document
│   ├── adr/                     # Architecture Decision Records (one per decision)
│   └── perf/                    # benchmark method + per-phase reports
├── scripts/
│   └── bench/                   # measurement scripts (startup, RSS sampling, CPU idle)
├── src/                         # Frontend (React + TS)
│   ├── main.tsx
│   ├── app/                     # App shell, layout, panel registry, command palette, keybindings
│   ├── components/              # Reusable UI: SplitPane, VirtualList, Tabs, ContextMenu, Icon, Button
│   ├── modules/
│   │   ├── editor/              # EditorHost, tab model, split view, CM6 base setup, themes
│   │   ├── explorer/            # Tree model, VirtualTree, file ops, quick-open
│   │   ├── terminal/            # (lazy) xterm host, terminal tabs, run tasks
│   │   ├── languages/           # registry.ts, detect.ts, loaders/, lsp/ (client, cm6 adapters)
│   │   ├── markdown/            # (lazy) preview pane
│   │   ├── diagnostics/         # (lazy) problems panel, on-demand checks
│   │   ├── git/                 # (lazy) status, diff view, commit, branches
│   │   ├── database/            # (lazy) connections, query runner, result grid
│   │   ├── workspace/           # recent projects, session restore
│   │   ├── settings/            # (lazy) settings UI, keybindings UI
│   │   └── resources/           # (lazy) resource manager panel
│   ├── services/                # ipc.ts (typed invoke/Channel), one file per backend module
│   ├── stores/                  # Zustand: tabs, layout, workspace, diagnostics, status
│   ├── hooks/
│   ├── types/                   # Shared TS types (mirrors Rust DTOs)
│   ├── styles/                  # SCSS: tokens, themes (dark/light), base
│   └── utils/
├── src-tauri/
│   ├── Cargo.toml
│   ├── tauri.conf.json
│   ├── capabilities/default.json
│   ├── resources/language_servers.json
│   └── src/
│       ├── main.rs
│       ├── lib.rs               # builder, state, command registration
│       ├── error.rs             # AppError
│       ├── commands/            # thin #[tauri::command] layer → modules
│       ├── workspace/           # authorized roots, settings, SQLite (db.rs, migrations/)
│       ├── filesystem/          # path guard, read/write, listing cache, watcher, search
│       ├── terminal/            # PTY sessions
│       ├── runtimes/            # detection, login-shell PATH, task templates
│       ├── language_servers/    # registry, manager, instance, framing
│       ├── diagnostics/         # on-demand external checkers (eslint/tsc/…) → LSP-shaped output
│       ├── markdown/            # render + sanitize
│       ├── git/                 # CLI wrapper, porcelain v2 parser
│       ├── database/            # (cargo feature "db") drivers, connection pool, keychain
│       └── resource_manager/    # registry, sampling
├── tests/
│   └── e2e/                     # WebDriver-based smoke tests (later phase)
├── index.html
├── package.json
├── tsconfig.json
├── vite.config.ts
└── README.md
```

---

## 9. Dependency list

### Frontend (runtime)

| Package | Purpose | Loaded |
|---|---|---|
| `react`, `react-dom` | UI | startup |
| `@tauri-apps/api` | IPC | startup |
| `zustand` | State | startup |
| `@codemirror/state`, `view`, `commands`, `language`, `search`, `autocomplete`, `lint` | Editor core | startup |
| `@lezer/highlight` | Highlight styles | startup |
| `@codemirror/lang-*` (javascript, html, css, sass, json, vue, python, java, php, go, rust, cpp, sql, yaml, xml, markdown) | Grammars | per language, lazy |
| `@codemirror/legacy-modes` | Ruby, C#, shell, PowerShell, Dockerfile, TOML | per language, lazy |
| `@replit/codemirror-lang-svelte`, `cm6-graphql` | Svelte, GraphQL | lazy |
| `@xterm/xterm`, `@xterm/addon-fit` | Terminal | lazy |
| `@tauri-apps/plugin-dialog` | Native folder picker | startup (tiny) |

**Not included:** UI kits, icon fonts (inline SVG sprite instead), router, date libs, lodash, a markdown JS lib (Rust renders), a virtual-list lib (custom).

### Frontend (dev)

`vite`, `@vitejs/plugin-react`, `typescript`, `sass`, `vitest`, `@testing-library/react`, `jsdom`, `eslint` + `typescript-eslint`, `prettier`.

### Rust

| Crate | Purpose |
|---|---|
| `tauri` (2.x), `tauri-plugin-dialog` | App framework, folder picker |
| `serde`, `serde_json` | IPC/config |
| `tokio` (already used by Tauri) | async, process, timers |
| `thiserror` | Error types |
| `log` + `env_logger` (dev) | Logging, with secrets never logged |
| `portable-pty` | PTY |
| `notify`, `notify-debouncer-full` | File watching |
| `ignore` | gitignore-aware walking/filtering |
| `grep-searcher`, `grep-regex` | Content search (ripgrep internals) |
| `rusqlite` (`bundled`) | App DB |
| `pulldown-cmark`, `ammonia` | Markdown → sanitized HTML |
| `dunce` | Clean canonical paths on Windows |
| `which` | Executable resolution |
| `sysinfo` | Per-PID memory/CPU (Resources panel only) |
| `keyring` | OS keychain |
| `tokio-postgres`, `mysql_async` | DB tools. **Behind Cargo feature `db`**, Phase 8 |
| — | MongoDB: via the system `mongosh --eval` initially, which avoids the heavy `mongodb` crate. Revisit later. |

**Toolchain prerequisites (macOS):** Xcode Command Line Tools, Rust (stable, `aarch64-apple-darwin`), Node ≥ 20 (Node 22 is installed). **Rust/Cargo is currently not installed on this machine.** We will need it in Phase 1 (`rustup`).

---

## 10. Performance risks

| Risk | Impact | Mitigation |
|---|---|---|
| **WebView memory floor.** WKWebView runs several WebKit processes. Their baseline is outside our control. | Sets the minimum idle RAM. | Measure in Phase 1 with an empty window, so it becomes the known baseline. Keep the DOM small and avoid large images/fonts. |
| **Language servers dominate RAM** (e.g., `jdtls`, `tsserver` and `rust-analyzer` can each use hundreds of MB on large projects) | The editor looks heavy even though the cost is the server's. | On-demand start, idle shutdown, concurrency cap, a per-server RSS display. The perf report separates "editor" from "language server" memory. |
| Terminal output floods (e.g., `npm install`, `cargo build`) | IPC overhead, UI jank | Rust-side batching. xterm write flow control. Capped scrollback. |
| Huge repos (100k+ files) | Watcher event storms, slow search | FSEvents single stream + Rust filtering + debouncing. Lazy per-directory listing. Streaming search with cancellation. |
| Large files | Parse cost, memory | Size thresholds (§6). CM6 viewport rendering. |
| React re-render cascades | CPU while typing | Editor outside React. Throttled status updates. Profiled in each phase with React Profiler. |
| JSON serialization of big payloads | CPU spikes, copies | Raw-byte responses for file contents. Channels for streams. |
| Grammar load jank on first open | Visible delay | Grammars are small. Preload the grammar for the active tab's language while the file is read. |
| Git status on huge repos | Slow refresh | `--porcelain=v2 -z`, debounced. Untracked-files mode is configurable. Cancel in-flight runs on new trigger. |
| Login-shell PATH capture (slow shell rc files) | Slower startup | Runs async after first paint. Cached across launches. |
| Binary size from DB crates | Disk footprint | Cargo feature flag. Mongo via CLI. |

---

## 11. Performance benchmarking method (summary; full method in `docs/perf/` in Phase 1)

- **Same machine, same project and same files** for DevLite and VS Code. Record machine model, macOS version, versions of both apps, and the test project commit.
- **VS Code memory = sum of all `Code Helper*` + main process.** DevLite memory = main process + its WebKit processes. Use `footprint` / `ps -o rss` and Activity Monitor's "Memory" (physical footprint). Each run's method is recorded.
- **Metrics:** cold start to first interactive editor (app emits a timestamped marker; external stopwatch script), idle RAM after 60 s, RAM with 10 / 30 tabs, with 1 terminal, with 1 active language server; idle CPU averaged over 60 s; CPU while typing (scripted input); disk footprint of the installed `.app`; time to show the explorer for a large project.
- **5 runs each, report the median and the range.** No numbers are reported without raw data in `docs/perf/`.

**Targets** (to be measured): cold start < 2 s; idle CPU ≈ 0 %; minimal idle RAM (the baseline is set after Phase 1 measurement); no persistent background services; responsive typing in large workspaces.

---

## 12. MVP development timeline (one engineer with AI assistance; estimates, not commitments)

| Phase | Scope | Est. | Exit criteria (verified, not assumed) |
|---|---|---|---|
| 1 | Tauri foundation: scaffold, strict TS, capabilities/CSP, AppError, SQLite, workspace roots + path guard, layout shell, bench scripts | 1 wk | App launches on macOS ARM. Path-guard unit tests pass. Baseline idle RAM/CPU recorded. |
| 2 | Editor + explorer: tabs, split, save/auto-save, find/replace, folding, virtualized tree, file ops, watcher, quick-open, content search, themes | 2 wk | 50k-file repo opens without freezing. Tab-close memory test. |
| 3 | Universal syntax: language registry, detection, lazy grammars for all listed languages, large-file modes | 1 wk | Every listed language highlights. Chunk-per-language verified in build output. |
| 4 | Terminal + runtimes: PTY, multi-tab, resize, cleanup, login-shell PATH, runtime detection, run tasks | 1.5 wk | No orphaned processes after close/quit (verified with `ps`). Runtime panel correct. |
| 5 | Markdown preview: Rust render, sanitize, split preview, scroll sync (basic) | 0.5 wk | GFM tables/tasks/code render. XSS test cases are sanitized. |
| 6 | LSP + diagnostics: manager, client, completion/hover/def/refs/format, problems panel, ESLint/Prettier/tsc on demand | 2.5 wk | TS, Python, Go, Rust and Java servers each tested. Idle shutdown verified. |
| 7 | Git: status, diff (CM6 merge view), stage/unstage, commit, push/pull, branches | 1.5 wk | Matches CLI output on test repos. |
| 8 | Database (optional feature): PG, MySQL, SQLite drivers; Mongo via `mongosh`; keychain; result grid | 1.5 wk | Connection test + query on each DB (local Docker containers). |
| 9 | Resource manager + optimization pass | 1 wk | Resources panel accurate. Full perf report vs VS Code. |
| 10 | Testing + production builds: e2e smoke, signed/notarized macOS `.dmg`, Windows/Linux builds | 1.5 wk | Installable artifacts. All tests green. |

**Total: about 14 weeks.** After each phase: run the tests, run a memory/CPU check, and record it in `docs/perf/phase-N.md` before moving on.

---

## 13. Architecture decisions to confirm before Phase 1

1. **Terminal renderer: xterm.js.** It is the only practical option. It is lazy-loaded.
2. **Markdown rendered in Rust** (not a JS library). It is smaller and safer.
3. **MongoDB through the `mongosh` CLI** initially, not the native driver.
4. **Custom thin LSP client.** We do not use a third-party CM6-LSP library.
5. **App name / bundle id:** `DevLite` / `com.devlite.editor` (change if you prefer your org's domain).
6. **License** for the project (e.g., MIT, or proprietary).

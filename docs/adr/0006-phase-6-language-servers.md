# ADR 0006 — Phase 6: Language servers and diagnostics

## Split of responsibilities

- **Rust (`src-tauri/src/lsp/`)**: transport and lifecycle only. It spawns the server with stdio
  pipes, frames messages (`Content-Length`, 64 MiB cap) and passes JSON-RPC through without
  interpreting it. It also counts open documents, runs idle shutdown, stops servers and keeps a
  16 KiB stderr tail per server.
- **Frontend (`src/modules/lsp/`)**: protocol semantics (`client.ts` 314 lines and
  `protocol.ts` 192), CodeMirror integration (`features.ts` 181) and session management plus
  commands (`lspActions.ts` 615). That is about 1,300 lines, or 1,560 with the store and
  Problems/References views. This is above the 600–900 line estimate in ARCHITECTURE §4; the
  extra is crash/startup handling, formatting, project checks and references.
- Messages reach the WebView over a per-instance `Channel<String>`. Exit, crash and idle stop
  are reported with the `lsp-exit` event.

## Lifecycle

- No server starts at launch. When a document opens, `lsp_resolve` finds a server for its
  language: the first enabled registry entry. The project root is the nearest folder with a
  root marker, never outside the workspace.
- One instance runs per (server, root), shared by every document of its languages. There is a
  limit of 4 instances. Each server gets its own process group, so stopping it also stops
  helpers such as tsserver and the JVM.
- **Idle shutdown.** When the last document closes, one `lsp-idle` thread waits until the
  earliest deadline (default 300 s). It sleeps on a condition variable rather than polling,
  and exits when no server is running.
- **Stop sequence.** `shutdown` request, then the reply or 1 s, then `exit`, then the process
  exit or 2 s, then `SIGKILL` to the process group. A waiter thread reaps the process and kills
  whatever is left of its group. That also closes a stdout pipe a leftover helper may hold.
- **On folder close and on quit**, every server stops in parallel. On quit this runs alongside
  the terminal shutdown.
- **Crashes.** After a crash, the server restarts after 1 s, 2 s, then 4 s, and DevLite reopens
  its documents. After 3 restarts it gives up and shows the stderr tail.
- **Startup failures.** A server that exits before `initialize` finishes is not restarted. The
  status bar and a notice show its own message, for example "jdtls requires at least Java 21".
- **Large files.** Files over 2 MB get no language server.

## Protocol choices

- Positions are UTF-16, the LSP default and also CodeMirror's unit.
- **Document sync.** Incremental when the server supports it. Edits within 40 ms are composed
  into one `didChange`, and pending edits are flushed before every request. A reload from disk
  sends the full text.
- **Completion.** `snippetSupport: false`, so servers send plain text. The server's sort order
  becomes a small boost. A list is reused while typing word characters unless the server marks
  it `isIncomplete`. A `textEdit` range and `additionalTextEdits` (auto-imports) are applied.
- **Hover and completion docs.** Rendered as text nodes plus highlighted code blocks, never as
  HTML.
- **Server requests.**
  - `workspace/configuration` is answered with `null`s, so servers use their defaults.
  - `workspace/applyEdit` is refused, because server-driven edits are not supported yet.
  - Unknown requests get `MethodNotFound`.
- **Keys.** F12 goes to definition, ⇧F12 finds references, ⇧⌥F formats. ⌘-click still adds a
  cursor; it is not go-to-definition.
- **References.** Shown in the bottom panel. Preview lines come from open documents or from
  reading up to 40 files.

## Formatting and project checks

- **Format.** For JS/TS/CSS/SCSS/JSON/Markdown/YAML/HTML/Vue/GraphQL, formatting first tries
  the project's Prettier over stdin. If the project has none, it falls back to the language
  server's `textDocument/formatting`. Only the changed region is replaced.
- **Checks.** ESLint (file or project) and `tsc --noEmit` run only from Problems-panel buttons.
  Each uses the nearest `node_modules/.bin` up to the workspace root, with a 180 s timeout and
  32 MiB of output.
- **vscode-eslint-language-server** is not used in this phase. The ESLint button covers
  on-demand linting.

## Security

- **What the WebView controls.** It chooses *which registered* server to start, for a folder
  inside the workspace (path-guarded). The program, arguments and environment come only from
  the built-in registry and `language_servers.json`, which the app never writes.
- **Executable resolution.** Executables come from the login-shell PATH; no shell is involved
  (argv only).
- **`lsp_send` is a pass-through.** It can send any JSON-RPC to a running server, including
  `workspace/executeCommand`. This is the same trust level as any LSP editor: what a server can
  do is decided by that server.
- **Project tools.** ESLint, tsc and Prettier are project-local programs, and ESLint loads the
  project's JavaScript config. They run only on an explicit click (or format command), never
  on open, save or a timer.
- **No logging of output.** Server stderr and check output are never logged. They are shown in
  the UI only on failure.

## Memory

- typescript-language-server defaults to `tsserver.useSyntaxServer: "never"`. One tsserver
  instead of a syntax + semantic pair measured ~150 MB less RSS with the same results.
- The LSP client, CodeMirror features and `@codemirror/lint` are a lazy chunk (12.9 KB gzip),
  loaded when the first document opens. Problems/References views are lazy too.

## Known gaps

- Not supported yet: rename, code actions, signature help, document symbols and semantic
  tokens.
- Diagnostics are mapped onto the current text. If the server publishes for an older version
  they can be briefly off by the edits made since.
- jdtls from Homebrew respects an existing `JAVA_HOME`. If that points to Java < 21, jdtls
  exits; the error is shown and docs/GUIDE.md has a workaround.
- gopls and rust-analyzer are in the registry but were not tested, because they are not
  installed on the test machine.

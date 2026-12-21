# Phase 6 measurements — language servers and diagnostics

Machine: MacBook Air M1, macOS (Darwin 27). Release build. Method: [METHOD.md](METHOD.md).
Raw output: `raw/phase-6-*.json`. The system was under load during all runs (load average 4–7).

## App (no language server running)

| Metric | Phase 5 | Phase 6 |
|---|---|---|
| Startup to first paint, median | 492 ms | **495 ms** (run 2, 8 of 9 launches); run 1: 524.5 ms. Each run had one launch that timed out with the window in the background (see METHOD.md) |
| Idle, welcome screen, footprint (app + WebKit) | 81.6 MB | **85.3 / 85.6 MB** (two runs) |
| Idle CPU | 0.0% | **0.0%** |
| App bundle | 9.20 MiB | **9.40 MiB** |
| Startup JS (index chunk), gzip | 222.5 KB | **225.4 KB** |
| LSP chunk (client, features, `@codemirror/lint`), gzip, loaded when the first file opens | — | **12.9 KB** (+1.1 KB Problems view on first use) |

Per process in the idle runs, Phase 6 vs Phase 5:
- devlite: 25.0 vs 25.0 MB
- WebContent: 41.0 vs 41.0 MB
- Networking: 6.3–6.6 vs 6.7 MB
- WebKit GPU: 13.0 vs 8.9 MB

The difference is in the GPU process, which no Phase 6 code touches. It is likely run-to-run
variance; it was not investigated further.

A first build loaded the LSP code eagerly. Its idle footprint measured 93.0 MB, with
WebContent at 53 MB (`raw/phase-6-idle-welcome-eager.json`, one run under load). Moving it to a
lazy chunk brought WebContent back to 41.0 MB. That shows the change helps, but one run per
build is not enough to attribute the full 12 MB to it.

## Language servers (`tests/lsp_live.rs`, release)

Each server is tested on a small project with a type error. The test runs initialize →
didOpen, waits for the first diagnostics, then checks hover, completion, definition,
references and formatting. Finally it closes the document and verifies idle shutdown
(`idleShutdownSecs: 2`) and that every process of the server's tree is gone.

| Server | Version | init | first diagnostics | RSS of server tree | completion | idle stop | leftovers |
|---|---|---|---|---|---|---|---|
| typescript-language-server (default: one tsserver) | 6.1.0 + TypeScript 6.0.3 | 117–266 ms | 506–604 ms | **359–387 MB** (3 procs) | 37–43 ms | 2.04 s, exit 0 | 0 |
| typescript-language-server, syntax + semantic tsserver | same | 94–329 ms | 620–1302 ms | 508–589 MB (4 procs) | 37–40 ms | 2.04 s, exit 0 | 0 |
| pyright-langserver | 1.1.414 | 114–129 ms | 311–349 ms | **134 MB** | 6 ms | 2.04 s, exit 0 | 0 |
| clangd (Apple) | 21.0.0 | 86–135 ms | 116–136 ms | **35 MB** | 9–16 ms | 2.04 s, exit 0 | 0 |
| jdtls (Homebrew, OpenJDK) | 1.64.0 | 1.9–2.0 s | 1.76–1.78 s | **654–697 MB** | 178–225 ms | 3.2 s, exit 0 | 0 |
| gopls | — | not installed: **not tested** | | | | | |
| rust-analyzer | — | rustup proxy present, component not installed: **not tested** | | | | | |

- RSS is the sum over the server's process tree right after the first diagnostics, on a 2–4
  file project. Real projects use more.
- The idle stop time is measured from the last `didClose`, including the 2 s idle timer.
- The frontend client (`client.ts`) was also run against real typescript-language-server and
  pyright (`client.live.test.ts`). The type error appeared, then disappeared after three
  incremental edits, and hover, definition and completion worked through the real client.
- **What this means for RAM:** opening a TS file adds ~360 MB, a Java file ~650–700 MB, a C
  file ~35 MB. All of it is returned 5 minutes after the last file of that language closes,
  or at once when the folder closes.

## Project checks (`tests/lsp_live.rs`, `project_checks_and_prettier`)

- `tsc --noEmit` on a two-file project: one TS2322 diagnostic found.
- ESLint 9 on one file: `no-unused-vars` (error) and `no-undef` (warning), in 222–352 ms.
- Prettier formatted from stdin correctly. Without a project Prettier, it falls back to the
  language server.

## Not measured

- Typing latency with a language server attached on a large file.
- Server memory on a real-size project.
- The app's own memory with many diagnostics shown.
- In-app (WebView) end-to-end interaction. The pieces were tested separately: Rust manager +
  real servers, the TS client + real servers, and the session manager + editor with a mocked
  backend.

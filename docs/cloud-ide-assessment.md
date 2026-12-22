# DevLite as a cloud IDE: technical assessment

Written 2026-12-22. Scope: could DevLite (this repository) become a fully cloud-based IDE in the
style of GitHub Codespaces, Gitpod or Replit, and what would it take? Every architectural claim
below was checked in the code and carries a `file:line` reference. Costs are order-of-magnitude
estimates from public list prices as I know them; check them against current price sheets before
using them in a budget.

---

## 0. Verdict at a glance

| | |
|---|---|
| **Feasible?** | **Yes.** The codebase is unusually well placed for it. |
| **Overall difficulty** | **Hard.** "DevLite in a browser against my own server" is *Medium*. A multi-tenant, Codespaces-class service with live collaboration is *Very Hard*, mostly because of infrastructure and security, not editor code. |
| **Rewrite needed?** | **No.** Keep the React/CodeMirror frontend (~16k lines) and the Rust domain logic (~9.1k lines, plus ~2.1k lines of tests). Replace the thin Tauri command layer (~3.3k lines), and build a new control plane and infrastructure around it. |
| **Timeline** | Remote/self-hosted mode: **2–3 months** (1–2 engineers). Multi-tenant beta: **6–9 months** (3–4 engineers). Collaboration and production hardening: **9–15 months** in total. |
| **Monthly running cost** | About **$150 (10 users) → $550 (100) → $3k (1k) → $22k (10k)** on rented bare metal, or roughly **3–6× that** on AWS/GCP on-demand. People cost more than servers until roughly 1k users (§7). |

The single biggest finding: **the Rust domain modules have no Tauri dependency at all.** Tauri
appears only in `lib.rs`, `state.rs`, `menu.rs` and `commands/*`. The one cross-link out of the
domain layer is a mutex helper (`src-tauri/src/terminal/mod.rs:23` uses `crate::state::lock`).
On the frontend, `invoke` is imported in exactly one file (`src/services/ipc.ts:1`). That is the
seam a remote backend plugs into.

---

## 1. What DevLite is today (verified)

### 1.1 Shape

- **Process model:** one Rust process that owns files, processes and I/O, plus the system WebView
  that only renders (`docs/ARCHITECTURE.md` §0 principle 2, §1.1).
- **IPC surface:** about 85 commands registered in one place, `src-tauri/src/lib.rs:28-130`
  (75 core commands plus 10 database commands behind the `db` feature, `lib.rs:111-125`).
- **Typed contract:** `src/types/ipc.ts:270-362` (`CommandMap`) declares every command's
  arguments and result. `src/services/ipc.ts:48-57` (`call`) is the only caller of `invoke`.
- **Streams:** three commands stream through Tauri `Channel`s: terminal output
  (`src/services/terminal.ts:5-9`), LSP messages (`src/services/lsp.ts:7-11`) and search results
  (`src/services/search.ts:8-12`).
- **Push events:** `fs-changed`, `git-changed`, `terminal-exit`, `lsp-exit`,
  `project-tabs-changed`, `close-check`, `open-initial`, `project-resumed` and `menu-open-folder`.
  They are emitted per page with `emit_to`, for example `src-tauri/src/commands/workspace.rs:281-286`
  and `src-tauri/src/commands/terminal.rs:36`, and received in `src/app/useAppEvents.ts:55-78`.
- **Errors:** `AppError` serialises to `{kind, message}` (`src-tauri/src/error.rs:64`) and the
  frontend normalises it (`src/services/ipc.ts:37-42`). That shape travels over a WebSocket
  unchanged.

### 1.2 Backend modules and how cloud-ready each one is

| Module | What it does (verified) | Cloud readiness |
|---|---|---|
| `filesystem/*` | Path guard: canonicalises, rejects symlink escapes (`filesystem/path_guard.rs:5-6,27-40`). Watcher (notify), quick-open index, ripgrep-crate search. | **High.** Runs unchanged in a Linux container. inotify watch limits need raising for big repos. |
| `terminal/mod.rs` | PTY via portable-pty, the user's login shell, 8 ms / 32 KB output batching (`terminal/mod.rs:1-9,25-28`), max 16 sessions. Output goes to a `Sink` callback, not to Tauri (`terminal/mod.rs:34-37`). | **High.** Missing: a server-side scrollback buffer. Today scrollback lives only in the browser's xterm (`src/modules/terminal/xterm.ts:13,76`), so a reconnect or a second device sees a blank terminal. |
| `git/mod.rs` | Runs the `git` CLI, argv only, `GIT_TERMINAL_PROMPT=0`, timeouts (`git/mod.rs:1-4,18-23`). Auth comes from the user's helpers and SSH agent (`git/mod.rs:437`). | **High** for local operations. Remote operations need a credential story (GitHub App or OAuth tokens through a credential helper). |
| `lsp/*` | Spawns servers and passes JSON-RPC through untouched; the protocol client is in the frontend (`lsp/mod.rs:1-7`). Max 4 instances (`lsp/mod.rs:25`), idle stop after 5 minutes (`lsp/registry.rs:14`). | **High** for one user. Collaboration needs a server-side authority for document state (§5). |
| `http/*` (POSTMAN) | Blocking `ureq` client. 10 MB response cap, 50 MB uploads that read **local file paths** (`http/mod.rs:19-22,194`). | **Medium.** No private or metadata IP filter, so in the cloud it is an SSRF tool (§9). Uploading from a local path must become a browser upload. |
| `markdown/*` | pulldown-cmark plus ammonia sanitising. Workspace images are inlined as `data:` URIs (`markdown/mod.rs:11-12,286-287`). | **High.** Already safe for untrusted content. |
| `database/*` | PostgreSQL, MySQL, SQLite, Mongo via `mongosh`. Passwords sit behind a `SecretStore` trait (`database/secrets.rs:7-11`), implemented with the OS keychain. | **Medium.** Swap the keychain for Vault or KMS (the trait makes that easy). A database on the user's laptop is unreachable from the cloud. |
| `resources/*` | Process sampling for macOS and **Linux `/proc`** (`resources/procs.rs:4,193-239`). | **High.** Linux support already exists. |
| `workspace/db.rs` | App SQLite: recent projects, `kv`, runtime cache, DB connection configs (`workspace/db.rs:11-31`). | **Medium.** Per-user state moves to a central Postgres. A per-workspace SQLite can stay for caches. |
| `shell_env.rs` | Asks the login shell for `PATH` once, because GUI apps on macOS get a minimal one (`shell_env.rs:1-6`). Costs 2.6 s (`docs/perf/phase-4.md`). | **Not needed** in a container whose image sets `PATH`. |
| `commands/tabs.rs` | Chrome-like project tabs as **child webviews in one native window** (`commands/tabs.rs:1-9,284-294`, `WebviewBuilder` plus `add_child`). | **Replace.** In a browser a project tab is a browser tab or a route. |
| `menu.rs`, native dialogs | Native menu. Folder and file pickers via `tauri_plugin_dialog`: `commands/workspace.rs:46-56`, `commands/http.rs:24-26`, `commands/database.rs:199-207`. `open_external` runs `/usr/bin/open` (`commands/markdown.rs:94-106`). | **Replace** with web equivalents: a server-side folder browser, an upload, `window.open`. |

### 1.3 Identity is the webview label

Each command learns *whose project* it acts on from the calling webview's label. The `Ws`
extractor reads `webview.label()` (`src-tauri/src/state.rs:182-193`), and `AppState` maps labels
to workspaces (`state.rs:105-116,135-142`). In a cloud agent the key becomes *(authenticated
user, workspace id, connection)*. That is a contained change, because domain code only ever sees
the `Workspace` struct (`state.rs:27-41`).

### 1.4 Frontend separability, measured

- `@tauri-apps/api` is imported in **9 files** in total: `services/ipc.ts`, three services for
  `Channel` (`terminal.ts`, `lsp.ts`, `search.ts`), the `Channel` type in `types/ipc.ts:1`, and
  four window or event users: `app/useAppEvents.ts:2`, `app/TopBar.tsx:2`,
  `stores/projectTabs.ts:2`, `modules/git/gitActions.ts:5`.
- All persisted user state goes through `kv_get`/`kv_set` (`src/services/kv.ts:7,17`): editor
  settings (`modules/settings/settingsStore.ts:23`), POSTMAN collections, environments and history
  (`modules/api/apiStore.ts:57-60`), and the editor session (`modules/editor/editorSession.ts:36,62`).
  Nothing uses `localStorage`. **Moving `kv` to a per-user server table therefore gives settings
  sync across devices almost for free.**
- **The e2e harness proves the frontend runs in an ordinary browser.** `e2e/harness.ts:7,455-460`
  uses `mockIPC`/`mockWindows` from `@tauri-apps/api/mocks` and answers commands from an
  in-memory backend. A caveat on the brief's wording: it does **not** mock every command. 52 of
  the ~85 are handled, and the rest fail with `Unsupported` (`e2e/harness.ts:452-454`), including
  `git_commit/push/pull`, `lsp_start/send`, `rename_path`, `create_dir`, `task_run` and every
  `db_*` command. It proves the UI is *separable*, not that every path has been exercised in a
  browser.
- The mocking point is significant. `mockIPC` swaps Tauri's low-level internal `invoke`, which
  also carries `Channel` callbacks and `plugin:event|listen`. A WebSocket shim installed at the
  same level could run the **unmodified** frontend against a remote agent. Section 4.2 recommends
  a cleaner `Transport` interface, but the shim shows the floor of effort is low.

---

## 2. Answers to the ten questions

### Q1. Is it possible?
**Yes.** The architecture already follows the client/agent split that cloud IDEs use: a thin
renderer that never touches disk or processes, and a backend that owns them behind a narrow, typed,
validated command set (`docs/ARCHITECTURE.md` §1.3, §7). VS Code's own remote architecture
(Remote-SSH, Codespaces, code-server) is exactly this split carried over a network. DevLite needs
a network transport and a hosting platform. It does not need a new design.

### Q2. Which features can run in the cloud?

| Feature | In the cloud? | Notes |
|---|---|---|
| Editor (CodeMirror, 35 language modes, find/replace, split view) | ✅ Unchanged | Runs in the browser. Keystrokes never cross the network. |
| Explorer and file operations | ✅ | One round trip per operation. |
| Quick open and project search | ✅ | Search already streams over a channel. |
| Terminals (PTY) | ✅ | Needs a server-side scrollback buffer and sessions that survive a disconnect. |
| Run tasks and runtime detection | ✅ | Simpler in a known container image. |
| LSP (completion, hover, definition, diagnostics) | ✅ | Adds round-trip latency to completion. Servers need RAM in the workspace (§9). |
| ESLint, tsc and Prettier on request (`check_run`, `format_prettier`) | ✅ | |
| Git (status, diff, stage, commit, branches, Git Graph) | ✅ | |
| Git push, pull and fetch | ✅ with work | Needs injected credentials (GitHub App or OAuth token via a credential helper). |
| Markdown preview | ✅ Unchanged | Already sanitised. |
| POSTMAN | ✅ with work | Needs an SSRF and egress policy. "localhost" now means the container, not the user's laptop. File upload must come from the browser. |
| Database tool | ⚠️ Partly | Works for databases reachable from the cloud. A database on the user's laptop or office LAN does not work without a tunnel. Secrets move to Vault or KMS. |
| Resources panel | ✅ | Linux `/proc` is already implemented. |
| Project tabs | 🔁 Redesign | Becomes browser tabs or an in-app switcher. Browser shortcuts collide (§9). |
| Native menu, title bar, full screen | 🔁 Web equivalents | |
| **New, required for a cloud IDE** | ❌ Not present | Port forwarding and preview URLs for dev servers, workspace lifecycle (create, stop, resume, delete), devcontainer-style images, quotas and billing, auth, sharing. |

### Q3. Can users reach projects, files, terminals, extensions, settings and environments from any device?

- **Projects, files and terminals: yes.** They live on the server, so any browser reaches them. A
  terminal survives a device switch only once the agent keeps PTYs alive across disconnects. Today
  closing the window kills them (`src-tauri/src/lib.rs:176-198`), and the agent also needs a ring
  buffer of recent output to replay.
- **Settings: yes, and cheap.** All of them go through `kv` (§1.4), so a per-user `kv` table makes
  them roam.
- **Environments: yes.** POSTMAN environments are already `kv` data (`modules/api/apiStore.ts:58`).
  Dev environments (toolchains) become container images, ideally driven by a `devcontainer.json`.
- **Extensions: not applicable today.** DevLite has **no extension system**. Languages are data
  plus an optional LSP from a user-edited `language_servers.json` (`src-tauri/src/lsp/registry.rs:1-3,13`).
  A per-user copy of that file can roam. A real extension marketplace would be a new product
  surface (an API, sandboxing, a registry) and should not be in the first scope.
- **Phones:** reachable but not productive. The layout is desktop-first, and CodeMirror on mobile
  keyboards is usable for quick edits only. **Tablets with keyboards: reasonable.**

### Q4. Architecture, technologies, infrastructure, database
See §4.

### Q5. Real-time sync, remote development, cloud storage, collaborative coding?

| Capability | Feasible | How hard, and why |
|---|---|---|
| **Remote development** (browser or desktop app → remote machine) | ✅ | **Medium.** This is the agent plus transport in §4.2. It also enables "DevLite desktop → my server over SSH", like VS Code Remote-SSH, which reuses the native app as it is. |
| **Cloud storage** (files persist between sessions) | ✅ | **Medium.** One persistent volume per workspace, snapshots to object storage, Git as the source of truth. |
| **Multi-device sync** (same workspace open on a laptop and a tablet) | ✅ mostly free | Both clients receive the same `fs-changed` push (`commands/workspace.rs:281`). Concurrent edits to one file are **last write wins, but guarded**: `write_text_file` refuses with `Conflict` if the file changed on disk since it was read (`src-tauri/src/filesystem/files.rs:108-126`). Safe, but not merged. |
| **Real-time collaborative editing** | ✅ with real work | **Hard.** Yjs plus `y-codemirror.next` gives shared text, cursors and presence. What makes it hard is that DevLite's documents are owned by each client: editor state lives in a per-client map (`docs/ARCHITECTURE.md` §1.2), saves write the whole file, and the LSP client is in the browser (`lsp/mod.rs:1-7`). With two clients, both would send `didChange` to one server. Collaboration needs **one authoritative document per file on the server** (a Yjs document in the agent) that feeds disk and LSP, with clients as peers. That changes the editor's save and LSP paths, which are the riskiest areas for regressions. |
| **Shared terminals** | ✅ | **Medium.** Fan PTY output out to several sockets, and decide who may type. |

### Q6. Complexity, effort and timeline
See §6.

### Q7. Costs
See §7.

### Q8. Can it start with minimal investment and scale gradually?
**Yes, and the code suits it.** Recommended path:

1. **Stage A, about $0 of infrastructure:** ship "remote mode" as a self-hosted agent. A user runs
   `devlite-agent` on their own VM, NAS or devbox and opens it in a browser (like code-server), or
   the desktop app connects to it. This validates the transport with no hosting bill.
2. **Stage B, about $100–300 a month:** one rented dedicated server with Docker and gVisor and a
   small control plane, invite-only. Per-user containers, auto-stop when idle.
3. **Stage C:** add hosts behind a scheduler (Nomad, or Kubernetes with Kata or gVisor) when
   utilisation passes about 60%. Snapshots go to object storage.
4. **Stage D:** multi-region, Firecracker microVMs with snapshot and restore for sub-second
   resume, collaboration, billing.

Each stage keeps the desktop app working, because the desktop build keeps using Tauri IPC (§10).

### Q9. Major challenges, security risks and performance limits
See §9.

### Q10. Can it be done without rewriting DevLite?
**Yes.** What is kept, changed and new:

| Part | Size (verified) | Fate |
|---|---|---|
| Rust domain modules (`filesystem`, `terminal`, `git`, `lsp`, `http`, `markdown`, `database`, `resources`, `runtimes`, `tasks`, `workspace`, `shell_env`, `error`) | ~9.1k lines plus ~2.1k test lines | **Kept.** Moved into a Tauri-free `devlite-core` crate. The only coupling is `terminal/mod.rs:23` → `state::lock`. |
| `commands/*`, `lib.rs`, `state.rs`, `menu.rs` | ~3.3k lines | **Kept for desktop.** The agent gets a parallel, thin router over the same core functions. |
| Frontend (React, CodeMirror, stores, modules) | ~16.2k lines | **Kept.** Changes are concentrated in `services/ipc.ts`, three streaming services, four window/event users, project tabs and native-dialog flows. |
| Editor document model | part of `modules/editor` | **Changed only for collaboration** (§5). |
| Control plane, orchestrator, gateway, infrastructure as code | 0 today | **New.** This is most of the work. |

One build constraint: the Rust crate depends on `tauri` (`src-tauri/Cargo.toml`), which on Linux
links WebKitGTK. A headless server agent should not. The crate split above is therefore the first
mandatory step, not an optional cleanup.

---

## 3. Feasibility and difficulty

- **Feasibility: possible.** No component is fundamentally incompatible with running remotely.
- **Difficulty by layer:**

| Layer | Difficulty |
|---|---|
| Crate split and transport abstraction | Easy–Medium |
| Agent server (WebSocket RPC, streams, events, reconnect, scrollback) | Medium |
| Web build (native dialogs, project tabs, shortcuts, CSP for a web origin) | Medium |
| Multi-tenant orchestration with real isolation | **Hard** |
| Security (untrusted code, SSRF, secrets, abuse) | **Hard** |
| Collaboration (CRDT plus server-authoritative docs plus LSP) | **Hard** |
| Running at scale (on-call, snapshots, capacity, multi-region) | **Very Hard** |

**Overall: Hard.** The editor side is the easy part. The platform is a product of its own.

---

## 4. Recommended architecture and stack

### 4.1 Target picture

```
 Browser (or the DevLite desktop app in "remote" mode)
   React + CodeMirror + xterm (today's frontend) ── Transport: WebSocket (RPC + streams + events)
                │  HTTPS / WSS
                ▼
 ┌──────────── Edge / Gateway ─────────────┐   ┌──────────── Control plane ────────────┐
 │ TLS, auth check (session JWT), routing  │◀─▶│ API (Rust axum or TypeScript)         │
 │ wss://<ws-id>.ide.example/ → workspace  │   │ Postgres: users, orgs, workspaces,    │
 │ https://<port>-<ws-id>.preview... →     │   │   kv (settings), quotas, audit, billing│
 │   forwarded dev-server ports            │   │ Auth: GitHub/Google OAuth (OIDC)      │
 └───────────────┬─────────────────────────┘   │ Secrets: Vault / cloud KMS            │
                 │                             │ Orchestrator client (Nomad/K8s API)   │
                 ▼                             └───────────────────────────────────────┘
 ┌──────── Workspace host (many per host) ────────┐
 │ microVM or sandboxed container per workspace   │
 │  (Firecracker / Kata / gVisor)                 │
 │   devlite-agent  ← devlite-core (today's Rust) │
 │   PTYs · LSP servers · git · user processes    │
 │   /workspace on a persistent volume            │
 └─────────────────────┬──────────────────────────┘
                       ▼
          Object storage (snapshots, backups, prebuilt images)
```

### 4.2 Transport: swap Tauri IPC for a WebSocket to an agent

- **Frontend:** introduce `Transport { call(cmd, args), openStream(cmd, args, onMsg), listen(event, cb) }`
  with two implementations:
  - `TauriTransport`: today's behaviour, unchanged, used by the desktop build.
  - `WsTransport`: one multiplexed WebSocket carrying JSON-RPC 2.0 requests, binary frames for
    PTY output, and server-pushed events.

  Change only `src/services/ipc.ts`, the `Channel` creation in `terminal.ts`, `lsp.ts` and
  `search.ts`, and the four `getCurrentWebviewWindow().listen`/`getCurrentWindow` users. The
  existing `runningInTauri()` guards (for example `src/modules/git/gitActions.ts:365`) become
  "has a backend" checks. Keep the `CommandMap` types as the single contract and generate the
  agent's router from them (or the reverse) so the two cannot drift.
- **Agent:** `devlite-agent`, a Rust binary on `axum` and `tokio`, reusing `devlite-core`. Each
  command handler is the same few lines as today's `commands/*`, minus Tauri types. Required
  additions:
  - **Resumable sessions.** PTYs and LSP servers stay alive for N minutes after a disconnect. A
    per-terminal ring buffer (for example 1 MB) is replayed on reconnect.
  - **Backpressure.** The 8 ms / 32 KB batching already exists (`terminal/mod.rs:26-27`). Add
    per-socket send-queue limits.
  - **Compression.** permessage-deflate for JSON; PTY bytes stay raw.
- **Why WebSocket and not gRPC or HTTP/2:** browsers support it natively, it gives one connection
  for RPC, streams and events, and every cloud IDE (code-server, Theia, Codespaces) does the same.
  WebTransport can come later.

### 4.3 Isolation, the non-negotiable part

The terminal runs arbitrary user code by design (`docs/ARCHITECTURE.md` §7: "The only shell is
the interactive PTY the user opens"). In a multi-tenant cloud, **plain Docker is not a sufficient
boundary.** Use one of:

- **Firecracker microVMs**, as Replit-style platforms and Fly.io do. Strongest isolation; snapshot
  and restore allows ~1 s resume. More operational work.
- **Kata Containers on Kubernetes.** A VM per pod with the Kubernetes ecosystem.
- **gVisor (runsc).** The simplest upgrade from Docker. Some syscall and I/O overhead; fine for
  editing, slower for heavy builds.

One workspace equals one sandbox. Never put two tenants in one sandbox.

### 4.4 Storage

- **Workspace files:** a persistent block volume per workspace (local NVMe plus replication or
  snapshots on bare metal; EBS or PD on a hyperscaler). Git is the durable source of truth;
  snapshots to S3-compatible object storage (S3, R2, B2, MinIO) protect uncommitted work.
- **User and platform data:** **PostgreSQL** for users, orgs, workspaces, the per-user `kv` that
  replaces the app SQLite `kv` table (`workspace/db.rs:19`), saved DB connection configs, audit
  log and billing. **Redis** (optional) for presence and gateway routing caches.
- **Secrets:** HashiCorp Vault or cloud KMS, behind the existing `SecretStore` trait
  (`database/secrets.rs:7-11`). Git credentials are short-lived tokens issued by a GitHub App and
  served by a credential helper inside the sandbox, never stored on the volume.

### 4.5 Auth

OIDC with GitHub and Google (GitHub is also the natural Git token source). Choose a self-hosted
library (for example `openidconnect` in Rust, or Auth.js) or a hosted service (Clerk, WorkOS,
Auth0) with free tiers that cover the early stages. Browser sessions use short-lived JWTs for the
gateway. Workspace sockets are authorised per workspace id, with an Origin check against
cross-site WebSocket hijacking.

### 4.6 Sync and collaboration

- **Settings sync:** the per-user `kv` table. No CRDT is needed (last write wins per key is fine).
- **Collaboration:** **Yjs**. `y-codemirror.next` on the client and a Yjs document per open file
  in the agent (Rust `yrs`, or a Node Hocuspocus side process). The agent's document is the single
  writer to disk and the single source for LSP `didChange`. Awareness carries cursors and
  presence. Plan explicitly for two edge cases: a file changes on disk from the terminal while
  being collaboratively edited, and an undo stack per user.

### 4.7 Orchestration and operations

- **Start small:** Nomad, or plain systemd with a tiny scheduler, on 1–3 dedicated hosts.
- **Grow:** Kubernetes (k3s or managed) with Kata or gVisor, Cluster Autoscaler, or a
  Firecracker fleet.
- **Gateway:** Envoy, Caddy or Traefik with wildcard TLS. Previews go on a **separate registrable
  domain** from the IDE so a user's dev server cannot read IDE cookies.
- **Observability:** Prometheus, Grafana and Loki (or a hosted equivalent). Track per-workspace
  CPU, RAM and disk, cold-start time and WebSocket RTT.
- **Images:** a base image with common toolchains, plus optional `devcontainer.json` support.
  Prebuilt images cut cold starts.

---

## 5. What changes in existing code, and the risk to current functionality

The user's rule is: protect existing functionality. These are the places where cloud work would
touch shipped behaviour, and how to keep the desktop app unchanged:

| Change | Existing behaviour at risk | Mitigation |
|---|---|---|
| Split `src-tauri` into `devlite-core` + desktop crate | Build and link of the desktop app | Pure move. The 2.1k lines of Rust tests and the e2e suite must stay green. No logic change. |
| `Transport` abstraction in `services/ipc.ts` and the three streaming services | Every backend call | `TauriTransport` is a byte-for-byte wrapper around today's `invoke`/`Channel`. Ship it alone first. |
| Event listening via the transport | `fs-changed`, `close-check`, `terminal-exit`, etc. (`useAppEvents.ts:55-78`) | Same: a desktop implementation that calls `getCurrentWebviewWindow().listen` exactly as now. |
| Project tabs in the browser | Chrome-like tabs (`commands/tabs.rs`, `stores/projectTabs.ts`) | Keep the desktop implementation. The web build uses its own switcher behind the transport capability. |
| Collaboration in the editor | Save, dirty state, conflict detection, LSP sync | The highest risk. Build it behind a flag, only in cloud mode, with the desktop save path untouched. |

Nothing in §5 needs to be done to evaluate this report. It lists what a go decision implies.

---

## 6. Effort and timeline (phases and modules)

Assumes engineers who know Rust, React and infrastructure. "Weeks" means elapsed time for the
given team.

| Phase | Scope (modules) | Team | Elapsed | Exit criteria |
|---|---|---|---|---|
| **0. Seams** | `devlite-core` crate split; `Transport` interface; web build target; CI for both | 1–2 eng | 2–3 wk | Desktop app unchanged (all tests and e2e green); frontend boots in a browser against a stub transport |
| **1. Remote mode (self-hosted, single user)** | `devlite-agent` (axum, WebSocket RPC, streams, events); token auth; resumable PTYs with scrollback; web replacements for the folder picker, file upload and `open_external`; per-user `kv`; Docker image | 2 eng | 6–8 wk | Full feature parity in a browser against an agent on a VM; reconnect does not lose terminals. **Also: the desktop app can connect to a remote agent.** |
| **2. Multi-tenant platform MVP** | Control plane (Postgres schema, OIDC login, workspace CRUD); orchestrator (Nomad or K8s with gVisor/Kata); gateway and wildcard TLS; persistent volumes, idle auto-stop, snapshots; GitHub App credentials; Vault secrets; SSRF and egress policy; port forwarding and preview URLs; quotas | 3–4 eng | 10–14 wk | Invite-only beta: sign in, create a workspace from a repo, code, run, preview, push |
| **3. Hardening and launch** | Security review and external pentest; abuse controls (mining detection, egress limits, no free compute); backups and restore drills; observability and alerting; billing (Stripe metering); status page; docs | 3–4 eng | 6–8 wk | Public beta with an SLO and an on-call rota |
| **4. Collaboration** | Yjs in the editor and agent, server-authoritative documents, LSP routing, presence, shared terminals, sharing permissions | 2–3 eng | 8–12 wk | Two users edit one file with live cursors; LSP stays consistent; no lost saves |
| **5. Scale-out** | Firecracker snapshot and resume, multi-region, prebuilt images, autoscaling, cost dashboards | 2–3 eng, ongoing | continuous | Cold start under 3 s p95, utilisation above 60% |

**Totals:**
- **Remote mode** (Phases 0–1): about **2–3 months**.
- **Usable hosted beta** (Phases 0–3): about **6–9 months**.
- **Collaborative, production-grade** (Phases 0–4): about **9–15 months**.

Team cost dominates infrastructure cost until roughly 1k users.

---

## 7. Operating costs per month

### 7.1 Assumptions (change these and the numbers move proportionally)

- Standard workspace: **2 vCPU / 4 GB RAM**, **10 GB** persistent disk. A TypeScript LSP fits.
  rust-analyzer and Java need an 8 GB tier.
- Each active user works **~130 hours a month** (6 h × 22 days). Workspaces **auto-stop after
  30 minutes idle**; without that, compute costs rise 3–5×.
- **Peak concurrency is 25–30% of users** (one time zone). Billable hours drive hyperscaler cost;
  peak concurrency drives bare-metal sizing.
- Bare metal: a 16-core, 128 GB, NVMe server at about **$130 a month** (Hetzner AX-class list
  price), packing **~24 workspaces** per host (RAM-bound, CPU overcommitted about 3:1).
- Hyperscaler: **about $0.10 an hour** for 2 vCPU / 8 GB on demand (AWS m7i.large-class; savings
  plans or spot cut 30–60%). Block storage about $0.08/GB-month. Egress about $0.09/GB.
- IDE traffic (RPC, terminal, LSP) is **~3–5 GB per user a month**. Package downloads are mostly
  free ingress.
- Excluded: salaries, which dominate early on, plus taxes and support tools.

### 7.2 Estimates

| Users | Peak concurrent | **Lean: rented bare metal** | **Hyperscaler: AWS/GCP on-demand** | Reference: GitHub Codespaces list price (2-core, $0.18/h + storage) |
|---|---|---|---|---|
| **10** | ~3–10 | **~$100–200**: 1 host (shared with the control plane), backups ~$10 | **~$250–350**: ~$130 compute, ~$8 disk, ~$100 for a small managed DB, load balancer and NAT | ~$240 |
| **100** | ~25–30 | **~$450–650**: 2 hosts (one spare), 1 TB storage and backups ~$80, control-plane VM ~$50, monitoring ~$50 | **~$1.6–2.0k**: ~$1.3k compute, ~$110 disk and snapshots, ~$45 egress, ~$200 managed DB and LB | ~$2.4k |
| **1,000** | ~250–300 | **~$2.5–3.5k**: ~12 hosts (~$1.6k), 10 TB storage and object backups ~$400, HA control plane ~$400, observability ~$300 | **~$12–16k**: ~$9–13k compute (with savings plans), ~$900 disk, ~$450 egress, ~$1k DB, LB and observability | ~$24k |
| **10,000** | ~2,500–3,000 | **~$18–25k**: ~120 hosts (~$15.6k), 100 TB storage and backups ~$3–4k, control plane and ops tooling ~$2–4k | **~$100–140k**: ~$90–120k compute, ~$8k disk, ~$5k egress, ~$5k DB and observability | ~$240k |

Reading the table:
- Per user, the lean model costs about **$2–20 a month** and AWS about **$10–35**. The fixed
  minimum dominates at 10 users, so per-user cost falls quickly with scale.
- **Bare metal is 3–6× cheaper** but needs your own storage replication, failover and capacity
  planning. Many teams start on bare metal for workspaces and keep the control plane on a managed
  database.
- **Staff is the real cost.** Budget 1 engineer on infrastructure and on-call from Stage B, 2–4 at
  10k users. That is $10–60k a month, which exceeds the lean server bill at every scale above.

---

## 8. Advantages, disadvantages, limitations

**Advantages**
- A clean seam already exists: one `invoke` call site, a typed contract, Tauri-free domain logic,
  and stream batching already tuned for transport cost.
- A low-overhead agent. The Rust process idles at **25–28 MB** (`docs/perf/phase-6.md`,
  `phase-7.md`, `phase-8.md`), so platform overhead per workspace is negligible. User processes
  (LSP, builds) dominate.
- Security habits transfer well: path guard, argv-only process spawning, no generic exec command,
  sanitised markdown (`docs/ARCHITECTURE.md` §7).
- Linux is already supported (resources `/proc`, Linux keyring features in `Cargo.toml`).
- The desktop and cloud builds can share about 90% of the code.

**Disadvantages and costs**
- Every non-editor action gains network latency: terminal echo, LSP completion, file open and
  Git.
- A cloud service means on-call, incident response, backups, abuse handling, compliance (GDPR,
  data residency) and billing: a different company profile from shipping a desktop app.
- Several desktop-native features need web redesigns (project tabs, dialogs, menu, shortcuts).

**Limitations**
- No extension ecosystem to carry over. Competing with VS Code extensions (Codespaces) is out of
  reach in the short term.
- The database tool and POSTMAN cannot reach a user's localhost or private network without a
  tunnel.
- Offline work is impossible in cloud mode. The desktop app remains the offline option.

---

## 9. Major challenges, security risks, performance limits

### 9.1 Security risks (most to least severe)

1. **Running untrusted code for many tenants.** This is the product's purpose (terminals, tasks).
   Requires microVM or gVisor isolation, per-workspace network namespaces, CPU, RAM, disk and PID
   limits, read-only base images, and no host mounts.
2. **SSRF via POSTMAN and the database tool.** `http_send` sends to any URL the user enters
   (`src-tauri/src/http/mod.rs:1-6,25-40`), and I found no private-range or metadata-IP filter.
   In the cloud this reaches `169.254.169.254` (cloud credentials) and internal services. The same
   applies to `db_connect`. Fix it at the **network layer** (egress policy that blocks metadata
   and internal CIDRs), not only in code.
3. **Abuse.** Crypto-mining, spam, phishing hosted on preview URLs, and DDoS launch pads. Every
   free-compute cloud IDE has had to handle these. Needs: no anonymous compute, CPU-pattern
   detection, egress rate limits, and reporting of abusive preview URLs.
4. **Account takeover means code and secrets takeover.** Enforce MFA via the identity provider,
   short-lived tokens, Git credentials scoped per repository, and an audit log.
5. **Web-origin XSS.** In Tauri, the CSP restricts `connect-src` to IPC (`src-tauri/tauri.conf.json`,
   `security.csp`). On the web, an XSS steals a session that controls a shell. Keep the strict CSP
   (`script-src 'self'`, no `unsafe-eval`), serve previews from a separate domain, use HttpOnly
   SameSite cookies, and check WebSocket Origin.
6. **Secrets at rest.** Database passwords move from the OS keychain to Vault or KMS via
   `SecretStore` (`database/secrets.rs:7-11`). Never write tokens to the workspace volume.
7. **Identity confusion.** Today, *who* is calling is the webview label (`state.rs:182-193`). The
   agent must bind each socket to an authenticated user and one workspace. Never trust a workspace
   id sent by the client.

### 9.2 Performance limits

| Area | Expectation |
|---|---|
| Typing, scrolling, highlighting | **Local.** CodeMirror runs in the browser; no change. |
| Terminal echo | One network round trip per keystroke: fine under ~60 ms, noticeable at 100–150 ms. Needs regions near users. |
| LSP completion and hover | Adds RTT on top of server time. Usually acceptable; client-side debounce already exists. |
| File open, save, explorer | One RTT each. Large files need streaming or compression. |
| Workspace cold start | Containers ~2–10 s; Firecracker snapshot restore ~1 s. A first `npm install` is unavoidable without prebuilds. |
| Big repositories | inotify watch limits per sandbox; the existing 50k-file test (`docs/perf/phase-2.md`) is a good baseline to repeat in a container. |
| Memory per workspace | The agent is tiny. LSP servers are not: tsserver often 0.5–1.5 GB, rust-analyzer 1–3 GB. This sets the plan sizes. |
| Browser constraints | Shortcuts such as **Cmd/Ctrl+W, Cmd+N and Ctrl+Tab** belong to the browser, but DevLite binds them (`src/app/App.tsx:92,94,110`). They need remapping in the web build, or an installed PWA, which gets more key control. |

### 9.3 Other challenges

- Keeping two builds (desktop and web) green in CI and keeping the command contract in sync
  (generate types from one source).
- Collaboration correctness (§2 Q5): concurrent disk writes, undo per user, LSP consistency.
- Data portability and deletion (GDPR), backups and restore drills, and incident communication.
- Competition: Codespaces, Gitpod/Ona, Replit and Coder are well funded. DevLite's credible angle
  is **lightweight, fast, self-hostable**, which favours Stages A and B over a public Replit clone.

---

## 10. Recommendation

1. **Do Phases 0–1 first: remote mode.** It is Medium difficulty and takes 2–3 months. It keeps
   the desktop app intact and creates real value on its own: a browser IDE on your own server,
   and the desktop app on a remote machine. It also proves the transport before any money goes
   into hosting.
2. **Treat the multi-tenant platform as a separate product decision.** Make it only after remote
   mode has users. Start on one or two bare-metal hosts with gVisor and idle auto-stop. Do not
   offer free compute.
3. **Do collaboration last**, behind a flag and only in cloud mode, because it is the one feature
   that changes the editor's save and LSP paths that work today.

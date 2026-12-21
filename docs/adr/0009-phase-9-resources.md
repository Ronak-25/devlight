# ADR 0009 — Phase 9: Resource manager and optimization pass

## What the Resources panel measures

- **Memory is the physical footprint** (`ri_phys_footprint`). Activity Monitor shows the same
  figure as "Memory", and `footprint(1)` reports it too. RSS is not used: it counts shared
  pages (the WebKit framework, system libraries) once per process, so totals would double-count.
- **CPU** is user + system time since the previous sample, divided by wall time. One full core
  is 100%. The first sample has nothing to compare with, so it shows "…" rather than a guess.
- **How it is read (macOS).**
  - `proc_listallpids` and `proc_pidinfo(PROC_PIDTBSDINFO)` give the process tree.
  - `proc_pid_rusage(RUSAGE_INFO_V2)` gives the footprint and CPU time. CPU time is in Mach
    time units, converted with `mach_timebase_info`.
  - No `ps` or `top` subprocesses, and no new crates (only `libc`, already a dependency).
- **The window's processes are attributed, not guessed.** WebKit's WebContent, GPU and
  Networking processes are started by launchd, so they are not our children.
  - `responsibility_get_pid_responsible_for_pid` returns the app that is responsible for a
    process, the same way Activity Monitor groups them. It is looked up with `dlsym`, because it
    is not in the public SDK headers.
  - If that symbol is missing, the panel says the window's memory is not included. It does not
    fall back to matching by name, which would count other apps' WebKit processes.
  - The ignored live test `tests/resources_live.rs` checks every figure against `footprint(1)`
    for a running DevLite. Result: within 0.5 MB per process (28.4 vs 28.0, 12.7 vs 13.0,
    44.5 vs 44.0, 6.7 vs 6.7 MB). It also showed all three WebKit processes attributed.
- **Other platforms (added in Phase 10, see ADR 0010):**
  - Linux reads `/proc`: parent and CPU ticks from `stat`, memory as PSS from `smaps_rollup`
    (shared pages split between the processes sharing them, so totals do not double-count;
    `RssAnon` from `status` if `smaps_rollup` is missing).
  - Windows uses a Toolhelp snapshot, `GetProcessTimes` and `K32GetProcessMemoryInfo`, declared
    by hand (still no new crate). Memory is the private working set, as in Task Manager. A parent
    link is dropped when the parent started after the child (Windows reuses pids).
  - WebKitGTK and WebView2 start their processes as DevLite's children, so on Linux and Windows
    the window's processes are attributed through DevLite's own process tree.
  - Only macOS has been run for real. Linux and Windows compile cleanly here (clippy, cross
    targets) and their parsing is unit-tested; they first run in CI (`.github/workflows/ci.yml`).

## How processes are grouped

`resources::build` is a pure function over a process table, unit-tested with synthetic tables.

| Entry | Processes | Idle when |
|---|---|---|
| DevLite | the app process (Rust core; in-process database drivers live here) | never |
| WebKit … / WebView2 | the window's processes: those DevLite is responsible for (macOS), or its WebKitGTK / WebView2 children (Linux, Windows) | never |
| Terminal *n* | the shell and its whole subtree | the shell has no foreground child |
| *server* (*folder*) | the language server and its subtree | no open documents |
| Database connection | none of its own (it lives in the app process) | — |
| Other child processes | children not claimed above (git, mongosh, task runs …) | never |

Every process is counted once. The total is the sum of the entries, and the unit test asserts it.

## Cost

- The panel is a lazy chunk (about 2.3 KB gzip). Nothing is measured while it is closed.
- While shown, it samples every 2 s.
  - No sample is taken while the window is hidden (`document.hidden`).
  - It re-samples at once when the window is shown again.
  - Only one sample runs at a time.
- A sample is one pass over the process list on a blocking thread. It took 3–5 ms in the
  release build.

## Stop actions

- Stopping goes through the actions the app already has, so each keeps its safeguards:
  - **Close terminal** asks first if a program is running.
  - **Stop language server** calls `lsp_stop`.
  - **Disconnect** cancels a running query, then closes the connection.
- **"Stop idle language servers"** and **"Close idle terminals"** act only on entries that the
  backend marked idle in the latest sample.
- There is no "kill process by pid" command. The frontend can only stop resources that DevLite
  itself owns, by their DevLite ids.

## Measurement hook (GUI workloads)

The GUI measurements deferred from Phases 2–8 need scripted input in the real window. They are
driven from inside the app, not by synthetic OS events:

- `measure.py workload <scenario>` writes a JSON spec and starts the release app with
  `DEVLITE_BENCH_WORKLOAD=<spec file>`. Without that variable nothing below happens.
- After first paint, `mark_ready` reads the spec, parses it with `serde_json` and passes the
  re-serialized value to `window.__devliteBench(...)`. Only a JSON value reaches the WebView,
  never script from the file.
- `main.tsx` defines `__devliteBench` as a lazy `import('./bench/workload')`. The workload is its
  own chunk (a few KB); normal use never loads it.
- The workload calls the same actions as the UI (`openFile`, `closeTab`, `newTerminal`,
  `showSourceControl`, `runQuery` …). It times with `performance.now()` up to the next painted
  frame, and logs JSON lines through `bench_log`. That command is refused unless the variable is
  set. `quit_app` ends the run.
- At each checkpoint the workload reads memory with the Resources panel's own reader and holds
  still, while `measure.py` samples the same processes from outside (`footprint`, `top`).
- Terminals do not inherit the variable.
- Typing is measured as dispatching the CodeMirror transaction that a key press produces. Key
  event handling and the OS input path are not included. See `docs/perf/phase-9.md` for what
  this does and does not cover.

# Phase 4 measurements — terminal, runtimes, run tasks

Machine: MacBook Air M1, macOS (Darwin 27). Release build. Method: [METHOD.md](METHOD.md).
Raw output: `raw/phase-4-*.json`.

## Results

| Metric | Phase 3 | Phase 4 |
|---|---|---|
| Startup to first paint, median (7 runs) | 478–488 ms | **483 ms** (first run after build: 1421 ms) |
| Idle, welcome screen, footprint (app + WebKit) | 85.6 MB | **84.5 MB** |
| Idle CPU | 0.0% | **0.0%** |
| App bundle | 7.97 MiB | **8.25 MiB** |
| Startup JS (index chunk), gzip | 220 KB | **222 KB** |
| xterm.js chunk (JS + CSS), gzip, loaded with the first terminal | — | **83.4 + 1.0 KB** |

Nothing from this phase runs at startup: no shell, no PATH query, no runtime detection.

## Runtime detection (this machine, `tests/runtimes_live.rs`, release build)

| Step | Time |
|---|---|
| Login-shell PATH query (`$SHELL -i -l -c`, once per app session) | 2640 ms |
| Detect 31 tools, cold (parallel `--version`, 3 s timeout each) | 902 ms |
| Detect 31 tools, cached by (path, mtime) in SQLite | 39 ms |

20 of 31 found. The PATH query time is mostly the user's interactive zsh startup files; it is
paid the first time the Runtimes tab opens (or a later phase needs the PATH), not at app start.

## No orphaned processes (exit criterion)

Verified with `ps` in `src-tauri/src/terminal/mod.rs` tests:

- closing a terminal ends its foreground job (`sleep 7302`), a background job (`sleep 7301 &`)
  and a `nohup … & disown`ed job (`sleep 7304`);
- dropping the manager (what happens on app quit via `RunEvent::Exit`, and on folder switch via
  `close_all`) ends background jobs in 3 terminals at once.

The full Rust suite passed 10 runs in a row. One earlier run of the close test failed once (before
diagnostic output was added) and has not reproduced since; if it recurs the test now prints the
surviving processes.

Not verified yet: the same check driven through the real window (clicking × on a tab, ⌘Q with
a running dev server). It goes through the same `close` / `close_all` code; scripted GUI checks
are planned for Phase 9.

## Benchmark-script fixes found this phase

- `measure.py idle` was stopping a WebKit helper instead of the app (a loop variable shadowed
  the app pid), leaving the app running after the measurement. The Phase 3 idle run left one
  instance running; it was stopped. Fixed, and `stop()` now escalates to SIGKILL and verifies.
  The Phase 3 idle numbers are unaffected (they are measured before the stop).

## Not measured yet

- Terminal throughput and memory with large output (e.g. `cat` of a 100 MB file), and typing
  latency. Output is coalesced into ≤ 32 KB / 8 ms IPC messages; the effect has not been measured.
- Memory per open terminal (xterm buffer with 5,000 lines of scrollback).

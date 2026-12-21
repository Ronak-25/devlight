# Performance measurement method

All numbers come from `scripts/bench/measure.py` on a release build (`npx tauri build --bundles app`).

## Metrics

| Metric | How |
|---|---|
| Startup (to first paint) | `measure.py startup --runs 5`. The frontend calls `mark_ready` after the second animation frame. Rust prints `DEVLITE_READY_MS` (time since `main()`), then exits because `DEVLITE_BENCH_EXIT=1`. Time spent in the dynamic loader before `main()` is **not** included. `launch_to_exit_ms` is the external wall clock, including shutdown. |
| Idle RAM | `measure.py idle --settle 60`. Reports **RSS** and **phys_footprint** (`footprint` tool, the same as Activity Monitor's "Memory") for the app process **plus** the WebKit processes it spawned. **Footprint is the headline number.** WebKit RSS under-counts compressed and shared memory. |
| Idle CPU | The second sample of `top -l 2 -s 30` (average over 30 s), summed across the same processes. |
| Disk | `du -sh` of the `.app` bundle. |

## Rules
- Same machine, same project, same files and the same workload for DevLite and VS Code.
- Close Safari and other WebKit-based apps during idle runs. WebKit processes are attributed by "appeared after launch".
- 5 runs for startup. Report the median and range. The first run after a build is usually a cold-cache outlier, so it is reported, not hidden.
- VS Code memory = the sum of all its processes (`measure.py vscode` while VS Code runs the same workload).
- True cold start (`sudo purge` before each run) is not used by default. If it is used, the report says so.

## Launching for measurements (changed in Phase 3)

`measure.py` launches the app through LaunchServices (`open -n -a …`) instead of exec'ing the
binary. Exec'd from a shell, the window can open behind the active app (for example a full-screen
window); WebKit then throttles the hidden page, `requestAnimationFrame` never fires and the ready
marker is never printed. The ready time is still measured inside the app from process start, so the
`open` overhead is not included. Runs where the window still opened in the background show up as
outliers (seconds instead of ~0.5 s) and are reported, not dropped.

## VS Code comparison (added in Phase 9)

- `measure.py vscode --launch FOLDER|none [--files …]` starts a **separate** VS Code with a
  throwaway profile, an empty extensions folder and quiet settings (no update checks,
  telemetry, welcome page or workspace-trust prompt). After `--settle` seconds it measures that
  instance's whole process tree: the main process and every helper. It then quits it.
  - Before Phase 9 this command read RSS as if it were the parent pid, so it never collected the
    process tree. It now uses `ps -o pid,ppid`.
- `measure.py vscode-startup [--launch FOLDER]` launches it N times with
  `--prof-append-timers`. VS Code then writes its own startup time (main process start →
  workbench started) and exits. The external time from launch until that line is written is
  reported too.
  - DevLite's figure is from Rust `main()` to first paint. The two are close in meaning, not
    identical: each excludes the time before its own entry point runs.

## GUI workloads (added in Phase 9)

- `make_phase9_fixtures.py` builds deterministic inputs.
- `measure.py workload <scenario>` runs one scripted workload inside the release app (see ADR
  0009, "Measurement hook").
- At every checkpoint the workload:
  1. waits 5 s;
  2. reads the Resources panel's figures (**inside**);
  3. holds still for 15 s while `measure.py` takes `footprint` and a 10 s `top` CPU sample
     (**outside**);
  4. reads the inside figures again.
- The outside figures are the headline numbers, as in every other phase.
- `run_phase9.sh` runs everything, 3 runs per workload.
- Typing latency is the time from dispatching the edit that one key press produces to the end
  of the next painted frame. It includes CodeMirror's update, the language's incremental parse,
  layout and paint. It excludes keyboard event delivery and the OS input path, so it measures
  the editor's share, not end-to-end keyboard latency.
- Each workload starts the app fresh with one folder open, so its numbers are not affected by
  the previous workload.

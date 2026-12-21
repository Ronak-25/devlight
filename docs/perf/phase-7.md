# Phase 7 measurements — Git

Machine: MacBook Air M1, macOS (Darwin 27). Release build. git 2.52.0 (Homebrew). Method:
[METHOD.md](METHOD.md). Raw output: `raw/phase-7-*.json`. Load average 3.5–4.5 during the runs.

## App

| Metric | Phase 6 | Phase 7 |
|---|---|---|
| Startup to first paint, median | 495 ms | **467 ms** (9 launches; two slow outliers, 1.4 s and 5.1 s, none timed out) |
| Idle, welcome screen, footprint (app + WebKit) | 85.3 / 85.6 MB | **89.7 / 88.6 / 88.6 MB** (three runs; a fourth run failed to capture the app and is discarded) |
| Idle with a 200-file repository open (status shown), footprint | — | **92.6 MB** |
| Idle CPU (welcome and repository open) | 0.0% | **0.0%** |
| App bundle | 9.40 MiB | **9.59 MiB** |
| Startup JS (index chunk), gzip | 225.4 KB | **227.0 KB** |
| Lazy chunks, gzip | — | Source Control 1.9 KB, branch picker 1.1 KB, diff view (incl. `@codemirror/merge`) 9.3 KB |

Per process, welcome screen:
- devlite: **28.0 MB** in all three runs, against 25.0 MB in Phase 6
- WebContent: 41–42 MB, same as Phase 6
- GPU: 13.0 MB, same as Phase 6
- Networking: 6.6 MB

The +3 MB in the app process is **not explained**. Phase 7 adds no Rust work or state at
startup: no git command runs until a folder is open. It was not investigated further. With
the repository open, the app process measured 29 MB and WebContent 44 MB.

## git status on a large repository (`tests/git_perf.rs`, release)

A generated repository with 50,000 committed files (500 folders × 100 files). The timings
include process spawn and parsing:

| Working tree | Entries | Median of 5 |
|---|---|---|
| Clean | 0 | **105 ms** |
| 1,000 modified + 1,000 untracked | 2,000 | **107 ms** |

Status runs only after the debounce, never on a timer, and at most one at a time.

## Correctness against the CLI (`src/git/tests.rs`, real repositories)

- **Status vs the CLI.** A repo holds every kind of change: modified, staged + modified,
  deleted (staged and unstaged), renamed, added, untracked in nested folders, non-ASCII
  names with spaces, and a merge conflict. Our parsed status is compared with
  `git status --porcelain=v1 -z -uall`, an independent format from the CLI; they are
  identical. The merge in progress is detected.
- **Sub-folder workspace.** Status is limited to the sub-folder.
- **Stage, unstage, commit.**
  - Works before and after the first commit, including deletions.
  - A file literally named `*.txt` is staged on its own.
  - A multi-line Unicode commit message matches `git log --format=%B`.
  - An empty message is refused.
- **Push, pull, fetch** against a local bare remote:
  - Publishing sets the upstream.
  - Ahead/behind counts are correct after another clone pushes.
  - A rejected push returns git's message.
- **Branches.**
  - The list matches `git branch`.
  - Create and switch work, and a remote branch checks out with tracking.
  - 7 invalid names are refused, among them `-f`, `--orphan=x` and `a..b`.
- **Diff contents.** HEAD↔index, index↔working tree, the rename source, untracked and binary
  files are each returned correctly.
- **Hanging hook.** A timeout kills git and the hook's child processes.
- **Watcher.** `git add` from the CLI fires `git-changed`, and `.git` paths never reach the
  explorer.

## Not measured

- Status on a real large repository (e.g. a monorepo with many ignored build folders).
- Diff view rendering time for large files (up to the 5 MB limit).
- Memory with Source Control open on thousands of changes.
- The UI in the running app (clicking through Source Control). The backend is tested against
  real repositories and the frontend logic with a mocked backend.

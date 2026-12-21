# ADR 0004 — Phase 4: terminal, runtimes, run tasks

## Terminal

- `portable-pty` spawns `$SHELL -l` in a new PTY session (cwd = workspace root). The WebView
  cannot choose the program or its arguments: `terminal_create` accepts only a folder inside the
  workspace and a size. Keystrokes are forwarded with `terminal_write` (that is what a terminal is).
- Output: a reader thread and a sender thread per session. The sender forwards a lone chunk at
  once (typing echo has no added delay) and coalesces bursts up to 8 ms / 32 KB into one raw
  `Channel` message (an `ArrayBuffer`, no JSON).
- **Closing** signals the foreground process group, then every process whose session id is the
  shell's (found with `ps` + `getsid`): SIGHUP + SIGCONT, 800 ms grace, then SIGKILL; the shell
  is reaped. Relying on the shell to forward SIGHUP was not enough: background jobs survived in
  testing. Consequence: `nohup`/`disown`ed jobs are also stopped. Only a program that called
  `setsid` itself survives (intentional detachment). Terminals are closed when the folder closes
  or changes, and on app exit (`RunEvent::Exit`).
- Closing a terminal, the window, the folder, or quitting asks first when a program other than the
  shell is in the foreground (`tcgetpgrp` ≠ shell pid).
- Frontend: xterm.js + fit addon, lazy-loaded with the first terminal (separate chunk). DOM
  renderer (no WebGL), scrollback 5,000 lines, no cursor blink (it repaints while idle). xterm
  instances live outside React so hidden tabs keep their screen.
- Limit: 16 terminals.

## Login-shell PATH

Queried once per app session, lazily, with `$SHELL -i -l -c` (new session, 5 s timeout, markers
around the value so rc-file output is ignored). Only `PATH` is read. Fallback on failure: the app
PATH plus Homebrew/system directories, flagged in the Runtimes tab.

## Runtimes

31 tools, detected only when the Runtimes tab opens. `--version` (or the tool's equivalent) runs
in parallel with a 3 s timeout and `PATH` = login PATH. Results cached in SQLite by (binary path,
mtime). macOS `/usr/bin` placeholders (Command Line Tools, Java) are checked with
`xcode-select -p` / `/usr/libexec/java_home` first instead of being run, because running them opens
an install dialog.

## Run tasks

- Sources: `package.json` scripts (npm/pnpm/yarn/bun chosen by lock file), Cargo, Go modules,
  Makefile, the active file (Python, Node .js, Go, Java single-file, C/C++ compile-and-run, PHP,
  Ruby, shell, PowerShell) and `.devlite/tasks.json`.
- The WebView sends a task **id**; Rust re-detects the tasks from disk and builds the command line,
  quoting file paths for POSIX shells. The command is typed into a new terminal after the shell's
  prompt appears, so it is visible exactly as it runs. Nothing runs on open, save or startup.
- `.devlite/tasks.json` may come with a cloned repository, so every command is shown in full
  before the user clicks Run, and commands with line breaks or control characters are refused.
- Quoting targets POSIX shells (zsh, bash). Users of fish or PowerShell as login shell may need
  user tasks for paths with quotes.
- `.ts` files have no "run file" task (no runner is reliably installed); use a package.json script.

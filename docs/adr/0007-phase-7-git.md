# ADR 0007 — Phase 7: Git

## Git CLI, not libgit2

As planned in ARCHITECTURE §2, DevLite runs the user's `git`, found on the login-shell PATH.
Their config, hooks, credential helpers, SSH agent and `.gitattributes` behave exactly as on the
command line, and no extra binary is added. The app grew 9.40 → 9.59 MiB, all of it DevLite code.

## Running git (`src-tauri/src/git/mod.rs`)

- **Arguments.** argv only, no shell. Every call starts with `--literal-pathspecs`, so a file
  named `*.txt` or `:(glob)x` is just a file name, and `-c core.quotepath=false`.
- **Environment.**
  - `GIT_TERMINAL_PROMPT=0`, `SSH_ASKPASS_REQUIRE=never` and `GCM_INTERACTIVE=never`, so git
    never waits for input.
  - `GIT_DIR` and `GIT_WORK_TREE` are removed.
  - stdin is closed, or carries the commit message for `commit --file=-`.
- **Timeouts.** 30 s for status, 60 s for local commands, 180 s for commit/push/pull/fetch
  (hooks, network). Each git runs in its own process group. On timeout the whole group is
  killed; this is tested with a hanging pre-commit hook that starts a background child.
- **Credentials.** When push or pull needs credentials, the error says to run the command once
  in the terminal. DevLite never asks for or handles passwords (ARCHITECTURE §7).
- **Status.** Read-only `git --no-optional-locks status --porcelain=v2 -z --branch
  --untracked-files=all`, limited to the workspace when it is a sub-folder of the repository.
  It is capped at 10,000 entries. A merge, rebase, cherry-pick or revert in progress is
  detected from `.git`.

## Inputs from the WebView

- **Paths** are repository-relative, as status reported them. Rust accepts only plain relative
  components (no `..`, no absolute paths, no NUL), and the result must lie inside the
  workspace. This is lexical because deleted files no longer exist.
- **Branch names** must pass `git check-ref-format --branch`. A leading `-` or a control
  character is refused, so a name can never become an option. Remote branches are passed as
  `refs/remotes/<name>`.
- **Commit messages** go through stdin with `--cleanup=strip`. An empty message is refused.

## Operations

| UI | git |
|---|---|
| Stage | `add -A -- <paths>` (includes deletions) |
| Unstage | `restore --staged -- <paths>`, or `rm --cached -r -q` before the first commit; a rename also passes its old path |
| Commit / Amend | `commit --file=- --cleanup=strip [--amend]`; hooks run |
| Push | `push`, or `push --set-upstream <origin or the only remote> <branch>` when there is no upstream |
| Pull / Fetch | `pull` (your pull.rebase / ff settings apply) / `fetch --prune` |
| Switch branch | `switch <name>`; for a remote branch, `switch --track refs/remotes/<remote>/<name>` |
| New branch | `switch -c <name>` |
| Diff | `cat-file -s`, then `cat-file blob` for `HEAD:<path>`, `:0:<path>` (index) or `:2:<path>` (ours, for conflicts); the working tree is read from disk. Over 5 MB or binary (a NUL in the first 8 KB, or not UTF-8): no diff shown. |

## Refresh without polling

- **`.git` changes.** The watcher already covers the workspace. Changes to `.git/HEAD`,
  `index`, `refs/**`, `packed-refs`, `*_HEAD` and the rebase folders emit `git-changed`;
  lock files and objects are ignored. `.git` paths still never reach the explorer.
- **Debouncing.** The frontend debounces refreshes by 300 ms and coalesces overlapping ones:
  at most one runs, followed by one more.
- **Working-tree changes** refresh status only while Source Control is visible. Otherwise they
  mark it stale, and it refreshes when the view opens. `git-changed` always refreshes, which
  keeps the branch in the status bar current.
- **Limitation.** When the workspace is a sub-folder of the repository, `.git` is outside the
  watch. Commits made outside DevLite then show up after the next working-tree change or when
  Source Control opens.

## Frontend

- **Chunks.** `gitStore` and `gitActions` are small and eager (status bar). Source Control
  (1.9 KB gzip), the branch picker (1.1 KB) and the diff view with `@codemirror/merge`
  (9.3 KB) are lazy chunks.
- **Diff view.** Read-only `MergeView` over the editor area, so open editors stay mounted. It
  uses the editor theme, and the grammar loads lazily through a compartment. Unchanged regions
  collapse, and Esc closes it.

## Not in this phase

Discard changes, stash, merge/rebase/conflict tools, per-hunk staging, blame, editor gutter
change markers, explorer decorations, a commit history view, and multiple repositories in one
workspace.

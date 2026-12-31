# Using DevLite

Details for daily use. For a first look, see the [README](../README.md). Every shortcut is in the app: **Settings → Keyboard Shortcuts**.

- [Language servers](#language-servers)
- [Terminal suggestions](#terminal-suggestions)
- [Git](#git)
- [Databases](#databases)
- [Markdown](#markdown)
- [Tools](#tools)
- [Opening from Finder and the terminal](#opening-from-finder-and-the-terminal)
- [Your own shortcuts](#your-own-shortcuts)
- [Run tasks](#run-tasks)
- [Project tabs that sleep](#project-tabs-that-sleep)
- [Updates](#updates)

## Language servers

DevLite does not bundle language servers; it uses the ones on your login-shell `PATH`. A server starts when you open the first file of its language (never at launch) and stops 5 minutes after the last such file closes. If a server is missing, the status bar shows its name struck through, and the editor keeps syntax highlighting only.

| Language | Server | Install (example) |
|---|---|---|
| JavaScript / TypeScript | `typescript-language-server` | `npm i -g typescript typescript-language-server` |
| Python | `pyright-langserver` | `npm i -g pyright` |
| Go | `gopls` | `go install golang.org/x/tools/gopls@latest` |
| Rust | `rust-analyzer` | `rustup component add rust-analyzer` |
| Java | `jdtls` (needs Java 21+) | `brew install jdtls` |
| C / C++ | `clangd` | Xcode Command Line Tools |

Others are configured too (HTML/CSS/JSON, YAML, Bash, Markdown, PHP, Ruby, C#, TOML, Dockerfile, XML, SQL, Vue, Svelte, GraphQL); see `src-tauri/src/lsp/registry.rs`.

Override or add servers in `~/Library/Application Support/com.devlite.editor/language_servers.json` (edited by you only; the app never writes it):

```json
{
  "pyright": { "idleShutdownSecs": 60 },
  "jdtls": { "args": ["--java-executable", "/opt/homebrew/opt/openjdk/bin/java", "-data", "${dataDir}"] },
  "gopls": { "enabled": false },
  "zls": { "command": "zls", "languages": ["zig"], "rootMarkers": ["build.zig"] }
}
```

Fields: `command`, `args`, `languages`, `rootMarkers`, `initializationOptions`, `idleShutdownSecs` (0 = stop as soon as the last file closes), `enabled`.

**Problems panel** (bottom panel): language-server diagnostics, plus **ESLint: File**, **ESLint: Project** and **tsc --noEmit** buttons. These run the project's own `node_modules/.bin` tools (nearest package up to the workspace root) only when clicked. Note that ESLint loads the project's config file, which is JavaScript. Nothing runs on save or on a timer.

## Terminal suggestions

While you type a command, DevLite shows how it may go on: from the commands you used before, the scripts of the open project, and a list of common ones. `→` takes the grey text. `↓` goes into the list, `Enter` takes the chosen line, `Esc` closes the list. Otherwise `Enter` and `Tab` go to your shell as always.

It works in zsh, the shell a Mac starts with. Your own zsh settings load as before and no file of yours is changed. Your history is read on your Mac and is not sent anywhere; lines that look like they hold a password or token are left out. Turn it off in Settings → Terminal → Suggest commands.

## Git

DevLite runs your own `git` (found on the login-shell `PATH`), so your config, hooks, credential helpers and SSH agent apply. Status refreshes after git operations, when `.git/HEAD`, the index or refs change, and when files change while Source Control is visible (debounced 300 ms); nothing polls.

- Git never waits for input inside DevLite (`GIT_TERMINAL_PROMPT=0`). If push or pull needs a password, passphrase or host-key confirmation, DevLite says so; run the command once in the terminal (or set up a credential helper / SSH agent).
- Commit hooks run, as with the CLI. Every git command has a timeout (3 minutes for commit/push/pull) and is stopped together with its child processes.

### GitHub accounts

For a work and a personal account on one Mac: **Source Control → GitHub account** (or **Git: GitHub Accounts** in the command palette) chooses the account for the repository shown. It says which of your accounts may push there, and the status bar shows the one chosen.

- The accounts are those signed in with GitHub's own tool, `gh`. **Add Account…** opens a terminal with the sign-in. DevLite never keeps a token: Git asks `gh` each time.
- The choice is kept in the repository's own `.git/config`, so pushes from any terminal use it too. A `git@github.com:` address then goes over HTTPS, because with SSH the key decides the account. An SSH address with a name of your own (`git@work:…`) is left as it is.
- **Commits here are by** sets the name and email of commits in this repository. GitHub shows a commit under the account that has the email.
- **Not set** takes the choice away again.

### Who changed what, and when

- The line the cursor is on shows its author. Click it for what that commit changed in the file; right-click for the commit in the graph, on GitHub, or its ID.
- **Show Authors of Lines** (right-click a file's tab) puts the author and age beside every line; a brighter edge is a newer change.
- **File History** lists every commit that changed the file.
- The **Git Graph** searches all branches by message, author or commit ID. **Changes** beside a file shows what the commit did to it.
- **Git: Open Line on GitHub** opens the line the cursor is on.

## Databases

Open **Database** in the bottom panel and add a connection with **+**. Nothing connects until you press Test, Connect or Run.

| Type | How | Notes |
|---|---|---|
| PostgreSQL | native driver (tokio-postgres) | TLS off / if available / required (certificate verified) |
| MySQL / MariaDB | native driver (mysql_async) | TLS off / required. `sha256_password` accounts are not supported |
| SQLite | the bundled SQLite | Opens existing files only: one you choose in the file dialog, or one inside the open folder |
| MongoDB | your `mongosh` | Scripts run as in mongosh; the last value is shown (cursors are read up to the row limit) |

- **Passwords** are stored in the macOS Keychain (Windows Credential Manager / Secret Service on other systems), one entry per connection under `com.devlite.editor`. They are never written to DevLite's database or logs and never sent back to the UI. MongoDB gets its connection string through mongosh's environment, not its command line.
- **Results**: every statement of a script gives a result (rows, or the affected-row count). At most the chosen row limit (100–10,000) is kept per result; the rest is counted. Cells are cut at 10,000 characters, and one run keeps at most 64 MB.
- **Stopping**: Cancel asks the server to stop the query (PostgreSQL cancel request, MySQL `KILL QUERY`, SQLite interrupt, mongosh is killed). Queries stop after 5 minutes. A connection that does not stop is closed.
- **Read-only** connections make the server refuse writes (PostgreSQL `default_transaction_read_only`, MySQL `SET SESSION TRANSACTION READ ONLY`, SQLite read-only open). Not available for MongoDB.
- One query runs at a time per connection. Connections close on Disconnect, when the connection is edited or deleted, and when DevLite quits.
- **Tables** of the connection are listed beside it. A click shows the first 100 rows, the arrow the columns. The list is read again after a query that creates, changes or drops a table.
- **History** has the last 100 queries you ran, on this Mac only. Statements that look like they hold a password, and very long ones, are not kept.
- **Save as CSV** writes the rows you see, ready for Excel, Numbers or Google Sheets. If the row limit cut them, DevLite says so.
- Not there yet: editing rows in the grid, SSH tunnels, client certificates.

## Markdown

- **Paste a picture** (a screenshot, say) into the source: it is saved in `images/` beside the file, and the link is put in for you.
- **Pictures from the web** are not loaded by themselves, so no site learns that you read a file. **Load images** above the page loads them for that file.
- **Export as PDF** is the page button above the preview, and in the command palette. It has light colours, your diagrams and what you have not saved yet. (On a Mac.)

## Tools

**Tools** in the bottom panel has small helpers. Nothing you type there leaves your Mac.

- **Busy ports**: what listens on each port, from which folder, with **Stop**. Programs of the system and of other users cannot be stopped here. **Share** lets others open one: **On This Network** gives an address for phones and colleagues on the same network, and **Public Link…** one for anyone, through Cloudflare's free `cloudflared` (DevLite offers to install it). Sharing ends with **End**, or when you quit DevLite. Some development servers accept only `localhost` until you allow other hosts in their settings. Port 5000 or 7000 is often the Mac's AirPlay Receiver, which you turn off in System Settings.
- **.env files**: the `.env` files of a folder side by side: which names are set, empty or missing. Values are never shown. **Add missing** puts the names in without values and leaves saving to you.
- **JWT, Base64, URL, Time, JSON, UUID**: read, convert and make everyday values. JSON keeps long numbers exactly as they are. The signature of a JWT is not checked.

## Opening from Finder and the terminal

Right-click a file or folder in Finder and choose **Open With → DevLite**. To have a double-click on every `.md` file do it, choose **Get Info → Open with → DevLite → Change All**. A file opens in the project it belongs to.

For the terminal, run **Terminal: Install the “devlite” Command** from the command palette (⇧⌘P) once. Then `devlite .` opens the folder you are in, and `devlite notes.md` a file.

## Your own shortcuts

In **Settings → Keyboard Shortcuts**, click a key and press the new one. DevLite says when it is taken. **Reset** brings the usual one back. The shortcuts of the Mac menu (⌘O, ⇧⌘N, ⌘,) and of the text editor itself cannot be changed. Tips on buttons still show the usual keys.

## Run tasks

Put your own tasks in `.devlite/tasks.json` in the project folder:

```json
{ "tasks": [{ "label": "Lint", "command": "npx eslint ." }] }
```

Tasks appear in the bottom panel's **Tasks** tab with their full command line. A task runs only when you click **Run**: it opens a new terminal in the workspace folder and types the command there. Commands containing line breaks or control characters are refused.

## Project tabs that sleep

A project tab left in the background for 5 minutes goes to sleep: its page closes and gives its memory back. A click opens it again with its files, cursors, scroll positions and panels (undo history is not kept). Tabs with unsaved files, terminals, a commit message, a search, a database or an API response stay loaded. `DEVLITE_TAB_SLEEP_SECS` changes the wait (0 turns it off).

## Updates

Versions 0.1.0 and 0.2.0 cannot update themselves: download the newest one once, and choose **Replace** when the Finder asks.

DevLite asks GitHub for the newest release when it starts and when you come back to it (at most every 6 hours). A newer version opens a card once, with **Update Now** and **What’s New**, and shows as **Update to x.y.z** in the status bar until it is installed.

**Update Now** downloads the release from GitHub, checks that it is the published file, and gets it ready while you go on working. **Restart to Update** asks about unsaved files, then opens the new version. If anything goes wrong, the version you have stays. DevLite opened from the disk image or your downloads offers to move to Applications, and its updates go there. Only when you may not change the Applications folder is the button **Download** instead: get the `.dmg` in your browser, quit DevLite, open the file and drag DevLite to Applications.

 Turn the check off in Settings → Updates; **Check for Updates** in the command palette (⌘⇧P) always works.

# ADR 0008 — Phase 8: Database tools

## Drivers (as planned in ARCHITECTURE §13)

| Database | How | Why |
|---|---|---|
| PostgreSQL | `tokio-postgres` + `postgres-native-tls` | Async, small; the simple-query protocol runs multi-statement scripts and returns values in the server's text form, as psql prints them. |
| MySQL / MariaDB | `mysql_async` (default features off: `minimal` + `native-tls-tls`) | Async; the text protocol returns values as the mysql client prints them. Native TLS reuses the system TLS stack (Security.framework) instead of adding rustls + aws-lc. |
| SQLite | `rusqlite`, already in the app | No new code size. `Batch` runs each statement of a script. |
| MongoDB | the user's `mongosh` | The `mongodb` crate is large. mongosh gives users the shell they know. |

- **Feature flag.** Everything sits behind the Cargo feature `db`, which is on by default.
  Commands are registered through a macro, so a build without it has no database commands.
  - Release binary without `db`: 9.06 MiB. With it: 10.53 MiB.
  - App bundle: 9.59 MiB in Phase 7, 10.59 MiB now.
- **Keyring.** Version 3 with only each platform's native store: Keychain on macOS, Credential
  Manager on Windows, Secret Service on Linux. Version 4 bundles every store backend by
  default.

## Connections and secrets

- **Storage.** Saved connections live in the app SQLite (migration 3, `db_connections`) as JSON
  without the password. Passwords go to the OS keychain: service `com.devlite.editor`, account
  `db-connection-<id>`. Keychain calls run on blocking threads, since an OS prompt can block.
- **Never exposed.** The password is never returned to the WebView, never logged, and never
  part of an error message. The config stores `hasPassword`, so listing connections never
  reads the keychain (and never triggers keychain prompts).
- **Validation.** Configs are checked in Rust before every save, test and connect:
  - Hosts may contain only name or address characters (no `@ / ? #`), so a MongoDB URI cannot
    be bent.
  - No control characters anywhere.
  - MongoDB options must be `key=value&…`.
  - TLS modes must suit the kind (MySQL has no "prefer").
- **SQLite files.** A file is opened only if:
  - the user picked it in the native dialog (a picker driven from Rust, like the workspace
    folder picker),
  - it is inside the open workspace, or
  - it is the file an existing saved connection already uses.

  Paths are canonicalised first, so `..` does not help. Files are never created
  (`SQLITE_OPEN_READ_WRITE` without `CREATE`), and a file that is not a database fails at
  connect time.
- **mongosh.** It gets the connection string in the `DEVLITE_MONGO_URI` environment variable,
  not argv: `ps` shows other users' command lines. Its environment is otherwise cleared to
  `PATH`, `HOME`, `TMPDIR`, `LANG` and `USER`. It runs in its own process group, which is
  killed on cancel or timeout.
- **No unprompted network.** Nothing connects at startup. Connections open only on Test,
  Connect or Run, and close on Disconnect, edit, delete or app exit.

## Running queries

- **One at a time.** One query per connection: a second run is refused while one is in
  progress.
- **Results.** Each statement produces a result: rows, or an affected-row count.
  - A failing statement stops the script. Earlier results are kept and the server's error
    is shown: PostgreSQL with DETAIL / HINT / POSITION, MySQL as `ERROR code (state): message`.
  - mysql_async reports an error in a later statement only on one more read after the last
    result, so the runner does that read.
- **Limits** (`Collector`). Rows past the limit are counted but not kept.

  | Limit | Value |
  |---|---|
  | Rows kept per result | 100–10,000 (default 1,000) |
  | Characters per cell | 10,000 |
  | Total bytes per run | 64 MB |
  | Results per run | 50 |
  | Script size | 4 MB |

- **Cancel and time limit.**
  - The default time limit is 5 minutes.
  - Cancel per driver:
    - PostgreSQL: cancel request.
    - MySQL: `KILL QUERY` from a second connection.
    - SQLite: `sqlite3_interrupt`.
    - mongosh: process group killed.
  - The query gets 5 seconds to stop; if it doesn't, the connection is closed and the UI is told
    (`disconnected`).
- **Read-only option.**
  - PostgreSQL: `-c default_transaction_read_only=on`.
  - MySQL: `SET SESSION TRANSACTION READ ONLY`.
  - SQLite: read-only open.
  - Not offered for MongoDB.

### MongoDB output

`mongosh --json=relaxed` prints the last value as Extended JSON, but it cannot serialise a
cursor: `db.c.find()` fails with "circular structure".

- **Wrapping the last statement.** The script's last top-level statement is wrapped in
  `__devliteResult(…)`, a function in the prelude that reads a cursor up to the row limit plus
  one (to know whether more exist).
  - Finding that statement uses a small tokenizer (`statement_starts`). It skips strings,
    template literals, comments and regex literals, and follows JavaScript's line
    continuation rules closely enough for shell scripts.
  - Declarations, loops and blocks are left unwrapped, and their output is whatever mongosh
    prints.
- **Why a plain function.** It is not `async`, because `--eval` does not allow top-level
  `await`; mongosh's async rewriter awaits the shell calls inside it.
- **Display.** Arrays of documents become a table with columns in first-seen key order
  (`serde_json` `preserve_order`). Other values are shown as text.

## Frontend

- **Database panel.** A bottom-panel view and a lazy chunk (DatabaseView 4.7 KB gzip, actions
  2.7 KB). It reuses the SQL / JavaScript grammars that are already lazy.
- **Result grid.** Windowed: only visible rows exist in the DOM. Column widths come from the
  first 200 rows. Arrow keys move the selection, ⌘C / double-click copies a cell, and the whole
  result copies as TSV.
- **Running from the editor.** ⌘⇧Enter runs the editor selection, or the whole file, on the
  active connection. The file type must match: SQL files for SQL databases, `.mongodb` / `.js`
  for MongoDB.

## Not in this phase

- **Browsing and editing:** schema browser and autocomplete from the schema, editing rows,
  export to files, and query history.
- **Connecting:** SSH tunnels, client certificates, and custom CA files.
- **Drivers:** MySQL `sha256_password` accounts (mysql_async does not support them; an unknown
  user also triggers this message).

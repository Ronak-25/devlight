# Phase 8 measurements — Database tools

Machine: MacBook Air M1, macOS (Darwin 27). Release build with the default `db` feature.
Method: [METHOD.md](METHOD.md). Raw output: `raw/phase-8-*.json`.

Docker Desktop and the three test containers were running during the measurements.
- The first startup run happened at load average 12–21, with one timeout. It is replaced by a
  second run at load 3–8, which is the one reported.
- The idle runs happened at load 3–9.

## App

| Metric | Phase 7 | Phase 8 |
|---|---|---|
| Startup to first paint, median | 467 ms | **488 ms** (9 launches; first two slow, 2.6 s and 1.7 s; none timed out) |
| Idle, welcome screen, footprint (app + WebKit) | 88.6–89.7 MB | **87.5 / 85.5 / 86.5 MB** (three runs) |
| Idle CPU | 0.0% | **0.0 / 0.0 / 0.8%** |
| App bundle | 9.59 MiB | **10.59 MiB** |
| Release binary | — | **10.53 MiB** with `db`, **9.06 MiB** with `--no-default-features` |
| Startup JS (index chunk), gzip | 227.0 KB | **227.5 KB** |
| Lazy chunks, gzip | — | Database panel 4.7 KB, database actions 2.7 KB |

Per process, welcome screen (Phase 7 in parentheses):
- devlite: **25–26 MB** (28 MB)
- WebContent: 42 MB (41–42 MB)
- GPU: 12–13 MB (13 MB)
- Networking: 6.5 MB (6.6 MB)

The Phase 7 increase in the app process (25 → 28 MB) did not reproduce here. Its cause is
still not known.

**Nothing runs at startup.** The database module adds no work: no connection, keychain read
or mongosh lookup happens until the Database panel opens (which lists connections and looks
for mongosh) or the user presses Test, Connect or Run. The 0.8% CPU sample is from a run under
load with no database activity; it was not investigated.

## Correctness against real servers (`tests/db_live.rs`, Docker)

Each database ran in a throwaway container: postgres:16-alpine, mysql:8.4 and mongo:8. All
three tests pass. The test password contains `@ : / space ü` to exercise encoding.

### PostgreSQL 16

- **Matches psql.** A table with int, text (Unicode, quotes), numeric, boolean, timestamptz,
  jsonb, bytea, int[] and float8 (0.1, 1e300, NaN) and NULLs gives cells **identical to
  `psql -A -t`** (same query, NULL marker, UTC).
- **Errors.**
  - A wrong password gives "password authentication failed".
  - TLS Required against a server without TLS fails.
  - A duplicate key shows `ERROR: … DETAIL: Key (id)=(1) already exists.`, and the first
    statement's result is kept.
  - An unknown column shows `POSITION: 8`.
- **Row limit.** `generate_series(1, 200000)`: 1,000 rows kept, 200,000 counted.
- **Stopping.**
  - Cancel stops `pg_sleep(30)` in under 5 s, and the connection stays usable.
  - A 1 s time limit stops it with "Stopped after 1 s".
  - A second query while one runs is refused.
- **Read-only.** A read-only connection refuses `DELETE` ("read-only transaction").

### MySQL 8.4

- **Matches the mysql client.** int, text, decimal, boolean, datetime(3), json, date, time
  (−838:59:59) and double give cells **identical to the `mysql -N -B --raw`** client in the
  container. varbinary is shown as `0x00FF`.
- **Errors.**
  - A wrong password gives `ERROR 1045 … Access denied for user 'devlite'`.
  - An unknown user gives an "Access denied" message instead of the driver's
    sha256_password error.
  - A duplicate entry shows `ERROR 1062 (23000)`, and earlier results are kept.
- **Row limit.** 50,000 rows: 1,000 kept, 50,000 counted. Affected-row counts are reported for
  each statement of DROP / CREATE / INSERT.
- **Stopping.** Cancel (`KILL QUERY`) stops `SLEEP(30)` in under 5 s, and the connection
  stays usable.
- **Read-only.** A read-only connection refuses `DELETE`.

### MongoDB 8 via mongosh 2.5.10

- **Results.**
  - drop + insertMany + `find().sort()` gives a table with columns in document key order.
    Nested values are shown as JSON, dates as `{"$date": …}`, and missing fields as NULL.
  - A cursor stops at the row limit and marks "more".
  - An aggregate result and `countDocuments()` (a scalar) are shown correctly.
- **Errors.** A wrong user gives "Authentication failed". A bad operator shows the server's
  message (`MongoServerError: unknown top level operator: $bogus …`).
- **Password stays hidden.** While a script runs, no mongosh process line in `ps -axww`
  contains the password or the URI. (mongosh also replaces its process title.)
- **Cancel.** It kills mongosh in under 3 s, and no mongosh process remains.

### SQLite (unit tests, real files)

- **Results.**
  - Multi-statement scripts work. Values: 1.0 is shown as `1.0`, blobs as `x'00FF'`, NULL
    as NULL.
  - Affected rows come from `total_changes`, so DDL reports 0.
- **Stopping.**
  - A recursive CTE that never ends is interrupted by a 0.5 s time limit and by Cancel. The
    connection stays usable.
- **Read-only and file rules.**
  - A read-only file refuses `DELETE`.
  - Files are never created, and a non-database file is rejected.
  - A file outside the workspace is refused unless it was picked in the dialog or already
    saved, also when reached through `..`.

### Keychain

A real round trip (set, read, overwrite, delete, delete again) under the service
`com.devlite.editor.test` passes. Afterwards, `security find-generic-password` finds no
entry left.

## Not measured

- Memory with large results in the grid (e.g. 10,000 rows × 50 columns), and memory with
  open connections.
- The Database panel in the running app. The frontend logic is tested with a mocked backend,
  and the backend against real servers.
- TLS with a server that has TLS enabled. Only the failing case against a server without TLS
  was tested.
- MySQL 5.7 / MariaDB, PostgreSQL versions other than 16, and MongoDB Atlas (`mongodb+srv`
  is not supported).

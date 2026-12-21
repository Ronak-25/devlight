//! Live database tests against throwaway Docker containers (ignored by default).
//!
//! docker run -d --rm --name devlite-test-pg -p 127.0.0.1:55432:5432 -e POSTGRES_USER=devlite \
//!   -e 'POSTGRES_PASSWORD=p@ss:w/rd ü' -e POSTGRES_DB=devlite_test postgres:16-alpine
//! docker run -d --rm --name devlite-test-mysql -p 127.0.0.1:53306:3306 -e MYSQL_ROOT_PASSWORD=root-p@ss \
//!   -e MYSQL_DATABASE=devlite_test -e MYSQL_USER=devlite -e 'MYSQL_PASSWORD=p@ss:w/rd ü' mysql:8.4
//! docker run -d --rm --name devlite-test-mongo -p 127.0.0.1:57017:27017 -e MONGO_INITDB_ROOT_USERNAME=devlite \
//!   -e 'MONGO_INITDB_ROOT_PASSWORD=p@ss:w/rd ü' mongo:8
//! cargo test --test db_live -- --ignored --test-threads=1
#![cfg(feature = "db")]
use std::process::Command;
use std::time::{Duration, Instant};

use devlite_lib::database::{ConnectionConfig, DbKind, DbManager, Limits, QueryOutput, TlsMode};

const PASSWORD: &str = "p@ss:w/rd ü";

fn config(kind: DbKind, port: u16) -> ConnectionConfig {
    ConnectionConfig {
        name: "live".into(),
        kind,
        host: "127.0.0.1".into(),
        port: Some(port),
        user: "devlite".into(),
        database: "devlite_test".into(),
        path: String::new(),
        options: if kind == DbKind::Mongo {
            "authSource=admin".into()
        } else {
            String::new()
        },
        tls: TlsMode::Disable,
        read_only: false,
        has_password: true,
    }
}

async fn run(m: &DbManager, id: i64, sql: &str) -> QueryOutput {
    m.run(id, sql, Limits::with_rows(1000), Duration::from_secs(30))
        .await
        .unwrap()
}

fn cells(out: &QueryOutput, set: usize) -> Vec<Vec<String>> {
    out.results[set]
        .rows
        .iter()
        .map(|r| {
            r.iter()
                .map(|c| c.clone().unwrap_or_else(|| "<NULL>".into()))
                .collect()
        })
        .collect()
}

/// Waits until the server accepts connections (containers start in the background).
async fn connect_when_ready(m: &DbManager, id: i64, cfg: &ConnectionConfig) -> String {
    let started = Instant::now();
    loop {
        match m.connect(id, cfg, Some(PASSWORD)).await {
            Ok(info) => return info.server_version,
            Err(e) if started.elapsed() < Duration::from_secs(90) => {
                eprintln!("waiting: {e}");
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
            Err(e) => panic!("server not ready: {e}"),
        }
    }
}

const PG_SETUP: &str = "DROP TABLE IF EXISTS kinds;
CREATE TABLE kinds (id int PRIMARY KEY, t text, n numeric(10,3), b boolean, ts timestamptz, j jsonb, raw bytea, arr int[], f float8);
INSERT INTO kinds VALUES
 (1, 'héllo, \"quoted\"', 12.5, true, '2026-12-13 10:20:30.123+00', '{\"a\": [1, null]}', '\\x00ff', '{1,2,3}', 0.1),
 (2, NULL, -0.001, false, NULL, 'null', NULL, '{}', 1e300),
 (3, 'multi\nline	tab', NULL, NULL, '1999-01-01 00:00:00+00', '\"s\"', '', NULL, 'NaN');";
const PG_SELECT: &str = "SELECT * FROM kinds ORDER BY id";

#[tokio::test]
#[ignore]
async fn postgres_matches_psql() {
    let m = DbManager::default();
    let cfg = config(DbKind::Postgres, 55432);
    let version = connect_when_ready(&m, 1, &cfg).await;
    assert!(version.starts_with("PostgreSQL 16"), "{version}");

    let mut wrong = cfg.clone();
    wrong.user = "nobody".into();
    let e = DbManager::test(&wrong, Some("nope"))
        .await
        .unwrap_err()
        .to_string();
    assert!(e.contains("password authentication failed"), "{e}");
    let mut tls = cfg.clone();
    tls.tls = TlsMode::Require;
    let e = DbManager::test(&tls, Some(PASSWORD))
        .await
        .unwrap_err()
        .to_string();
    assert!(e.to_lowercase().contains("tls") || e.contains("SSL"), "{e}");

    let out = run(&m, 1, PG_SETUP).await;
    assert_eq!(out.error, None);
    assert_eq!(
        out.results.iter().map(|r| r.affected).collect::<Vec<_>>(),
        [Some(0), Some(0), Some(3)]
    );
    let out = run(&m, 1, PG_SELECT).await;
    assert_eq!(
        out.results[0].columns,
        ["id", "t", "n", "b", "ts", "j", "raw", "arr", "f"]
    );

    // The same query through psql: unaligned, unit/record separators, NULL marker.
    let psql = Command::new("psql")
        .args([
            "-X",
            "-q",
            "-A",
            "-t",
            "-F",
            "\x1f",
            "-R",
            "\x1e",
            "-P",
            "null=<NULL>",
            "-h",
            "127.0.0.1",
            "-p",
            "55432",
            "-U",
            "devlite",
            "-d",
            "devlite_test",
            "-c",
            PG_SELECT,
        ])
        .env("PGPASSWORD", PASSWORD)
        .env("PGTZ", "UTC")
        .output()
        .unwrap();
    assert!(
        psql.status.success(),
        "{}",
        String::from_utf8_lossy(&psql.stderr)
    );
    let text = String::from_utf8(psql.stdout).unwrap();
    let expected: Vec<Vec<String>> = text
        .trim_end_matches('\n')
        .split('\x1e')
        .map(|r| r.split('\x1f').map(str::to_owned).collect())
        .collect();
    // Our session uses the server's timezone (UTC in the container), like psql with PGTZ=UTC.
    assert_eq!(cells(&out, 0), expected);

    // Errors carry the server's detail; earlier statements' results are kept.
    let out = run(
        &m,
        1,
        "SELECT 1 AS one; INSERT INTO kinds (id) VALUES (1); SELECT 2",
    )
    .await;
    assert_eq!(cells(&out, 0), [["1"]]);
    let err = out.error.unwrap();
    assert!(
        err.starts_with("ERROR: duplicate key value")
            && err.contains("DETAIL: Key (id)=(1) already exists."),
        "{err}"
    );
    let err = run(&m, 1, "SELECT nope FROM kinds").await.error.unwrap();
    assert!(
        err.contains("column \"nope\" does not exist") && err.contains("POSITION: 8"),
        "{err}"
    );

    // Row limit: everything is counted, 1000 kept.
    let out = run(
        &m,
        1,
        "SELECT g, repeat('x', 50) FROM generate_series(1, 200000) g",
    )
    .await;
    assert_eq!(
        (
            out.results[0].rows.len(),
            out.results[0].total_rows,
            out.results[0].truncated
        ),
        (1000, 200_000, true)
    );

    // Cancel a running query; the connection stays usable.
    let m = std::sync::Arc::new(m);
    let m2 = m.clone();
    let c = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(500)).await;
        m2.cancel(1).await
    });
    let t = Instant::now();
    let out = run(&m, 1, "SELECT pg_sleep(30)").await;
    assert!(c.await.unwrap());
    assert!(
        out.cancelled && t.elapsed() < Duration::from_secs(5),
        "{out:?}"
    );
    assert!(out
        .error
        .unwrap()
        .contains("canceling statement due to user request"));
    // Time limit.
    let out = m
        .run(
            1,
            "SELECT pg_sleep(30)",
            Limits::with_rows(10),
            Duration::from_secs(1),
        )
        .await
        .unwrap();
    assert!(out.timed_out && out.error.unwrap().starts_with("Stopped after 1 s"));
    assert_eq!(cells(&run(&m, 1, "SELECT 42").await, 0), [["42"]]);

    // Busy connection.
    let m3 = m.clone();
    let long = tokio::spawn(async move {
        m3.run(
            1,
            "SELECT pg_sleep(1)",
            Limits::with_rows(1),
            Duration::from_secs(5),
        )
        .await
    });
    tokio::time::sleep(Duration::from_millis(200)).await;
    let busy = m
        .run(1, "SELECT 1", Limits::with_rows(1), Duration::from_secs(5))
        .await
        .unwrap_err()
        .to_string();
    assert!(busy.contains("already running"), "{busy}");
    long.await.unwrap().unwrap();

    // Read-only connections refuse writes.
    let mut ro = cfg.clone();
    ro.read_only = true;
    m.connect(2, &ro, Some(PASSWORD)).await.unwrap();
    let err = run(&m, 2, "DELETE FROM kinds").await.error.unwrap();
    assert!(err.contains("read-only transaction"), "{err}");
    m.close_all().await;
}

const MY_SETUP: &str = "DROP TABLE IF EXISTS kinds;
CREATE TABLE kinds (id int PRIMARY KEY, t text, n decimal(10,3), b boolean, ts datetime(3), j json, raw varbinary(10), d date, tm time, f double) CHARACTER SET utf8mb4;
INSERT INTO kinds VALUES
 (1, 'héllo, \"quoted\"', 12.5, true, '2026-12-13 10:20:30.123', '{\"a\": [1, null]}', 0x00FF, '2026-01-02', '-838:59:59', 0.1),
 (2, NULL, -0.001, false, NULL, 'null', NULL, NULL, '12:00:00', 1e300),
 (3, 'plain', NULL, NULL, '1999-01-01 00:00:00', '\"s\"', '', '1000-01-01', NULL, NULL);";
const MY_SELECT: &str = "SELECT id, t, n, b, ts, j, d, tm, f FROM kinds ORDER BY id";

#[tokio::test]
#[ignore]
async fn mysql_matches_the_mysql_client() {
    let m = DbManager::default();
    let cfg = config(DbKind::Mysql, 53306);
    let version = connect_when_ready(&m, 1, &cfg).await;
    assert!(version.starts_with("8.4"), "{version}");
    let e = DbManager::test(
        &ConnectionConfig {
            user: "nobody".into(),
            ..cfg.clone()
        },
        Some("x"),
    )
    .await
    .unwrap_err()
    .to_string();
    assert!(e.starts_with("Access denied"), "{e}");
    let e = DbManager::test(&cfg, Some("wrong"))
        .await
        .unwrap_err()
        .to_string();
    assert!(
        e.contains("ERROR 1045") && e.contains("Access denied for user 'devlite'"),
        "{e}"
    );

    let out = run(&m, 1, MY_SETUP).await;
    assert_eq!(out.error, None);
    assert_eq!(out.results.last().unwrap().affected, Some(3));
    let out = run(&m, 1, MY_SELECT).await;
    assert_eq!(
        out.results[0].columns,
        ["id", "t", "n", "b", "ts", "j", "d", "tm", "f"]
    );

    // The same query through the mysql client in the container (batch mode: tab-separated, NULL as "NULL").
    let cli = Command::new("docker")
        .args([
            "exec",
            "-e",
            &format!("MYSQL_PWD={PASSWORD}"),
            "devlite-test-mysql",
            "mysql",
            "-udevlite",
            "--default-character-set=utf8mb4",
            "-N",
            "-B",
            "--raw",
            "devlite_test",
            "-e",
            MY_SELECT,
        ])
        .output()
        .unwrap();
    assert!(
        cli.status.success(),
        "{}",
        String::from_utf8_lossy(&cli.stderr)
    );
    let expected: Vec<Vec<String>> = String::from_utf8(cli.stdout)
        .unwrap()
        .lines()
        .map(|l| {
            l.split('\t')
                .map(|c| {
                    if c == "NULL" {
                        "<NULL>".into()
                    } else {
                        c.to_owned()
                    }
                })
                .collect()
        })
        .collect();
    assert_eq!(cells(&out, 0), expected);
    // Binary columns are shown as hex.
    let out = run(&m, 1, "SELECT raw FROM kinds ORDER BY id").await;
    assert_eq!(cells(&out, 0), [["0x00FF"], ["<NULL>"], [""]]);

    let out = run(
        &m,
        1,
        "SELECT 1; INSERT INTO kinds (id) VALUES (1); SELECT 2",
    )
    .await;
    assert_eq!(cells(&out, 0), [["1"]]);
    assert!(out
        .error
        .unwrap()
        .starts_with("ERROR 1062 (23000): Duplicate entry '1'"));

    let out = run(&m, 1, "SET SESSION cte_max_recursion_depth = 100000; WITH RECURSIVE g(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM g WHERE n < 50000) SELECT n FROM g").await;
    assert_eq!(out.error, None);
    assert_eq!(
        (
            out.results[1].rows.len(),
            out.results[1].total_rows,
            out.results[1].truncated
        ),
        (1000, 50_000, true)
    );

    let m = std::sync::Arc::new(m);
    let m2 = m.clone();
    let c = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(500)).await;
        m2.cancel(1).await
    });
    let t = Instant::now();
    let out = run(&m, 1, "SELECT SLEEP(30) AS s").await;
    assert!(c.await.unwrap());
    // KILL QUERY interrupts SLEEP, which then returns 1.
    assert!(
        out.cancelled && t.elapsed() < Duration::from_secs(5),
        "{out:?}"
    );
    assert_eq!(cells(&run(&m, 1, "SELECT 42").await, 0), [["42"]]);

    let mut ro = cfg.clone();
    ro.read_only = true;
    m.connect(2, &ro, Some(PASSWORD)).await.unwrap();
    let err = run(&m, 2, "DELETE FROM kinds").await.error.unwrap();
    assert!(err.contains("READ ONLY transaction"), "{err}");
    m.close_all().await;
}

#[tokio::test]
#[ignore]
async fn mongo_through_mongosh() {
    let m = DbManager::default();
    let cfg = config(DbKind::Mongo, 57017);
    let version = connect_when_ready(&m, 1, &cfg).await;
    assert!(version.starts_with("MongoDB 8."), "{version}");
    let e = DbManager::test(
        &ConnectionConfig {
            user: "nobody".into(),
            ..cfg.clone()
        },
        Some("x"),
    )
    .await
    .unwrap_err()
    .to_string();
    assert!(e.contains("Authentication failed"), "{e}");

    let out = run(
        &m,
        1,
        r#"db.items.drop();
db.items.insertMany([{_id: 1, name: "héllo", tags: ["a", "b"], n: 1.5}, {_id: 2, name: null, nested: {x: 1}}, {_id: 3, when: new Date("2026-12-13T10:00:00Z")}]);
db.items.find().sort({_id: 1})"#,
    )
    .await;
    assert_eq!(out.error, None, "{out:?}");
    assert_eq!(
        out.results[0].columns,
        ["_id", "name", "tags", "n", "nested", "when"]
    );
    assert_eq!(
        cells(&out, 0),
        [
            ["1", "héllo", r#"["a","b"]"#, "1.5", "<NULL>", "<NULL>"],
            ["2", "<NULL>", "<NULL>", "<NULL>", r#"{"x":1}"#, "<NULL>"],
            [
                "3",
                "<NULL>",
                "<NULL>",
                "<NULL>",
                "<NULL>",
                r#"{"$date":"2026-12-13T10:00:00Z"}"#
            ],
        ]
    );
    // Cursors stop at the row limit and report that more exist.
    let out = m
        .run(
            1,
            "db.items.find().sort({_id: 1})",
            Limits::with_rows(2),
            Duration::from_secs(30),
        )
        .await
        .unwrap();
    assert_eq!(
        (out.results[0].rows.len(), out.results[0].truncated),
        (2, true),
        "{out:?}"
    );
    let out = run(
        &m,
        1,
        "db.items.aggregate([{$group: {_id: null, n: {$sum: 1}}}])",
    )
    .await;
    assert_eq!(cells(&out, 0), [["<NULL>", "3"]]);
    let out = run(&m, 1, "db.items.countDocuments()").await;
    assert_eq!(out.results[0].message.as_deref(), Some("3"));
    let err = run(&m, 1, "db.items.find({$bogus: 1}).toArray()")
        .await
        .error
        .unwrap();
    assert!(err.contains("bogus"), "{err}");

    // The password never appears on the command line.
    let m = std::sync::Arc::new(m);
    let m2 = m.clone();
    let long = tokio::spawn(async move {
        m2.run(
            1,
            "sleep(20000); 1",
            Limits::with_rows(1),
            Duration::from_secs(60),
        )
        .await
    });
    tokio::time::sleep(Duration::from_millis(1500)).await;
    // mongosh replaces its process title with "mongosh"; check every process line anyway.
    let ps = String::from_utf8(
        Command::new("ps")
            .args(["-axww", "-o", "args="])
            .output()
            .unwrap()
            .stdout,
    )
    .unwrap();
    let mongosh: Vec<&str> = ps
        .lines()
        .filter(|l| l.trim_start().starts_with("mongosh") || l.contains("/mongosh"))
        .collect();
    assert!(!mongosh.is_empty(), "mongosh is running");
    for line in mongosh {
        assert!(
            !line.contains("p@ss")
                && !line.contains("p%40ss")
                && !line.contains("mongodb://devlite"),
            "{line}"
        );
    }
    let t = Instant::now();
    assert!(m.cancel(1).await);
    let out = long.await.unwrap().unwrap();
    assert!(
        out.cancelled && t.elapsed() < Duration::from_secs(3),
        "{out:?}"
    );
    assert!(!String::from_utf8(
        Command::new("ps")
            .args(["-axww", "-o", "args="])
            .output()
            .unwrap()
            .stdout
    )
    .unwrap()
    .lines()
    .any(|l| l.trim_start().starts_with("mongosh")));
}

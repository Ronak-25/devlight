use std::path::Path;
use std::time::Duration;

use super::secrets::{Keychain, SecretStore};
use super::*;
use crate::commands::database::authorize_sqlite;

fn cfg(kind: DbKind) -> ConnectionConfig {
    ConnectionConfig {
        name: "test".into(),
        kind,
        host: "localhost".into(),
        port: None,
        user: "u".into(),
        database: "d".into(),
        path: String::new(),
        options: String::new(),
        tls: TlsMode::Disable,
        read_only: false,
        has_password: false,
    }
}

#[test]
fn configs_are_validated() {
    assert!(cfg(DbKind::Postgres).validate().is_ok());
    let bad = |f: &dyn Fn(&mut ConnectionConfig)| {
        let mut c = cfg(DbKind::Mongo);
        f(&mut c);
        c.validate().is_err()
    };
    assert!(bad(&|c| c.name = "  ".into()));
    assert!(bad(&|c| c.host = String::new()));
    assert!(bad(&|c| c.host = "evil@host".into()));
    assert!(bad(&|c| c.host = "a/b".into()));
    assert!(bad(&|c| c.host = "h?x=1".into()));
    assert!(bad(&|c| c.port = Some(0)));
    assert!(bad(&|c| c.user = "a\nb".into()));
    assert!(bad(&|c| c.database = "a/b".into()));
    assert!(bad(&|c| c.read_only = true));
    assert!(bad(&|c| c.options = "a=b&c".into()));
    assert!(bad(&|c| c.options = "a=b@evil".into()));
    let mut ok = cfg(DbKind::Mongo);
    ok.options = "authSource=admin&replicaSet=rs0".into();
    ok.host = "::1".into();
    assert!(ok.validate().is_ok());
    let mut my = cfg(DbKind::Mysql);
    my.tls = TlsMode::Prefer;
    assert!(my.validate().is_err());
    my.tls = TlsMode::Require;
    assert!(my.validate().is_ok());
    my.options = "x=y".into();
    assert!(my.validate().is_err(), "options only for MongoDB");
    let mut lite = cfg(DbKind::Sqlite);
    assert!(lite.validate().is_err(), "a path is required");
    lite.path = "relative.db".into();
    assert!(lite.validate().is_err());
    lite.path = "/tmp/x.db".into();
    assert!(lite.validate().is_ok());
}

#[test]
fn mongo_uri_encodes_credentials_and_options() {
    let mut c = cfg(DbKind::Mongo);
    c.user = "a@b:c".into();
    c.database = "app".into();
    c.options = "authSource=admin".into();
    c.tls = TlsMode::Require;
    assert_eq!(
        mongo::uri(&c, Some("p@ss/w:rd?#%")),
        "mongodb://a%40b%3Ac:p%40ss%2Fw%3Ard%3F%23%25@localhost:27017/app?authSource=admin&tls=true&appName=DevLite"
    );
    c.user = String::new();
    assert_eq!(
        mongo::uri(&c, Some("x")),
        "mongodb://localhost:27017/app?authSource=admin&tls=true&appName=DevLite"
    );
    assert_eq!(mongo::enc("ü"), "%C3%BC");
}

#[test]
fn collector_keeps_within_limits_and_counts_the_rest() {
    let mut limits = Limits::with_rows(3);
    limits.max_cell_chars = 4;
    limits.max_results = 2;
    let mut c = Collector::new(limits);
    c.begin(vec!["a".into()]);
    for i in 0..10 {
        c.row([Some(format!("{i}-long-value")), None].into_iter().take(1));
    }
    c.end();
    c.command(Some(7));
    c.command(Some(1)); // over max_results
    c.message("x".into());
    let sets = c.finish();
    assert_eq!(sets.len(), 3);
    assert_eq!(sets[0].rows.len(), 3);
    assert_eq!(sets[0].total_rows, 10);
    assert!(sets[0].truncated);
    assert_eq!(sets[0].rows[0][0].as_deref(), Some("0-lo…"));
    assert_eq!(sets[1].affected, Some(7));
    assert_eq!(
        sets[2].message.as_deref(),
        Some("2 more results were not kept (limit 2)")
    );
    assert_eq!(clip("héllo".into(), 2), "hé…");
    assert_eq!(Limits::with_rows(10_000_000).max_rows, Limits::MAX_ROWS_CAP);
    assert_eq!(Limits::with_rows(0).max_rows, 1);
}

#[test]
fn collector_stops_keeping_rows_past_the_byte_budget() {
    let mut limits = Limits::with_rows(1000);
    limits.max_bytes = 1000;
    let mut c = Collector::new(limits);
    c.begin(vec!["a".into()]);
    for _ in 0..100 {
        c.row([Some("x".repeat(100))]);
    }
    let sets = c.finish();
    assert!(sets[0].rows.len() < 12, "{}", sets[0].rows.len());
    assert_eq!(sets[0].total_rows, 100);
    assert!(sets[0].truncated);
}

#[test]
fn mongo_output_becomes_tables_or_text() {
    let run = |s: &str| {
        let mut c = Collector::new(Limits::with_rows(100));
        mongo::to_results(s, &mut c);
        c.finish()
    };
    let t = run(r#"[{"_id":{"$oid":"65a"},"n":1,"s":"x"},{"_id":2,"extra":[1,2],"s":null}]"#);
    assert_eq!(t[0].columns, ["_id", "n", "s", "extra"]);
    assert_eq!(
        t[0].rows[0],
        [
            Some(r#"{"$oid":"65a"}"#.into()),
            Some("1".into()),
            Some("x".into()),
            None
        ]
    );
    assert_eq!(
        t[0].rows[1],
        [Some("2".into()), None, None, Some("[1,2]".into())]
    );
    let cursor = run(r#"{"__devliteCursor":true,"docs":[{"a":1},{"a":2}],"more":true}"#);
    assert_eq!((cursor[0].rows.len(), cursor[0].truncated), (2, true));
    let empty = run(r#"{"__devliteCursor":true,"docs":[],"more":false}"#);
    assert_eq!((empty[0].columns.len(), empty[0].total_rows), (0, 0));
    let one = run(r#"{"ok":1}"#);
    assert_eq!(one[0].rows, [[Some("1".to_string())]]);
    assert_eq!(run("42")[0].message.as_deref(), Some("42"));
    assert_eq!(run("not json")[0].message.as_deref(), Some("not json"));
    assert_eq!(run("[]")[0].total_rows, 0);
}

fn sqlite_file(dir: &Path) -> String {
    let p = dir.join("app.db");
    let c = rusqlite::Connection::open(&p).unwrap();
    c.execute_batch(
        "CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT, score REAL, data BLOB);
         INSERT INTO t (name, score, data) VALUES ('ä', 1.0, x'00ff'), (NULL, 2.5, NULL), ('c', NULL, NULL);",
    )
    .unwrap();
    dunce::canonicalize(p)
        .unwrap()
        .to_string_lossy()
        .into_owned()
}

async fn sqlite_session(path: &str, read_only: bool) -> (DbManager, i64) {
    let mut c = cfg(DbKind::Sqlite);
    c.path = path.into();
    c.read_only = read_only;
    c.host.clear();
    let m = DbManager::default();
    let info = m.connect(1, &c, None).await.unwrap();
    assert!(
        info.server_version.starts_with("SQLite 3."),
        "{}",
        info.server_version
    );
    (m, 1)
}

#[tokio::test]
async fn sqlite_scripts_return_every_result() {
    let tmp = tempfile::tempdir().unwrap();
    let path = sqlite_file(tmp.path());
    let (m, id) = sqlite_session(&path, false).await;
    let out = m
        .run(
            id,
            "SELECT id, name, score, data FROM t ORDER BY id;\n UPDATE t SET score = 0 WHERE id > 1;\n CREATE TABLE u(x);\n SELECT count(*) AS n FROM t WHERE score = 0; -- trailing comment",
            Limits::with_rows(2),
            Duration::from_secs(10),
        )
        .await
        .unwrap();
    assert_eq!(out.error, None);
    assert_eq!(out.results.len(), 4);
    let r = &out.results[0];
    assert_eq!(r.columns, ["id", "name", "score", "data"]);
    assert_eq!(
        r.rows[0],
        [
            Some("1".into()),
            Some("ä".into()),
            Some("1.0".into()),
            Some("x'00FF'".into())
        ]
    );
    assert_eq!(
        r.rows[1],
        [Some("2".into()), None, Some("2.5".into()), None]
    );
    assert_eq!((r.total_rows, r.truncated), (3, true));
    assert_eq!(out.results[1].affected, Some(2));
    assert_eq!(out.results[2].affected, Some(0), "DDL changes no rows");
    assert_eq!(out.results[3].rows, [[Some("2".to_string())]]);
}

#[tokio::test]
async fn sqlite_errors_keep_earlier_results_and_read_only_is_enforced() {
    let tmp = tempfile::tempdir().unwrap();
    let path = sqlite_file(tmp.path());
    let (m, id) = sqlite_session(&path, true).await;
    let out = m
        .run(
            id,
            "SELECT 1; DELETE FROM t; SELECT 2;",
            Limits::with_rows(10),
            Duration::from_secs(10),
        )
        .await
        .unwrap();
    assert_eq!(out.results.len(), 1);
    assert!(
        out.error
            .as_deref()
            .unwrap_or_default()
            .contains("readonly"),
        "{:?}",
        out.error
    );
    let out = m
        .run(
            id,
            "SELEC 1",
            Limits::with_rows(10),
            Duration::from_secs(10),
        )
        .await
        .unwrap();
    assert!(out.error.unwrap().contains("syntax error"));
}

#[tokio::test]
async fn sqlite_long_query_times_out_and_cancel_works() {
    let tmp = tempfile::tempdir().unwrap();
    let path = sqlite_file(tmp.path());
    let (m, id) = sqlite_session(&path, false).await;
    let endless =
        "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) FROM c";
    let started = std::time::Instant::now();
    let out = m
        .run(
            id,
            endless,
            Limits::with_rows(10),
            Duration::from_millis(500),
        )
        .await
        .unwrap();
    assert!(out.timed_out);
    assert!(
        out.error
            .as_deref()
            .unwrap_or_default()
            .contains("interrupted"),
        "{:?}",
        out.error
    );
    assert!(started.elapsed() < Duration::from_secs(4));
    // Cancel from another task while the query runs.
    let m = std::sync::Arc::new(m);
    let m2 = m.clone();
    let canceller = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(300)).await;
        m2.cancel(id).await
    });
    let out = m
        .run(id, endless, Limits::with_rows(10), Duration::from_secs(30))
        .await
        .unwrap();
    assert!(canceller.await.unwrap());
    assert!(out.cancelled && !out.timed_out, "{out:?}");
    // The connection is still usable, and one query at a time is enforced.
    let ok = m
        .run(
            id,
            "SELECT 3",
            Limits::with_rows(10),
            Duration::from_secs(5),
        )
        .await
        .unwrap();
    assert_eq!(ok.results[0].rows, [[Some("3".to_string())]]);
}

#[tokio::test]
async fn sqlite_never_creates_files_and_rejects_non_databases() {
    let tmp = tempfile::tempdir().unwrap();
    let mut c = cfg(DbKind::Sqlite);
    c.host.clear();
    c.path = tmp.path().join("missing.db").to_string_lossy().into_owned();
    assert!(DbManager::test(&c, None).await.is_err());
    assert!(!tmp.path().join("missing.db").exists());
    std::fs::write(
        tmp.path().join("text.db"),
        "hello, this is not a database at all, just some text",
    )
    .unwrap();
    c.path = tmp.path().join("text.db").to_string_lossy().into_owned();
    assert!(DbManager::test(&c, None).await.is_err());
}

#[test]
fn sqlite_files_need_a_pick_the_workspace_or_an_existing_connection() {
    let tmp = tempfile::tempdir().unwrap();
    let path = sqlite_file(tmp.path());
    let m = DbManager::default();
    let mut c = cfg(DbKind::Sqlite);
    c.host.clear();
    c.path = path.clone();
    let nowhere = |_: &Path| false;
    assert!(matches!(
        authorize_sqlite(&m, nowhere, None, &mut c.clone()),
        Err(AppError::PathOutsideWorkspace)
    ));
    assert!(authorize_sqlite(
        &m,
        |p: &Path| p.starts_with(tmp.path().canonicalize().unwrap()),
        None,
        &mut c.clone()
    )
    .is_ok());
    let previous = c.clone();
    assert!(authorize_sqlite(&m, nowhere, Some(&previous), &mut c.clone()).is_ok());
    m.allow_picked_file(Path::new(&path).to_path_buf());
    assert!(authorize_sqlite(&m, nowhere, None, &mut c.clone()).is_ok());
    // A path through `..` is canonicalised before the check.
    let mut sneaky = c.clone();
    sneaky.path = format!(
        "{}/../{}/app.db",
        tmp.path().display(),
        tmp.path().file_name().unwrap().to_string_lossy()
    );
    let m2 = DbManager::default();
    assert!(authorize_sqlite(&m2, nowhere, None, &mut sneaky).is_err());
    m2.allow_picked_file(Path::new(&path).to_path_buf());
    assert!(authorize_sqlite(&m2, nowhere, None, &mut sneaky).is_ok());
    assert_eq!(sneaky.path, path);
}

/// Writes, reads and deletes a real keychain entry under a test service name.
/// Opt in: DEVLITE_KEYCHAIN_TEST=1 cargo test keychain
#[test]
fn keychain_round_trip() {
    if std::env::var("DEVLITE_KEYCHAIN_TEST").as_deref() != Ok("1") {
        eprintln!("skipped: set DEVLITE_KEYCHAIN_TEST=1");
        return;
    }
    let k = Keychain::new("com.devlite.editor.test");
    let acct = format!("db-connection-test-{}", std::process::id());
    k.delete(&acct).unwrap();
    assert_eq!(k.get(&acct).unwrap(), None);
    k.set(&acct, "s3cr3t ü \"'").unwrap();
    assert_eq!(k.get(&acct).unwrap().as_deref(), Some("s3cr3t ü \"'"));
    k.set(&acct, "changed").unwrap();
    assert_eq!(k.get(&acct).unwrap().as_deref(), Some("changed"));
    k.delete(&acct).unwrap();
    assert_eq!(k.get(&acct).unwrap(), None);
    k.delete(&acct).unwrap();
}

#[test]
fn mongo_last_statement_is_wrapped_only_when_it_is_an_expression() {
    let w = |s: &str| mongo::wrap_last_value(s, 50);
    assert_eq!(
        w("db.items.find()"),
        "\n__devliteResult((\ndb.items.find()\n), 50)"
    );
    assert_eq!(
        w("db.a.drop();\ndb.a.insertOne({x: 1});\ndb.a.find({x: /a;b/}).sort({x: 1});\n// done\n"),
        "db.a.drop();\ndb.a.insertOne({x: 1});\n\n__devliteResult((\ndb.a.find({x: /a;b/}).sort({x: 1})\n), 50)"
    );
    // Chained calls across lines, strings with ; and newlines in template literals stay one statement.
    let s = "db.a.drop()\ndb.a.find({s: \"x;y\", t: `a\n${1 + 2};`})\n  .sort({x: 1})\n  .limit(5)";
    let starts = mongo::statement_starts(s);
    assert_eq!(starts.len(), 2, "{starts:?}");
    assert!(w(s).ends_with(
        "db.a.find({s: \"x;y\", t: `a\n${1 + 2};`})\n  .sort({x: 1})\n  .limit(5)\n), 50)"
    ));
    // Declarations, loops and blocks are left alone.
    for s in [
        "const x = db.a.find()",
        "for (const d of db.a.find()) print(d)",
        "if (x) { y() }",
        "db.a.find(); let z = 1;",
    ] {
        assert_eq!(w(s), s, "{s}");
    }
    assert_eq!(w("// only a comment"), "// only a comment");
    assert_eq!(
        w("x = 1; x * 2 // trailing"),
        "x = 1;\n__devliteResult((\n x * 2 // trailing\n), 50)"
    );
    assert_eq!(mongo::statement_starts("a(); /* ; */ b()").len(), 2);
}

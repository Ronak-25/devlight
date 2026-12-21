use super::*;
use std::sync::mpsc;

/// A minimal stdio server: answers `initialize`/`shutdown`, echoes `echo`, exits on `exit`,
/// crashes on `crash`, and starts a helper process (`sleep <argv1>`) to check group cleanup.
const FAKE: &str = r#"
import sys, json, subprocess
helper = subprocess.Popen(["sleep", sys.argv[1]])
def read():
    n = None
    while True:
        line = sys.stdin.buffer.readline()
        if not line: sys.exit(0)
        line = line.strip()
        if not line: break
        k, v = line.split(b":", 1)
        if k.lower() == b"content-length": n = int(v)
    return json.loads(sys.stdin.buffer.read(n))
def send(obj):
    b = json.dumps(obj, ensure_ascii=False).encode()
    sys.stdout.buffer.write(b"Content-Length: %d\r\n\r\n" % len(b) + b)
    sys.stdout.buffer.flush()
while True:
    m = read()
    meth = m.get("method")
    if meth == "initialize": send({"jsonrpc": "2.0", "id": m["id"], "result": {"capabilities": {}}})
    elif meth == "shutdown": send({"jsonrpc": "2.0", "id": m["id"], "result": None})
    elif meth == "exit": sys.exit(0)
    elif meth == "echo": send({"jsonrpc": "2.0", "id": m["id"], "result": m["params"]})
    elif meth == "crash": sys.stderr.write("boom: fatal\n"); sys.stderr.flush(); sys.exit(3)
"#;

fn python() -> Option<PathBuf> {
    which("python3", &std::env::var("PATH").unwrap_or_default())
}

struct Harness {
    mgr: LspManager,
    _dir: tempfile::TempDir,
    script: PathBuf,
    root: PathBuf,
}

fn harness() -> Option<Harness> {
    python()?;
    let dir = tempfile::tempdir().unwrap();
    let script = dir.path().join("fake_lsp.py");
    std::fs::write(&script, FAKE).unwrap();
    let root = dir.path().to_path_buf();
    Some(Harness {
        mgr: LspManager::default(),
        _dir: dir,
        script,
        root,
    })
}

/// `helper` is the helper's sleep duration: unique per test so parallel tests don't interfere.
fn launch(h: &Harness, server: &str, idle_secs: u64, helper: u32) -> Launch {
    Launch {
        server_id: server.into(),
        program: python().unwrap(),
        args: vec![h.script.to_string_lossy().into_owned(), helper.to_string()],
        root: h.root.clone(),
        path_env: std::env::var("PATH").unwrap_or_default(),
        idle_secs,
    }
}

fn sink() -> (
    impl FnOnce(u64) -> Sink,
    mpsc::Receiver<String>,
    mpsc::Receiver<ExitInfo>,
) {
    let (mtx, mrx) = mpsc::channel();
    let (etx, erx) = mpsc::channel();
    let mtx = Mutex::new(mtx);
    let make = move |_id| Sink {
        on_message: Box::new(move |m| {
            let _ = lock(&mtx).send(m);
        }),
        on_exit: Box::new(move |e| {
            let _ = etx.send(e);
        }),
    };
    (make, mrx, erx)
}

fn helper_running(n: u32) -> bool {
    let out = Command::new("ps")
        .args(["-axo", "command="])
        .output()
        .unwrap();
    let want = format!("sleep {n}");
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .any(|l| l.trim() == want)
}

fn wait_until(cond: impl Fn() -> bool, secs: u64) -> bool {
    let deadline = Instant::now() + Duration::from_secs(secs);
    while Instant::now() < deadline {
        if cond() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    cond()
}

#[test]
fn routes_messages_and_reuses_instances() {
    let Some(h) = harness() else { return };
    let (make, msgs, _exits) = sink();
    let (id, existing) = h.mgr.start(launch(&h, "fake", 300, 7411), make).unwrap();
    assert!(!existing);
    h.mgr
        .send(
            id,
            r#"{"jsonrpc":"2.0","id":1,"method":"echo","params":{"ü":"✓"}}"#,
        )
        .unwrap();
    let reply = msgs.recv_timeout(Duration::from_secs(10)).unwrap();
    assert!(
        reply.contains(r#""id": 1"#) && reply.contains("✓"),
        "{reply}"
    );
    let (again, existing) = h
        .mgr
        .start(launch(&h, "fake", 300, 7411), |_| sink().0(0))
        .unwrap();
    assert_eq!((again, existing), (id, true));
    h.mgr.stop_all();
}

#[test]
fn idle_shutdown_after_last_document_closes() {
    let Some(h) = harness() else { return };
    let (make, _msgs, exits) = sink();
    let (id, _) = h.mgr.start(launch(&h, "fake-idle", 1, 7412), make).unwrap();
    h.mgr.doc_opened(id).unwrap();
    h.mgr.doc_opened(id).unwrap();
    h.mgr.doc_closed(id).unwrap();
    std::thread::sleep(Duration::from_millis(1500));
    assert_eq!(h.mgr.status().len(), 1, "still has an open document");
    assert!(wait_until(|| helper_running(7412), 5));
    h.mgr.doc_closed(id).unwrap();
    let exit = exits
        .recv_timeout(Duration::from_secs(10))
        .expect("stopped when idle");
    assert!(exit.expected);
    assert_eq!(exit.code, Some(0), "graceful shutdown → exit 0");
    assert!(h.mgr.status().is_empty());
    assert!(
        wait_until(|| !helper_running(7412), 5),
        "helper process survived"
    );
}

#[test]
fn crash_is_reported_with_stderr() {
    let Some(h) = harness() else { return };
    let (make, _msgs, exits) = sink();
    let (id, _) = h
        .mgr
        .start(launch(&h, "fake-crash", 300, 7413), make)
        .unwrap();
    h.mgr
        .send(id, r#"{"jsonrpc":"2.0","method":"crash"}"#)
        .unwrap();
    let exit = exits.recv_timeout(Duration::from_secs(10)).unwrap();
    assert!(!exit.expected);
    assert_eq!(exit.code, Some(3));
    assert!(
        exit.stderr_tail.contains("boom: fatal"),
        "{}",
        exit.stderr_tail
    );
    assert!(h.mgr.status().is_empty());
    assert!(h.mgr.send(id, "{}").is_err());
    // The helper held the server's stdout open; the waiter must have stopped it.
    assert!(
        wait_until(|| !helper_running(7413), 5),
        "crashed server's helper survived"
    );
}

#[test]
fn instance_limit() {
    let Some(h) = harness() else { return };
    for i in 0..MAX_INSTANCES {
        h.mgr
            .start(launch(&h, &format!("fake-{i}"), 300, 7414), |_| sink().0(0))
            .unwrap();
    }
    assert!(h
        .mgr
        .start(launch(&h, "one-too-many", 300, 7414), |_| sink().0(0))
        .is_err());
    h.mgr.stop_all();
    assert!(h.mgr.status().is_empty());
    assert!(
        wait_until(|| !helper_running(7414), 5),
        "helpers survived stop_all"
    );
}

#[test]
fn plan_resolves_and_expands_data_dir() {
    let spec = registry::ServerSpec {
        command: "sh".into(),
        args: vec!["-data".into(), "${dataDir}".into()],
        languages: vec![],
        root_markers: vec![],
        initialization_options: serde_json::Value::Null,
        idle_shutdown_secs: 5,
        enabled: true,
    };
    let cache = tempfile::tempdir().unwrap();
    let l = plan(
        "jdtls",
        &spec,
        Path::new("/ws/a"),
        "/bin:/usr/bin",
        cache.path(),
    )
    .unwrap();
    assert!(l.program.ends_with("sh"));
    assert!(l.args[1].starts_with(
        &cache
            .path()
            .join("lsp/jdtls")
            .to_string_lossy()
            .into_owned()
    ));
    assert!(Path::new(&l.args[1]).is_dir());
    let missing = registry::ServerSpec {
        command: "no-such-server-xyz".into(),
        ..spec
    };
    assert!(plan("x", &missing, Path::new("/ws"), "/bin", cache.path()).is_err());
}

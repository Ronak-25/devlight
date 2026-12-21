//! Live language-server tests against the servers installed on this machine (Phase 6).
//! Ignored by default:
//!   cargo test --release --test lsp_live -- --ignored --nocapture --test-threads=1
//! Test-only servers live in `.devtools/lsp/node_modules/.bin` (typescript-language-server,
//! pyright-langserver, eslint, prettier, tsc); others come from the login-shell PATH.
//! Servers that are not installed are reported as SKIPPED, never as passed.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::mpsc::{channel, Receiver};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use devlite_lib::commands::checks::{prettier, run_check};
use devlite_lib::lsp::{plan, registry, ExitInfo, LspManager, Sink};
use devlite_lib::shell_env::{login_path, which};
use serde_json::{json, Value};

fn devtools_bin() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../.devtools/lsp/node_modules/.bin")
        .canonicalize()
        .unwrap_or_default()
}

fn path_env() -> String {
    format!("{}:{}", devtools_bin().display(), login_path().path)
}

fn uri(p: &Path) -> String {
    format!("file://{}", p.display()).replace(' ', "%20")
}

/// pid → (ppid, rss KiB)
fn process_table() -> HashMap<u32, (u32, u64)> {
    let out = Command::new("ps")
        .args(["-axo", "pid=,ppid=,rss="])
        .output()
        .unwrap();
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|l| {
            let mut it = l.split_whitespace().map(|n| n.parse::<u64>().ok());
            Some((
                u32::try_from(it.next()??).ok()?,
                (u32::try_from(it.next()??).ok()?, it.next()??),
            ))
        })
        .collect()
}

fn tree(root: u32) -> (HashSet<u32>, u64) {
    let table = process_table();
    let mut pids = HashSet::from([root]);
    loop {
        let before = pids.len();
        for (pid, (ppid, _)) in &table {
            if pids.contains(ppid) {
                pids.insert(*pid);
            }
        }
        if pids.len() == before {
            break;
        }
    }
    let rss = pids
        .iter()
        .filter_map(|p| table.get(p))
        .map(|(_, r)| r)
        .sum();
    (pids, rss)
}

struct Conn<'a> {
    mgr: &'a LspManager,
    id: u64,
    rx: Receiver<String>,
    exits: &'a Receiver<ExitInfo>,
    next: i64,
    diagnostics: HashMap<String, Vec<Value>>,
}

impl Conn<'_> {
    fn handle(&mut self, msg: &Value) {
        if let (Some(method), Some(id)) = (msg.get("method").and_then(Value::as_str), msg.get("id"))
        {
            let result = if method == "workspace/configuration" {
                let n = msg["params"]["items"].as_array().map_or(0, Vec::len);
                Value::Array(vec![Value::Null; n])
            } else {
                Value::Null
            };
            self.send(&json!({"jsonrpc":"2.0","id":id,"result":result}).to_string());
        } else if msg.get("method").and_then(Value::as_str)
            == Some("textDocument/publishDiagnostics")
        {
            let uri = msg["params"]["uri"]
                .as_str()
                .unwrap_or_default()
                .to_string();
            self.diagnostics.insert(
                uri,
                msg["params"]["diagnostics"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default(),
            );
        }
    }

    fn pump(&mut self, until: Instant) -> Option<Value> {
        let left = until.saturating_duration_since(Instant::now());
        let raw = self.rx.recv_timeout(left).ok()?;
        let msg: Value = serde_json::from_str(&raw).unwrap();
        self.handle(&msg);
        Some(msg)
    }

    fn send(&self, msg: &str) {
        if let Err(e) = self.mgr.send(self.id, msg) {
            let info = self.exits.recv_timeout(Duration::from_secs(3)).ok();
            panic!("send failed ({e}); server exit: {info:?}");
        }
    }

    fn notify(&self, method: &str, params: Value) {
        self.send(&json!({"jsonrpc":"2.0","method":method,"params":params}).to_string());
    }

    fn request(&mut self, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
        self.next += 1;
        let id = self.next;
        self.send(&json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}).to_string());
        let until = Instant::now() + timeout;
        loop {
            let msg = self
                .pump(until)
                .ok_or_else(|| format!("{method}: no reply in {timeout:?}"))?;
            if msg.get("method").is_none() && msg.get("id").and_then(Value::as_i64) == Some(id) {
                if let Some(err) = msg.get("error") {
                    return Err(format!("{method}: {err}"));
                }
                return Ok(msg["result"].clone());
            }
        }
    }

    fn wait_diagnostics(&mut self, uri: &str, timeout: Duration) -> Vec<Value> {
        let until = Instant::now() + timeout;
        loop {
            if let Some(d) = self.diagnostics.get(uri).filter(|d| !d.is_empty()) {
                return d.clone();
            }
            if self.pump(until).is_none() {
                return Vec::new();
            }
        }
    }
}

struct Scenario {
    server: &'static str,
    language_id: &'static str,
    files: &'static [(&'static str, &'static str)],
    open: &'static str,
    /// (line, character) 0-based
    hover: (u32, u32),
    hover_contains: &'static str,
    completion: (u32, u32),
    completion_label: &'static str,
    definition_file: &'static str,
    init_timeout_secs: u64,
}

const SCENARIOS: &[Scenario] = &[
    Scenario {
        server: "typescript",
        language_id: "typescript",
        files: &[
            ("tsconfig.json", r#"{ "compilerOptions": { "strict": true, "noEmit": true, "target": "ES2022" } }"#),
            ("src/math.ts", "export function add(a: number, b: number): number {\n  return a + b;\n}\n"),
            ("src/main.ts", "import { add } from './math';\nconst total: string = add(1, 2);\nconst m = Math.ab;\nconsole.log(total, m, add(3, 4));\n"),
        ],
        open: "src/main.ts",
        hover: (1, 23),
        hover_contains: "add(a: number, b: number): number",
        completion: (2, 15),
        completion_label: "abs",
        definition_file: "src/math.ts",
        init_timeout_secs: 60,
    },
    Scenario {
        server: "pyright",
        language_id: "python",
        files: &[
            ("pyrightconfig.json", "{}"),
            ("math_utils.py", "def add(a: int, b: int) -> int:\n    return a + b\n"),
            ("main.py", "from math_utils import add\nimport os\ntotal: str = add(1, 2)\nos.pa\nprint(total, add(3, 4))\n"),
        ],
        open: "main.py",
        hover: (2, 14),
        hover_contains: "def add(",
        completion: (3, 5),
        completion_label: "path",
        definition_file: "math_utils.py",
        init_timeout_secs: 60,
    },
    Scenario {
        server: "clangd",
        language_id: "c",
        files: &[
            ("compile_flags.txt", "-std=c11\n"),
            ("mathx.h", "int add(int a, int b);\n"),
            ("mathx.c", "#include \"mathx.h\"\nint add(int a, int b) { return a + b; }\n"),
            ("main.c", "#include <stdio.h>\n#include \"mathx.h\"\nint main(void) {\n  int total = add(1, 2);\n  undefined_fn();\n  printf(\"%d\", total + add(3, 4));\n  return 0;\n}\n"),
        ],
        open: "main.c",
        hover: (3, 15),
        hover_contains: "int add(int a, int b)",
        completion: (5, 4),
        completion_label: "printf",
        definition_file: "mathx",
        init_timeout_secs: 60,
    },
    Scenario {
        server: "jdtls",
        language_id: "java",
        files: &[
            ("MathUtil.java", "public class MathUtil {\n  public static int add(int a, int b) {\n    return a + b;\n  }\n}\n"),
            ("Main.java", "public class Main {\n  public static void main(String[] args) {\n    int total = MathUtil.add(1, 2);\n    String s = total;\n    System.out.println(s + MathUtil.add(3, 4));\n  }\n}\n"),
        ],
        open: "Main.java",
        hover: (2, 26),
        hover_contains: "add(int a, int b)",
        completion: (4, 15),
        completion_label: "println",
        definition_file: "MathUtil.java",
        init_timeout_secs: 240,
    },
    Scenario {
        server: "gopls",
        language_id: "go",
        files: &[("go.mod", "module example.com/x\n\ngo 1.22\n"), ("main.go", "package main\n\nfunc main() {}\n")],
        open: "main.go",
        hover: (2, 6),
        hover_contains: "main",
        completion: (2, 0),
        completion_label: "",
        definition_file: "main.go",
        init_timeout_secs: 60,
    },
    Scenario {
        server: "rust-analyzer",
        language_id: "rust",
        files: &[("Cargo.toml", "[package]\nname = \"x\"\nversion = \"0.1.0\"\nedition = \"2021\"\n"), ("src/main.rs", "fn main() {}\n")],
        open: "src/main.rs",
        hover: (0, 3),
        hover_contains: "main",
        completion: (0, 0),
        completion_label: "",
        definition_file: "src/main.rs",
        init_timeout_secs: 120,
    },
];

fn labels(result: &Value) -> Vec<String> {
    let items = result.get("items").unwrap_or(result);
    items
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|i| i["label"].as_str().map(|s| s.trim().to_string()))
                .collect()
        })
        .unwrap_or_default()
}

fn run_scenario(s: &Scenario) -> Option<String> {
    let specs = registry::defaults();
    let mut spec = specs[s.server].clone();
    let env_path = path_env();
    let exe = which(&spec.command, &env_path)?;
    // rustup installs a `rust-analyzer` proxy even when the component is missing; it then fails.
    if s.server == "rust-analyzer"
        && !Command::new(&exe)
            .arg("--version")
            .env("PATH", &env_path)
            .output()
            .is_ok_and(|o| o.status.success())
    {
        return None;
    }
    spec.idle_shutdown_secs = 2;
    if let Ok(v) = std::env::var(format!("LSP_INIT_{}", s.server.to_uppercase())) {
        spec.initialization_options = serde_json::from_str(&v).unwrap();
    }
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    for (rel, text) in s.files {
        let p = root.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, text).unwrap();
    }
    let cache = tempfile::tempdir().unwrap();
    let launch = plan(s.server, &spec, &root, &env_path, cache.path()).unwrap();
    let mgr = LspManager::default();
    let (tx, rx) = channel::<String>();
    let (etx, erx) = channel::<ExitInfo>();
    let tx = Mutex::new(tx);
    let t0 = Instant::now();
    let (id, _) = mgr
        .start(launch, move |_| Sink {
            on_message: Box::new(move |m| {
                let _ = tx.lock().unwrap().send(m);
            }),
            on_exit: Box::new(move |e| {
                let _ = etx.send(e);
            }),
        })
        .unwrap();
    let pid = mgr.status()[0].pid;
    let mut c = Conn {
        mgr: &mgr,
        id,
        rx,
        exits: &erx,
        next: 0,
        diagnostics: HashMap::new(),
    };

    let init = c
        .request(
            "initialize",
            json!({
                "processId": null, "rootUri": uri(&root), "rootPath": root,
                "initializationOptions": if spec.initialization_options.is_null() { None } else { Some(spec.initialization_options.clone()) },
                "workspaceFolders": [{"uri": uri(&root), "name": "ws"}],
                "capabilities": {
                    "general": {"positionEncodings": ["utf-16"]},
                    "workspace": {"configuration": true, "workspaceFolders": true},
                    "window": {"workDoneProgress": true},
                    "textDocument": {
                        "completion": {"completionItem": {"snippetSupport": false}},
                        "hover": {"contentFormat": ["markdown", "plaintext"]},
                        "definition": {"linkSupport": true},
                        "publishDiagnostics": {"versionSupport": true}
                    }
                }
            }),
            Duration::from_secs(s.init_timeout_secs),
        )
        .expect("initialize");
    let init_ms = t0.elapsed().as_millis();
    let caps = &init["capabilities"];
    c.notify("initialized", json!({}));
    let file = root.join(s.open);
    let file_uri = uri(&file);
    c.notify(
        "textDocument/didOpen",
        json!({"textDocument": {"uri": file_uri, "languageId": s.language_id, "version": 1, "text": std::fs::read_to_string(&file).unwrap()}}),
    );
    mgr.doc_opened(id).unwrap();

    let t_diag = Instant::now();
    let diags = c.wait_diagnostics(&file_uri, Duration::from_secs(s.init_timeout_secs));
    let diag_ms = t_diag.elapsed().as_millis();
    assert!(
        !diags.is_empty(),
        "{}: no diagnostics for the type error",
        s.server
    );
    let (_, rss_kib) = tree(pid);

    let pos = |(line, character): (u32, u32)| json!({"textDocument": {"uri": file_uri}, "position": {"line": line, "character": character}});
    let hover = c
        .request("textDocument/hover", pos(s.hover), Duration::from_secs(30))
        .expect("hover");
    let hover_text = hover.to_string();
    assert!(
        hover_text.contains(s.hover_contains),
        "{}: hover was {hover_text}",
        s.server
    );

    let t_comp = Instant::now();
    let comp = c
        .request(
            "textDocument/completion",
            pos(s.completion),
            Duration::from_secs(30),
        )
        .expect("completion");
    let comp_ms = t_comp.elapsed().as_millis();
    let comp_labels = labels(&comp);
    assert!(
        comp_labels
            .iter()
            .any(|l| l == s.completion_label || l.starts_with(&format!("{}(", s.completion_label))),
        "{}: '{}' not among {} completions: {:?}",
        s.server,
        s.completion_label,
        comp_labels.len(),
        comp_labels.iter().take(20).collect::<Vec<_>>()
    );

    let def = c
        .request(
            "textDocument/definition",
            pos(s.hover),
            Duration::from_secs(30),
        )
        .expect("definition");
    let def_text = def.to_string();
    assert!(
        def_text.contains(s.definition_file),
        "{}: definition was {def_text}",
        s.server
    );

    let refs = c
        .request(
            "textDocument/references",
            json!({"textDocument": {"uri": file_uri}, "position": {"line": s.hover.0, "character": s.hover.1}, "context": {"includeDeclaration": true}}),
            Duration::from_secs(30),
        )
        .expect("references");
    let ref_count = refs.as_array().map_or(0, Vec::len);
    assert!(ref_count >= 2, "{}: references {refs}", s.server);

    let fmt = if caps["documentFormattingProvider"].is_null()
        || caps["documentFormattingProvider"] == json!(false)
    {
        "not offered".to_string()
    } else {
        let edits = c
            .request(
                "textDocument/formatting",
                json!({"textDocument": {"uri": file_uri}, "options": {"tabSize": 2, "insertSpaces": true}}),
                Duration::from_secs(30),
            )
            .expect("formatting");
        format!("{} edit(s)", edits.as_array().map_or(0, Vec::len))
    };

    // Idle shutdown: close the only document; the manager stops the server after 2 s.
    let (pids, _) = tree(pid);
    c.notify(
        "textDocument/didClose",
        json!({"textDocument": {"uri": file_uri}}),
    );
    let t_close = Instant::now();
    mgr.doc_closed(id).unwrap();
    let exit = erx
        .recv_timeout(Duration::from_secs(15))
        .expect("idle shutdown");
    let stop_ms = t_close.elapsed().as_millis();
    assert!(exit.expected, "{}: exit not marked expected", s.server);
    assert!(mgr.status().is_empty());
    let deadline = Instant::now() + Duration::from_secs(5);
    let leftovers = loop {
        let table = process_table();
        let alive: Vec<u32> = pids
            .iter()
            .copied()
            .filter(|p| table.contains_key(p))
            .collect();
        if alive.is_empty() || Instant::now() > deadline {
            break alive;
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    assert!(
        leftovers.is_empty(),
        "{}: processes left after idle shutdown: {leftovers:?}",
        s.server
    );

    Some(format!(
        "{:<14} init {:>6} ms | first diagnostics {:>6} ms ({} diag) | RSS {:>6.1} MB ({} procs) | completion {:>4} ms ({} items) | refs {} | format: {} | idle stop {} ms (exit {:?}), 0 left",
        s.server,
        init_ms,
        diag_ms,
        diags.len(),
        rss_kib as f64 / 1024.0,
        pids.len(),
        comp_ms,
        comp_labels.len(),
        ref_count,
        fmt,
        stop_ms,
        exit.code
    ))
}

#[test]
#[ignore]
fn language_servers_on_this_machine() {
    let mut tested = 0;
    for s in SCENARIOS {
        match run_scenario(s) {
            Some(line) => {
                tested += 1;
                println!("PASS {line}");
            }
            None => println!(
                "SKIPPED {:<14} ({} not installed or not runnable)",
                s.server,
                registry::defaults()[s.server].command
            ),
        }
    }
    assert!(tested > 0, "no language server installed");
}

#[test]
#[ignore]
fn project_checks_and_prettier() {
    let bin = devtools_bin();
    if !bin.join("tsc").is_file() {
        println!("SKIPPED: .devtools/lsp not installed");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let ws = dir.path().canonicalize().unwrap();
    std::os::unix::fs::symlink(bin.parent().unwrap(), ws.join("node_modules")).unwrap();
    std::fs::create_dir_all(ws.join("src")).unwrap();
    std::fs::write(
        ws.join("tsconfig.json"),
        r#"{ "compilerOptions": { "strict": true, "noEmit": true }, "include": ["src"] }"#,
    )
    .unwrap();
    std::fs::write(
        ws.join("src/a.ts"),
        "const n: number = 'x';\nexport const unused = n;\n",
    )
    .unwrap();
    std::fs::write(
        ws.join("src/b.js"),
        "const unusedVar = 1;\nconsole.log(undefinedName);\n",
    )
    .unwrap();
    std::fs::write(
        ws.join("eslint.config.mjs"),
        "export default [{ files: ['**/*.js'], languageOptions: { globals: { console: 'readonly' } }, rules: { 'no-unused-vars': 'error', 'no-undef': 'warn' } }];\n",
    )
    .unwrap();

    let tsc = run_check("tsc", &ws, &ws).unwrap();
    println!(
        "tsc: {} diagnostic(s) in {} ms: {:?}",
        tsc.diagnostics.len(),
        tsc.elapsed_ms,
        tsc.diagnostics.first().map(|d| (&d.code, d.line, d.column))
    );
    assert_eq!(tsc.diagnostics.len(), 1);
    assert_eq!(tsc.diagnostics[0].code.as_deref(), Some("TS2322"));
    assert!(tsc.diagnostics[0].path.ends_with("src/a.ts"));

    let eslint = run_check("eslint", &ws, &ws.join("src/b.js")).unwrap();
    println!(
        "eslint: {} diagnostic(s) in {} ms",
        eslint.diagnostics.len(),
        eslint.elapsed_ms
    );
    let rules: Vec<_> = eslint
        .diagnostics
        .iter()
        .map(|d| (d.code.clone().unwrap_or_default(), d.severity))
        .collect();
    assert!(
        rules.contains(&("no-unused-vars".into(), "error")),
        "{rules:?}"
    );
    assert!(rules.contains(&("no-undef".into(), "warning")), "{rules:?}");

    let formatted = prettier(&ws, &ws.join("src/a.ts"), "const  x={a:1,b:[1,2]}\n").unwrap();
    assert_eq!(
        formatted.as_deref(),
        Some("const x = { a: 1, b: [1, 2] };\n")
    );
    // Outside a package with Prettier: None (the frontend falls back to the language server).
    let other = tempfile::tempdir().unwrap();
    std::fs::write(other.path().join("x.ts"), "").unwrap();
    assert_eq!(
        prettier(other.path(), &other.path().join("x.ts"), "x").unwrap(),
        None
    );
    println!("prettier: ok");
}

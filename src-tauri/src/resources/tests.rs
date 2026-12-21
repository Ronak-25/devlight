use std::collections::HashMap;

use super::procs::{self, Proc};
use super::*;
use crate::lsp::InstanceStatus;
use crate::terminal::TerminalInfo;

fn p(pid: u32, ppid: u32, name: &str, mb: u64) -> (u32, Proc) {
    (
        pid,
        Proc {
            pid,
            ppid,
            name: name.into(),
            footprint: mb << 20,
            cpu_ns: u64::from(pid) * 1000,
        },
    )
}

#[test]
fn groups_processes_by_owner() {
    let table: HashMap<u32, Proc> = [
        p(1, 0, "launchd", 10),
        p(100, 1, "devlite", 25),
        p(101, 1, "com.apple.WebKit.WebContent", 42),
        p(102, 1, "com.apple.WebKit.GPU", 13),
        p(103, 1, "com.apple.WebKit.WebContent", 50), // another app's
        p(110, 100, "zsh", 3),
        p(111, 110, "node", 80),
        p(112, 111, "esbuild", 20),
        p(120, 100, "zsh", 3),
        p(130, 100, "node", 300), // language server
        p(131, 130, "tsserver", 200),
        p(140, 100, "git", 5),
    ]
    .into_iter()
    .collect();
    let inputs = Inputs {
        terminals: vec![
            TerminalInfo {
                id: 1,
                pid: Some(110),
                busy: true,
            },
            TerminalInfo {
                id: 2,
                pid: Some(120),
                busy: false,
            },
        ],
        language_servers: vec![InstanceStatus {
            id: 7,
            server_id: "typescript".into(),
            root: "/work/app".into(),
            pid: 130,
            open_documents: 0,
            uptime_secs: 10,
            idle_shutdown_in_secs: Some(100),
        }],
        databases: vec![3],
    };
    let responsible = |pid: u32| match pid {
        100..=102 => Some(100),
        103 => Some(999),
        _ => None,
    };
    let r = build(100, &table, &inputs, responsible, &|_, _| Some(1.0));
    let kinds: Vec<(ResourceKind, &str)> = r
        .entries
        .iter()
        .map(|e| (e.kind, e.label.as_str()))
        .collect();
    assert_eq!(
        kinds,
        [
            (ResourceKind::App, "DevLite"),
            (ResourceKind::WebView, "WebKit WebContent"),
            (ResourceKind::WebView, "WebKit GPU"),
            (ResourceKind::Terminal, "Terminal 1"),
            (ResourceKind::Terminal, "Terminal 2"),
            (ResourceKind::LanguageServer, "typescript (app)"),
            (ResourceKind::Database, "Database connection 3"),
            (ResourceKind::Other, "Other child processes"),
        ]
    );
    let t1 = &r.entries[3];
    assert_eq!(
        t1.processes.iter().map(|p| p.pid).collect::<Vec<_>>(),
        [110, 111, 112]
    );
    assert_eq!(t1.footprint_bytes, 103 << 20);
    assert_eq!(t1.detail, "zsh → node, esbuild");
    assert!(!t1.idle && r.entries[4].idle);
    assert_eq!(r.entries[5].footprint_bytes, 500 << 20);
    assert!(r.entries[5].idle, "no open documents");
    assert_eq!(r.entries[6].processes.len(), 0);
    assert_eq!(
        r.entries[7]
            .processes
            .iter()
            .map(|p| p.pid)
            .collect::<Vec<_>>(),
        [140]
    );
    // Everything counted once: 25 + 42 + 13 + 103 + 3 + 500 + 5; not launchd, not the other app's WebKit.
    assert_eq!(r.total_footprint_bytes, 691 << 20);
    assert_eq!(r.total_cpu_percent, Some(10.0), "ten processes at 1% each");
    assert!(r.webview_attributed);
}

#[test]
fn cpu_is_unknown_on_the_first_sample() {
    let table: HashMap<u32, Proc> = [p(100, 1, "devlite", 25)].into_iter().collect();
    let inputs = Inputs {
        terminals: vec![],
        language_servers: vec![],
        databases: vec![],
    };
    let r = build(100, &table, &inputs, |_| None, &|_, _| None);
    assert_eq!(r.entries[0].cpu_percent, None);
    assert_eq!(r.total_cpu_percent, None);
    assert!(!r.webview_attributed);
}

/// Linux and Windows: the window's processes are DevLite's own children.
#[test]
fn attributes_webview_children_by_process_tree() {
    let table: HashMap<u32, Proc> = [
        p(1, 0, "systemd", 10),
        p(100, 1, "devlite", 25),
        p(101, 100, "WebKitWebProcess", 60),
        p(102, 100, "WebKitNetworkProcess", 8),
        p(103, 1, "WebKitWebProcess", 70), // another app's window
        p(200, 100, "msedgewebview2.exe", 30),
        p(201, 200, "msedgewebview2.exe", 40),
        p(110, 100, "bash", 3),
    ]
    .into_iter()
    .collect();
    let inputs = Inputs {
        terminals: vec![TerminalInfo {
            id: 1,
            pid: Some(110),
            busy: false,
        }],
        language_servers: vec![],
        databases: vec![],
    };
    let responsible = procs::responsible_by_tree(&table, 100);
    let r = build(100, &table, &inputs, responsible, &|_, _| Some(0.0));
    let labels: Vec<(ResourceKind, &str, u32)> = r
        .entries
        .iter()
        .map(|e| (e.kind, e.label.as_str(), e.processes.first().map_or(0, |p| p.pid)))
        .collect();
    assert_eq!(
        labels,
        [
            (ResourceKind::App, "DevLite", 100),
            (ResourceKind::WebView, "WebKit WebContent", 101),
            (ResourceKind::WebView, "WebKit Networking", 102),
            (ResourceKind::WebView, "WebView2", 200),
            (ResourceKind::WebView, "WebView2", 201),
            (ResourceKind::Terminal, "Terminal 1", 110),
        ]
    );
    assert!(r.webview_attributed);
    // 25 + 60 + 8 + 30 + 40 + 3: not the other app's WebKit process, nothing twice.
    assert_eq!(r.total_footprint_bytes, 166 << 20);
}

#[test]
fn names_webview_processes() {
    assert_eq!(
        procs::webview_process("com.apple.WebKit.GPU"),
        Some(("WebKit GPU".into(), "Drawing and compositing"))
    );
    assert_eq!(
        procs::webview_process("WebKitWebProcess").map(|w| w.0),
        Some("WebKit WebContent".into())
    );
    assert_eq!(
        procs::webview_process("MSEdgeWebView2.exe").map(|w| w.0),
        Some("WebView2".into())
    );
    assert_eq!(procs::webview_process("zsh"), None);
    assert_eq!(procs::webview_process("WebKitWebProces"), None, "a cut comm is not guessed");
}

#[test]
fn parses_linux_proc_files() {
    use procs::linux_parse::{argv0_name, kb_field, stat};
    // A name with spaces and parentheses; utime 1500 and stime 250 ticks.
    let line = "4242 (Web (Content) x) S 4000 4242 4242 0 -1 4194560 100 0 0 0 1500 250 0 0 20 0 12 0 9000 1000 200";
    assert_eq!(stat(line), Some(("Web (Content) x".into(), 4000, 1750)));
    assert_eq!(stat("garbage"), None);
    let rollup = "55d0-7ffd ---p 00000000 00:00 0 [rollup]\nRss:   120000 kB\nPss:    80964 kB\nPss_Anon: 70000 kB\n";
    assert_eq!(kb_field(rollup, "Pss"), Some(80964 * 1024));
    assert_eq!(kb_field(rollup, "Pss_Dirty"), None);
    assert_eq!(kb_field("RssAnon:\t  2048 kB\n", "RssAnon"), Some(2048 * 1024));
    assert_eq!(
        argv0_name(b"/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/WebKitWebProcess\x0013\x0042"),
        Some("WebKitWebProcess".into())
    );
    assert_eq!(argv0_name(b""), None);
}

#[test]
fn drops_parent_links_to_reused_pids() {
    let mut list = vec![
        p(10, 1, "app", 1).1,
        p(20, 10, "child", 1).1,  // started after its parent: kept
        p(30, 10, "orphan", 1).1, // started before pid 10 existed: a reused pid
        p(40, 99, "unknown", 1).1,
    ];
    let created: HashMap<u32, u64> = [(1, 0), (10, 100), (20, 150), (30, 50)].into_iter().collect();
    procs::drop_stale_parents(&mut list, &created);
    assert_eq!(list.iter().map(|p| p.ppid).collect::<Vec<_>>(), [1, 10, 0, 99]);
}

/// Real processes: this test process, and a child tree it starts.
#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
fn reads_real_processes() {
    let me = std::process::id();
    let mut child = std::process::Command::new("/bin/sh")
        .args(["-c", "sleep 30 & sleep 30; wait"])
        .spawn()
        .unwrap();
    std::thread::sleep(std::time::Duration::from_millis(300));
    let table = procs::table();
    let mine = table.get(&me).expect("own process");
    assert!(mine.footprint > 1 << 20, "{}", mine.footprint);
    assert!(mine.cpu_ns > 0);
    let tree = procs::subtree(&table, child.id());
    assert_eq!(tree.len(), 3, "sh and two sleeps: {tree:?}");
    assert!(procs::subtree(&table, me).contains(&child.id()));
    // A plain process is responsible for itself (or its launching app); the symbol exists.
    #[cfg(target_os = "macos")]
    assert!(procs::attribution_supported());
    // footprint(1) agrees with our figure within 25% (the process keeps changing a little).
    #[cfg(target_os = "macos")]
    let out = std::process::Command::new("footprint")
        .arg(me.to_string())
        .output()
        .unwrap();
    #[cfg(target_os = "macos")]
    let text = String::from_utf8_lossy(&out.stdout);
    #[cfg(target_os = "macos")]
    if let Some(cap) = text.lines().find(|l| l.contains("phys_footprint:")) {
        let num: f64 = cap.split_whitespace().nth(1).unwrap().parse().unwrap();
        let unit = cap.split_whitespace().nth(2).unwrap();
        let bytes = num
            * match unit {
                "KB" => 1024.0,
                "MB" => 1048576.0,
                "GB" => 1073741824.0,
                _ => 1.0,
            };
        let ours = procs::table().get(&me).unwrap().footprint as f64;
        assert!(
            (ours - bytes).abs() / bytes < 0.25,
            "ours {ours} vs footprint {bytes}"
        );
    }
    let sampler = Sampler::default();
    let inputs = Inputs {
        terminals: vec![],
        language_servers: vec![],
        databases: vec![],
    };
    assert_eq!(sampler.report(&inputs).entries[0].cpu_percent, None);
    std::thread::sleep(std::time::Duration::from_millis(200));
    let second = sampler.report(&inputs);
    assert!(second.entries[0].cpu_percent.is_some());
    assert!(second
        .entries
        .iter()
        .any(|e| e.kind == ResourceKind::Other && e.processes.iter().any(|p| p.pid == child.id())));
    let _ = child.kill();
    let _ = std::process::Command::new("pkill")
        .args(["-P", &child.id().to_string()])
        .status();
    let _ = child.wait();
}

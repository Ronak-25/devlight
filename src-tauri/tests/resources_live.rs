//! Resources panel accuracy against a running DevLite (ignored by default; macOS):
//!   open -n -a src-tauri/target/release/bundle/macos/DevLite.app
//!   cargo test --test resources_live -- --ignored --nocapture
#![cfg(target_os = "macos")]
use std::process::Command;

use devlite_lib::resources::{build, procs, Inputs, ResourceKind};

fn footprint_bytes(pid: u32) -> Option<f64> {
    let out = Command::new("footprint")
        .arg(pid.to_string())
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    let line = text
        .lines()
        .find(|l| l.contains("phys_footprint:"))?
        .to_owned();
    let mut parts = line.split_whitespace().skip(1);
    let n: f64 = parts.next()?.parse().ok()?;
    Some(
        n * match parts.next()? {
            "KB" => 1024.0,
            "MB" => 1048576.0,
            "GB" => 1073741824.0,
            _ => 1.0,
        },
    )
}

#[test]
#[ignore]
fn panel_figures_match_footprint_for_a_running_devlite() {
    let table = procs::table();
    let app = table
        .values()
        .find(|p| p.name == "devlite")
        .map(|p| p.pid)
        .expect("start DevLite first");
    let inputs = Inputs {
        terminals: vec![],
        language_servers: vec![],
        databases: vec![],
    };
    let r = build(app, &table, &inputs, procs::responsible_pid, &|_, _| None);
    let webkit: Vec<_> = r
        .entries
        .iter()
        .filter(|e| e.kind == ResourceKind::WebView)
        .collect();
    println!(
        "{} WebKit processes attributed: {:?}",
        webkit.len(),
        webkit.iter().map(|e| &e.label).collect::<Vec<_>>()
    );
    assert!(webkit.len() >= 2, "WebContent and GPU at least");
    for e in &r.entries {
        for p in &e.processes {
            let theirs = footprint_bytes(p.pid).expect("footprint");
            let ours = p.footprint_bytes as f64;
            println!(
                "{:<28} pid {:>6}  ours {:>7.1} MB  footprint {:>7.1} MB",
                e.label,
                p.pid,
                ours / 1048576.0,
                theirs / 1048576.0
            );
            assert!(
                (ours - theirs).abs() <= theirs * 0.1 + 1048576.0,
                "{} differs",
                e.label
            );
        }
    }
    println!("total {:.1} MB", r.total_footprint_bytes as f64 / 1048576.0);
}

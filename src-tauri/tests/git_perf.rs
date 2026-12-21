//! Status timing on a large generated repository (ignored by default):
//!   cargo test --release --test git_perf -- --ignored --nocapture
use std::path::Path;
use std::process::Command;
use std::time::Instant;

use devlite_lib::git::{self, Git};

fn sh(dir: &Path, args: &[&str]) {
    let out = Command::new("git")
        .args(args)
        .current_dir(dir)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
}

fn median(mut v: Vec<u128>) -> u128 {
    v.sort_unstable();
    v[v.len() / 2]
}

#[test]
#[ignore]
fn status_on_50k_files() {
    let tmp = tempfile::tempdir().unwrap();
    let root = dunce::canonicalize(tmp.path()).unwrap();
    for d in 0..500 {
        let dir = root.join(format!("src/mod{d:03}"));
        std::fs::create_dir_all(&dir).unwrap();
        for f in 0..100 {
            std::fs::write(
                dir.join(format!("file{f:03}.ts")),
                format!("export const v{d}_{f} = {f};\n"),
            )
            .unwrap();
        }
    }
    sh(&root, &["init", "-q", "-b", "main"]);
    for (k, v) in [
        ("user.name", "T"),
        ("user.email", "t@example.invalid"),
        ("commit.gpgsign", "false"),
        ("core.hooksPath", ".none"),
    ] {
        sh(&root, &["config", k, v]);
    }
    let t = Instant::now();
    sh(&root, &["add", "-A"]);
    sh(&root, &["commit", "-qm", "init"]);
    println!(
        "setup: 50,000 files committed in {} ms",
        t.elapsed().as_millis()
    );

    let g = Git::find(&std::env::var("PATH").unwrap()).unwrap();
    let time = |label: &str| {
        let runs: Vec<u128> = (0..5)
            .map(|_| {
                let t = Instant::now();
                let st = git::status(&g, &root, &root).unwrap();
                std::hint::black_box(st.entries.len());
                t.elapsed().as_millis()
            })
            .collect();
        let n = git::status(&g, &root, &root).unwrap().entries.len();
        println!(
            "{label}: {n} entries, median {} ms (runs {runs:?})",
            median(runs.clone())
        );
    };
    time("clean");
    for d in 0..10 {
        for f in 0..100 {
            std::fs::write(
                root.join(format!("src/mod{d:03}/file{f:03}.ts")),
                "changed\n",
            )
            .unwrap();
        }
    }
    for i in 0..1000 {
        std::fs::write(root.join(format!("src/mod499/new{i}.ts")), "new\n").unwrap();
    }
    time("1,000 modified + 1,000 untracked");
}

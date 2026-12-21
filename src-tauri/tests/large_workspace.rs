//! Timing test on a large generated workspace. Ignored by default; run with:
//!
//!   python3 scripts/bench/make_fixture.py /tmp/devlite-50k --files 50000
//!   DEVLITE_FIXTURE=/tmp/devlite-50k cargo test --release --test large_workspace -- --ignored --nocapture

use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::time::Instant;

use devlite_lib::filesystem::index::FileIndex;
use devlite_lib::filesystem::listing::list_dir;
use devlite_lib::filesystem::search::{run, SearchEvent, SearchOptions};

fn fixture() -> PathBuf {
    PathBuf::from(std::env::var("DEVLITE_FIXTURE").expect("set DEVLITE_FIXTURE"))
}

#[test]
#[ignore]
fn large_workspace_timings() {
    let root = dunce::canonicalize(fixture()).unwrap();

    let t = Instant::now();
    let top = list_dir(&root).unwrap();
    println!("list_dir(root): {} entries in {:?}", top.len(), t.elapsed());
    assert!(top.iter().all(|e| e.name != "node_modules"));

    let t = Instant::now();
    let idx = FileIndex::build(&root);
    println!("index build: {} files in {:?}", idx.len(), t.elapsed());
    assert!(idx.len() >= 50_000 && !idx.truncated);

    for q in ["file4999", "hdl", "pkg1/mod3/file"] {
        let t = Instant::now();
        let r = idx.query(q, 50);
        println!(
            "quick_open({q:?}): {} results in {:?} (top: {:?})",
            r.len(),
            t.elapsed(),
            r.first().map(|i| &i.rel_path)
        );
    }

    let opts = SearchOptions {
        query: "handler4242(".into(),
        case_sensitive: true,
        whole_word: false,
        regex: false,
    };
    let t = Instant::now();
    let mut n = 0usize;
    let mut summary = String::new();
    run(&root, &opts, &AtomicBool::new(false), &mut |e| match e {
        SearchEvent::Matches { items } => n += items.len(),
        d @ SearchEvent::Done { .. } => summary = format!("{d:?}"),
    });
    println!(
        "search (rare literal): {n} matches in {:?} — {summary}",
        t.elapsed()
    );
    assert!(n > 0);

    let opts = SearchOptions {
        query: "TODO".into(),
        case_sensitive: true,
        whole_word: false,
        regex: false,
    };
    let t = Instant::now();
    let mut n = 0usize;
    run(&root, &opts, &AtomicBool::new(false), &mut |e| {
        if let SearchEvent::Matches { items } = e {
            n += items.len();
        }
    });
    println!(
        "search (common literal, capped): {n} matches in {:?}",
        t.elapsed()
    );
}

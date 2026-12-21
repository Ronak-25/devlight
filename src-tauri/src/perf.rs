//! Startup timing markers used by `scripts/bench`.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::Instant;

static PROCESS_START: OnceLock<Instant> = OnceLock::new();
static READY_REPORTED: AtomicBool = AtomicBool::new(false);

/// Call first thing in `main`. Time spent in the dynamic loader before `main` is not included.
pub fn mark_process_start() {
    let _ = PROCESS_START.set(Instant::now());
}

pub fn millis_since_start() -> u128 {
    PROCESS_START.get().map_or(0, |t| t.elapsed().as_millis())
}

/// `scripts/bench/measure.py workload` sets this to a JSON spec file. The frontend then runs that
/// scripted workload after first paint (`src/bench/workload.ts`). Unset in normal use.
pub const BENCH_WORKLOAD_ENV: &str = "DEVLITE_BENCH_WORKLOAD";

/// The workload spec file, when the app was started by the benchmark script.
pub fn bench_workload() -> Option<PathBuf> {
    std::env::var_os(BENCH_WORKLOAD_ENV)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

/// Returns elapsed milliseconds the first time it is called, `None` afterwards.
pub fn take_ready_marker() -> Option<u128> {
    if READY_REPORTED.swap(true, Ordering::SeqCst) {
        None
    } else {
        Some(millis_since_start())
    }
}

// Prevents an extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if devlite_lib::claude_changes::run_as_hook() {
        return;
    }
    devlite_lib::perf::mark_process_start();
    devlite_lib::run();
}

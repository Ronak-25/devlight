// Prevents an extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    devlite_lib::perf::mark_process_start();
    devlite_lib::run();
}

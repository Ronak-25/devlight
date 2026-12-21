//! Live runtime detection on this machine. Ignored by default (depends on installed tools):
//! cargo test --release --test runtimes_live -- --ignored --nocapture
use devlite_lib::runtimes::{detect_all, Status};
use devlite_lib::shell_env::login_path;
use devlite_lib::workspace::db::Database;
use std::sync::Mutex;
use std::time::Instant;

#[test]
#[ignore]
fn detect_on_this_machine() {
    let t = Instant::now();
    let login = login_path();
    println!(
        "login PATH: from_login_shell={} in {} ms",
        login.from_login_shell,
        t.elapsed().as_millis()
    );
    let db = Mutex::new(Database::open_in_memory().unwrap());
    let with_db = |f: &dyn Fn(&Database)| f(&db.lock().unwrap());
    for run in ["cold", "cached"] {
        let r = detect_all(login, with_db);
        let found = r
            .runtimes
            .iter()
            .filter(|x| x.status == Status::Found)
            .count();
        println!(
            "{run}: {found}/{} found in {} ms",
            r.runtimes.len(),
            r.elapsed_ms
        );
        if run == "cold" {
            for x in &r.runtimes {
                println!(
                    "  {:<9} {:?} {}",
                    x.id,
                    x.status,
                    x.version.as_deref().or(x.message.as_deref()).unwrap_or("")
                );
            }
        }
    }
}

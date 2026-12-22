//! DevLite native core. See docs/ARCHITECTURE.md.

pub mod commands;
#[cfg(feature = "db")]
pub mod database;
pub mod error;
pub mod filesystem;
pub mod git;
pub mod http;
pub mod lsp;
pub mod markdown;
pub mod menu;
pub mod perf;
pub mod resources;
pub mod runtimes;
pub mod shell_env;
pub mod state;
pub mod tasks;
pub mod terminal;
pub mod workspace;

use tauri::Manager;

use crate::state::AppState;
use crate::workspace::db::Database;

/// Every IPC command; database commands only with the `db` feature.
macro_rules! app_handlers {
    ($($extra:path),* $(,)?) => {
        tauri::generate_handler![
            commands::app::app_info,
            commands::app::mark_ready,
            commands::app::quit_app,
            commands::app::bench_log,
            commands::workspace::pick_workspace,
            commands::workspace::open_initial_folder,
            commands::workspace::open_recent_project,
            commands::workspace::new_window,
            commands::workspace::clone_repository,
            commands::workspace::close_workspace,
            commands::workspace::list_recent_projects,
            commands::workspace::remove_recent_project,
            commands::fs::list_dir,
            commands::fs::read_text_file,
            commands::fs::read_image_file,
            commands::fs::write_text_file,
            commands::fs::stat_path,
            commands::fs::create_file,
            commands::fs::create_dir,
            commands::fs::rename_path,
            commands::fs::delete_path,
            commands::search::quick_open,
            commands::search::search_text,
            commands::search::cancel_search,
            commands::settings::kv_get,
            commands::settings::kv_set,
            commands::http::http_send,
            commands::http::http_cancel,
            commands::http::http_pick_file,
            commands::git::git_status,
            commands::git::git_stage,
            commands::git::git_unstage,
            commands::git::git_discard,
            commands::git::git_stash,
            commands::git::git_stash_pop,
            commands::git::git_stash_count,
            commands::git::git_undo_last_commit,
            commands::git::git_commit,
            commands::git::git_push,
            commands::git::git_pull,
            commands::git::git_fetch,
            commands::git::git_branches,
            commands::git::git_checkout,
            commands::git::git_create_branch,
            commands::git::git_tags,
            commands::git::git_diff,
            commands::git::git_log,
            commands::git::git_commit_details,
            commands::lsp::lsp_resolve,
            commands::lsp::lsp_start,
            commands::lsp::lsp_send,
            commands::lsp::lsp_doc_opened,
            commands::lsp::lsp_doc_closed,
            commands::lsp::lsp_status,
            commands::lsp::lsp_stop,
            commands::checks::check_run,
            commands::checks::format_prettier,
            commands::markdown::markdown_render,
            commands::markdown::open_external,
            commands::terminal::terminal_create,
            commands::terminal::terminal_write,
            commands::terminal::terminal_resize,
            commands::terminal::terminal_busy,
            commands::terminal::terminal_close,
            commands::terminal::runtime_list,
            commands::terminal::task_list,
            commands::terminal::task_run,
            commands::resources::resources_snapshot,
            $($extra,)*
        ]
    };
}

#[cfg(feature = "db")]
fn handlers() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    app_handlers![
        commands::database::db_list,
        commands::database::db_save,
        commands::database::db_delete,
        commands::database::db_pick_sqlite_file,
        commands::database::db_test,
        commands::database::db_connect,
        commands::database::db_disconnect,
        commands::database::db_query,
        commands::database::db_cancel,
        commands::database::db_tools,
    ]
}

#[cfg(not(feature = "db"))]
fn handlers() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    app_handlers![]
}

pub fn run() {
    let default_level = if cfg!(debug_assertions) {
        "info"
    } else {
        "warn"
    };
    env_logger::Builder::from_env(env_logger::Env::default().default_filter_or(default_level))
        .init();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let db = Database::open(&data_dir.join("devlite.db"))?;
            let state = AppState::new(db);
            // `devlite <folder>`: the user chose this folder by launching the app with it.
            if let Some(arg) = std::env::args_os()
                .skip(1)
                .find(|a| !a.to_string_lossy().starts_with('-'))
            {
                let path = std::path::PathBuf::from(arg);
                if path.is_dir() {
                    *state::lock(&state.workspace("main").initial_folder)? = Some(path);
                }
            }
            app.manage(state);
            menu::install(app)?;
            Ok(())
        })
        .invoke_handler(handlers())
        .build(tauri::generate_context!())
        .expect("failed to start DevLite")
        .run(|app, event| match event {
            // A closed window's project goes with it: its terminals and language servers stop.
            tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::Destroyed,
                ..
            } => {
                if let Some(ws) = app
                    .try_state::<AppState>()
                    .and_then(|s| s.remove_workspace(&label))
                {
                    std::thread::spawn(move || {
                        if let Err(e) = ws.close() {
                            log::warn!("closing the project of {label}: {e}");
                        }
                    });
                }
            }
            tauri::RunEvent::Exit => {
                // Hang up every terminal so no shell or job outlives the app.
                if let Some(state) = app.try_state::<AppState>() {
                    let all = state.workspaces();
                    std::thread::scope(|s| {
                        for (_, ws) in &all {
                            s.spawn(|| ws.terminals.close_all());
                            s.spawn(|| ws.lsp.stop_all());
                        }
                        #[cfg(feature = "db")]
                        s.spawn(|| tauri::async_runtime::block_on(state.databases.close_all()));
                    });
                }
            }
            _ => {}
        });
}

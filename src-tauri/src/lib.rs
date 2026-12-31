//! DevLite native core. See docs/ARCHITECTURE.md.

#[cfg(feature = "ai")]
pub mod ai;
pub mod claude_changes;
pub mod claude_code;
pub mod commands;
#[cfg(feature = "db")]
pub mod database;
pub mod debug;
pub mod editorconfig;
pub mod error;
pub mod excel;
pub mod filesystem;
pub mod git;
pub mod github;
pub mod http;
pub mod images;
pub mod lsp;
pub mod markdown;
pub mod menu;
pub mod notify;
pub mod opened;
pub mod perf;
pub mod ports;
pub mod proc;
pub mod resources;
pub mod runtimes;
pub mod selfupdate;
pub mod share;
pub mod shell_env;
pub mod state;
pub mod tasks;
pub mod terminal;
pub mod testing;
pub mod workspace;

use tauri::Manager;

use crate::state::AppState;
use crate::workspace::db::Database;

/// Every IPC command; database commands only with the `db` feature.
macro_rules! app_handlers {
    ($($extra:path),* $(,)?) => {
        tauri::generate_handler![
            commands::app::app_info,
            commands::update::update_check,
            commands::update::update_get,
            commands::update::update_restart,
            commands::update::app_place,
            commands::update::app_move,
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
            commands::tabs::project_tabs,
            commands::tabs::project_page_ready,
            commands::tabs::project_tab_switch,
            commands::tabs::project_tab_move,
            commands::tabs::project_tab_close,
            commands::tabs::project_show_self,
            commands::tabs::project_page_sleep,
            commands::tabs::close_check_reply,
            commands::claude_tab::claude_tab_open,
            commands::claude_tab::claude_tab_close,
            commands::claude_tab::claude_tab_reload,
            commands::claude_tab::claude_tab_open_in_browser,
            commands::claude_tab::claude_tab_cover,
            commands::claude_tab::claude_tab_hide,
            commands::fs::list_dir,
            commands::fs::read_text_file,
            commands::fs::read_image_file,
            commands::fs::excel_read,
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
            commands::git::git_repos,
            commands::git::git_operation,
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
            commands::git::git_apply_block,
            commands::git::git_base,
            commands::git::git_file_log,
            commands::git::git_commit_diff,
            commands::git::git_blame_line,
            commands::git::git_blame_file,
            commands::git::git_search_log,
            commands::git::git_account,
            commands::git::git_account_choose,
            commands::git::git_identity,
            commands::git::github_accounts,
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
            commands::tools::image_save,
            commands::tools::image_fetch,
            commands::tools::ports_list,
            commands::tools::port_stop,
            commands::tools::port_shares,
            commands::tools::port_share,
            commands::tools::port_unshare,
            commands::app::page_zoom,
            commands::tools::opened_files,
            commands::tools::cli_install,
            commands::export::save_text_as,
            commands::export::pdf_choose,
            commands::export::pdf_write,
            commands::terminal::terminal_create,
            commands::terminal::terminal_write,
            commands::terminal::terminal_resize,
            commands::terminal::terminal_busy,
            commands::terminal::terminal_history,
            commands::fs::reveal_path,
            commands::terminal::terminal_find_file,
            commands::terminal::terminal_close,
            commands::terminal::runtime_list,
            commands::terminal::task_list,
            commands::terminal::task_run,
            commands::resources::resources_snapshot,
            commands::dev::history_list,
            commands::dev::history_read,
            commands::dev::draft_set,
            commands::dev::draft_list,
            commands::dev::editor_rules,
            commands::dev::test_run,
            commands::dev::test_stop,
            commands::dev::debug_start,
            commands::dev::debug_send,
            commands::dev::debug_stop,
            commands::dev::debug_build,
            commands::dev::github_list,
            commands::dev::github_create,
            commands::dev::github_checkout,
            commands::dev::claude_code_info,
            commands::dev::claude_code_start,
            commands::dev::claude_changes_list,
            commands::dev::claude_changes_before,
            commands::dev::claude_changes_settle,
            commands::dev::notify_user,
            commands::terminal::terminal_watch,
            $($extra,)*
        ]
    };
}

#[cfg(all(feature = "db", feature = "ai"))]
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
        commands::ai::ai_status,
        commands::ai::ai_set_key,
        commands::ai::ai_clear_key,
        commands::ai::ai_chat,
        commands::ai::ai_edit,
        commands::ai::ai_complete,
        commands::ai::ai_commit_message,
        commands::ai::ai_cancel,
        commands::ai::ai_decide,
    ]
}

#[cfg(all(feature = "db", not(feature = "ai")))]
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
            // `devlite <path>`, or what the Finder started the app with: chosen by the user there.
            let mut given = opened::early();
            given.extend(
                std::env::args_os()
                    .skip(1)
                    .find(|a| !a.to_string_lossy().starts_with('-'))
                    .map(std::path::PathBuf::from)
                    .filter(|p| p.exists()),
            );
            let cli = given.first().and_then(|p| opened::first(&state, p).ok());
            // The project tabs of last time come back (only the active one loads now).
            if let Err(e) = commands::tabs::restore_session(&state, cli.clone()) {
                log::warn!("could not restore the project tabs: {e}");
                if let Some(path) = cli {
                    *state::lock(&state.workspace("main").initial_folder)? = Some(path);
                }
            }
            app.manage(state);
            menu::install(app)?;
            opened::received(app.handle(), given.split_off(given.len().min(1)));
            Ok(())
        })
        .on_window_event(|window, event| match event {
            // The close button: every project tab of the window settles its unsaved work first.
            tauri::WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                commands::tabs::start_window_close(window.app_handle(), window.label());
            }
            // The Claude tab (a webview of fixed size) follows the window's size.
            tauri::WindowEvent::Resized(_) | tauri::WindowEvent::ScaleFactorChanged { .. } => {
                commands::claude_tab::on_resized(window.app_handle(), window.label());
            }
            _ => {}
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
                if let Some(state) = app.try_state::<AppState>() {
                    commands::tabs::on_window_destroyed(&state, &label);
                }
            }
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Opened { urls } => {
                opened::received(app, urls.iter().filter_map(|u| u.to_file_path().ok()).collect());
            }
            tauri::RunEvent::Exit => {
                // Hang up every terminal so no shell or job outlives the app.
                if let Some(state) = app.try_state::<AppState>() {
                    let all = state.workspaces();
                    std::thread::scope(|s| {
                        for (_, ws) in &all {
                            s.spawn(|| ws.terminals.close_all());
                            s.spawn(|| ws.lsp.stop_all());
                            ws.debug.stop();
                            ws.stop_run();
                        }
                        #[cfg(feature = "db")]
                        s.spawn(|| tauri::async_runtime::block_on(state.databases.close_all()));
                    });
                }
                share::stop_all();
                commands::update::finish();
            }
            _ => {}
        });
}

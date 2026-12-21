//! Database commands (Phase 8, feature `db`). Every network connection starts from a user
//! action in the Database panel; queries run only when the user presses Run.
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::database::secrets::{account, Keychain, SecretStore, SERVICE};
use crate::database::{
    mongo, ConnectInfo, ConnectionConfig, DbKind, DbManager, Limits, QueryOutput, SavedConnection,
};
use crate::error::{AppError, AppResult};
use crate::state::{AppState, Workspace, Ws};

const MAX_SCRIPT_BYTES: usize = 4 * 1024 * 1024;
const MAX_PASSWORD_CHARS: usize = 1024;
const DEFAULT_TIMEOUT_SECS: u32 = 300;

/// What to do with the stored password when saving or testing.
#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PasswordChange {
    Keep,
    Clear,
    Set { value: String },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbListing {
    pub connections: Vec<SavedConnection>,
    pub connected: Vec<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbTools {
    pub mongosh: Option<String>,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

fn load(state: &AppState, id: i64) -> AppResult<ConnectionConfig> {
    let json = state
        .db()?
        .db_connection(id)?
        .ok_or_else(|| AppError::NotFound(format!("connection {id}")))?;
    serde_json::from_str(&json).map_err(AppError::internal)
}

/// Keychain calls can block (an OS prompt), so they never run on the async runtime threads.
async fn secret_get(id: i64) -> AppResult<Option<String>> {
    tauri::async_runtime::spawn_blocking(move || Keychain::new(SERVICE).get(&account(id)))
        .await
        .map_err(AppError::internal)?
}

async fn secret_set(id: i64, value: String) -> AppResult<()> {
    tauri::async_runtime::spawn_blocking(move || Keychain::new(SERVICE).set(&account(id), &value))
        .await
        .map_err(AppError::internal)?
}

async fn secret_delete(id: i64) -> AppResult<()> {
    tauri::async_runtime::spawn_blocking(move || Keychain::new(SERVICE).delete(&account(id)))
        .await
        .map_err(AppError::internal)?
}

fn check_password(p: &PasswordChange) -> AppResult<()> {
    if let PasswordChange::Set { value } = p {
        if value.chars().count() > MAX_PASSWORD_CHARS || value.contains('\0') {
            return Err(AppError::Unsupported(
                "Password is too long or contains NUL".into(),
            ));
        }
    }
    Ok(())
}

/// A SQLite file is opened only if the user picked it in the native dialog, it lies inside the
/// open workspace, or it is the file an existing saved connection already uses.
pub fn authorize_sqlite(
    manager: &DbManager,
    workspace_contains: impl Fn(&Path) -> bool,
    previous: Option<&ConnectionConfig>,
    cfg: &mut ConnectionConfig,
) -> AppResult<()> {
    if cfg.kind != DbKind::Sqlite {
        cfg.path.clear();
        return Ok(());
    }
    let requested = PathBuf::from(&cfg.path);
    let canonical =
        dunce::canonicalize(&requested).map_err(|_| AppError::NotFound(cfg.path.clone()))?;
    if !canonical.is_file() {
        return Err(AppError::InvalidPath("not a file".into()));
    }
    let unchanged =
        previous.is_some_and(|p| p.kind == DbKind::Sqlite && Path::new(&p.path) == canonical);
    if !(unchanged || manager.was_picked(&canonical) || workspace_contains(&canonical)) {
        return Err(AppError::PathOutsideWorkspace);
    }
    cfg.path = canonical.to_string_lossy().into_owned();
    Ok(())
}

fn workspace_check(state: &Workspace) -> impl Fn(&Path) -> bool + '_ {
    move |p: &Path| state.roots().is_ok_and(|r| r.contains_lexically(p))
}

#[tauri::command]
pub async fn db_list(state: State<'_, AppState>) -> AppResult<DbListing> {
    let rows = state.db()?.db_connections()?;
    let connections = rows
        .into_iter()
        .filter_map(|(id, json)| {
            serde_json::from_str::<ConnectionConfig>(&json)
                .ok()
                .map(|config| SavedConnection { id, config })
        })
        .collect();
    Ok(DbListing {
        connections,
        connected: state.databases.connected_ids().await,
    })
}

#[tauri::command]
pub async fn db_save(
    state: State<'_, AppState>,
    ws: Ws,
    id: Option<i64>,
    mut config: ConnectionConfig,
    password: PasswordChange,
) -> AppResult<SavedConnection> {
    config.validate()?;
    check_password(&password)?;
    let previous = id.map(|id| load(&state, id)).transpose()?;
    authorize_sqlite(
        &state.databases,
        workspace_check(&ws),
        previous.as_ref(),
        &mut config,
    )?;
    if config.kind == DbKind::Sqlite
        && !matches!(password, PasswordChange::Keep | PasswordChange::Clear)
    {
        return Err(AppError::Unsupported(
            "SQLite files have no password".into(),
        ));
    }
    config.has_password = match &password {
        PasswordChange::Set { .. } => true,
        PasswordChange::Clear => false,
        PasswordChange::Keep => {
            previous.as_ref().is_some_and(|p| p.has_password) && config.kind != DbKind::Sqlite
        }
    };
    let json = serde_json::to_string(&config).map_err(AppError::internal)?;
    let id = match id {
        Some(id) => {
            state.db()?.db_connection_update(id, &json)?;
            // The settings changed: the next query reconnects with them.
            state.databases.disconnect(id).await;
            id
        }
        None => state.db()?.db_connection_insert(&json, now_ms())?,
    };
    match password {
        PasswordChange::Set { value } => secret_set(id, value).await?,
        PasswordChange::Clear => secret_delete(id).await?,
        PasswordChange::Keep if !config.has_password => secret_delete(id).await?,
        PasswordChange::Keep => {}
    }
    Ok(SavedConnection { id, config })
}

#[tauri::command]
pub async fn db_delete(state: State<'_, AppState>, id: i64) -> AppResult<()> {
    state.databases.disconnect(id).await;
    secret_delete(id).await?;
    state.db()?.db_connection_delete(id)
}

/// Native file picker for SQLite databases; the chosen file becomes openable.
#[tauri::command]
pub async fn db_pick_sqlite_file(
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<Option<String>> {
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Choose a SQLite database")
            .add_filter(
                "SQLite database",
                &["sqlite", "sqlite3", "db", "db3", "s3db", "sl3"],
            )
            .add_filter("All files", &["*"])
            .blocking_pick_file()
    })
    .await
    .map_err(AppError::internal)?;
    let Some(file) = picked else { return Ok(None) };
    let path = file
        .into_path()
        .map_err(|e| AppError::InvalidPath(e.to_string()))?;
    let canonical = dunce::canonicalize(&path)?;
    state.databases.allow_picked_file(canonical.clone());
    Ok(Some(canonical.to_string_lossy().into_owned()))
}

async fn password_for(
    id: Option<i64>,
    previous: Option<&ConnectionConfig>,
    change: PasswordChange,
) -> AppResult<Option<String>> {
    Ok(match change {
        PasswordChange::Set { value } => Some(value),
        PasswordChange::Clear => None,
        PasswordChange::Keep => match (id, previous) {
            (Some(id), Some(p)) if p.has_password => secret_get(id).await?,
            _ => None,
        },
    })
}

/// Connects with the form's values, then disconnects. Nothing is saved.
#[tauri::command]
pub async fn db_test(
    state: State<'_, AppState>,
    ws: Ws,
    id: Option<i64>,
    mut config: ConnectionConfig,
    password: PasswordChange,
) -> AppResult<ConnectInfo> {
    config.validate()?;
    check_password(&password)?;
    let previous = id.map(|id| load(&state, id)).transpose()?;
    authorize_sqlite(
        &state.databases,
        workspace_check(&ws),
        previous.as_ref(),
        &mut config,
    )?;
    let password = password_for(id, previous.as_ref(), password).await?;
    DbManager::test(&config, password.as_deref()).await
}

#[tauri::command]
pub async fn db_connect(state: State<'_, AppState>, id: i64) -> AppResult<ConnectInfo> {
    let config = load(&state, id)?;
    let password = if config.has_password {
        secret_get(id).await?
    } else {
        None
    };
    if config.has_password && password.is_none() {
        return Err(AppError::NotFound(
            "the saved password is missing from the keychain; edit the connection".into(),
        ));
    }
    state
        .databases
        .connect(id, &config, password.as_deref())
        .await
}

#[tauri::command]
pub async fn db_disconnect(state: State<'_, AppState>, id: i64) -> AppResult<()> {
    state.databases.disconnect(id).await;
    Ok(())
}

#[tauri::command]
pub async fn db_query(
    state: State<'_, AppState>,
    id: i64,
    script: String,
    max_rows: Option<u32>,
    timeout_secs: Option<u32>,
) -> AppResult<QueryOutput> {
    if script.trim().is_empty() {
        return Err(AppError::Unsupported("Nothing to run".into()));
    }
    if script.len() > MAX_SCRIPT_BYTES {
        return Err(AppError::Unsupported(
            "The script is larger than 4 MB".into(),
        ));
    }
    let limits = Limits::with_rows(max_rows.map_or(1000, |n| n as usize));
    let timeout = Duration::from_secs(u64::from(
        timeout_secs
            .unwrap_or(DEFAULT_TIMEOUT_SECS)
            .clamp(1, 24 * 3600),
    ));
    state.databases.run(id, &script, limits, timeout).await
}

#[tauri::command]
pub async fn db_cancel(state: State<'_, AppState>, id: i64) -> AppResult<bool> {
    Ok(state.databases.cancel(id).await)
}

#[tauri::command]
pub async fn db_tools() -> AppResult<DbTools> {
    let mongosh = tauri::async_runtime::spawn_blocking(mongo::find_mongosh)
        .await
        .map_err(AppError::internal)?;
    Ok(DbTools {
        mongosh: mongosh.map(|p| p.to_string_lossy().into_owned()),
    })
}

use tauri::State;

use crate::error::{AppError, AppResult};
use crate::state::AppState;

const MAX_VALUE_BYTES: usize = 256 * 1024;
/// The API tool's collections and history (`api.*`) and Claude chats (`ai.*`) may be larger.
const MAX_API_VALUE_BYTES: usize = 4 * 1024 * 1024;

/// Only namespaced keys such as `settings.editor` or `session.layout` are accepted.
fn validate_key(key: &str) -> AppResult<()> {
    let (ns, rest) = key
        .split_once('.')
        .ok_or_else(|| AppError::InvalidPath("invalid key".into()))?;
    let ok = matches!(ns, "settings" | "session" | "api" | "ai")
        && !rest.is_empty()
        && key.len() <= 128
        && rest
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
    if ok {
        Ok(())
    } else {
        Err(AppError::InvalidPath("invalid key".into()))
    }
}

#[tauri::command]
pub async fn kv_get(key: String, state: State<'_, AppState>) -> AppResult<Option<String>> {
    validate_key(&key)?;
    state.db()?.kv_get(&key)
}

#[tauri::command]
pub async fn kv_set(key: String, value: String, state: State<'_, AppState>) -> AppResult<()> {
    validate_key(&key)?;
    let limit = if key.starts_with("api.") || key.starts_with("ai.") {
        MAX_API_VALUE_BYTES
    } else {
        MAX_VALUE_BYTES
    };
    if value.len() > limit {
        return Err(AppError::Unsupported("value too large".into()));
    }
    serde_json::from_str::<serde_json::Value>(&value)
        .map_err(|_| AppError::Unsupported("value must be JSON".into()))?;
    state.db()?.kv_set(&key, &value)
}

#[cfg(test)]
mod tests {
    use super::validate_key;

    #[test]
    fn key_validation() {
        assert!(validate_key("settings.editor").is_ok());
        assert!(validate_key("session.layout.v1").is_ok());
        assert!(validate_key("api.collections").is_ok());
        assert!(validate_key("ai.chats.abc-123").is_ok());
        for bad in [
            "editor",
            "other.x",
            "settings.",
            "settings.a b",
            "settings./x",
        ] {
            assert!(validate_key(bad).is_err(), "{bad}");
        }
    }
}

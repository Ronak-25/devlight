use tauri::State;

use crate::error::{AppError, AppResult};
use crate::state::AppState;

const MAX_VALUE_BYTES: usize = 256 * 1024;

/// Only namespaced keys such as `settings.editor` or `session.layout` are accepted.
fn validate_key(key: &str) -> AppResult<()> {
    let (ns, rest) = key
        .split_once('.')
        .ok_or_else(|| AppError::InvalidPath("invalid key".into()))?;
    let ok = matches!(ns, "settings" | "session")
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
    if value.len() > MAX_VALUE_BYTES {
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

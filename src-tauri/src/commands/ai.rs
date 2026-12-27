//! Claude AI commands. Nothing is set up until the first request.

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::State;

use super::blocking;
use crate::ai::client::{self, Credential, KEY_ACCOUNT};
use crate::ai::run::{self, AiEvent, ChatRequest, CompleteRequest, EditRequest};
use crate::ai::MODELS;
use crate::database::secrets::{Keychain, SecretStore, SERVICE};
use crate::error::AppResult;
use crate::state::{AppState, Ws};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiStatus {
    pub credential: Credential,
    pub models: Vec<&'static str>,
}

async fn status() -> AppResult<AiStatus> {
    let credential = blocking(|| client::credential(&Keychain::new(SERVICE))).await?;
    Ok(AiStatus {
        credential,
        models: MODELS.to_vec(),
    })
}

/// Which credential Claude would use, and the models on offer. Never returns the key.
#[tauri::command]
pub async fn ai_status() -> AppResult<AiStatus> {
    status().await
}

/// Saves the user's API key in the OS credential store.
#[tauri::command]
pub async fn ai_set_key(key: String, state: State<'_, AppState>) -> AppResult<AiStatus> {
    let key = client::validate_key(&key)?;
    blocking(move || Keychain::new(SERVICE).set(KEY_ACCOUNT, &key)).await?;
    state.ai.set_client(None);
    status().await
}

/// Removes the saved API key.
#[tauri::command]
pub async fn ai_clear_key(state: State<'_, AppState>) -> AppResult<AiStatus> {
    blocking(|| Keychain::new(SERVICE).delete(KEY_ACCOUNT)).await?;
    state.ai.set_client(None);
    status().await
}

async fn claude(state: &AppState) -> AppResult<anthropic::Client> {
    if let Some(c) = state.ai.cached_client() {
        return Ok(c);
    }
    let c = blocking(|| client::build(&Keychain::new(SERVICE))).await?;
    state.ai.set_client(Some(c.clone()));
    Ok(c)
}

/// A chat message in Ask or Agent mode. The answer streams over `on_event`; the command
/// returns when Claude has finished, was stopped, or failed.
#[tauri::command]
pub async fn ai_chat(
    request: ChatRequest,
    on_event: Channel<AiEvent>,
    ws: Ws,
    state: State<'_, AppState>,
) -> AppResult<()> {
    let c = claude(&state).await?;
    let root = ws.root();
    let guard = state.ai.start(&request.id)?;
    let ai = &state.ai;
    let id = request.id.clone();
    let emit = move |event: AiEvent| {
        if on_event.send(event).is_err() {
            ai.cancel(&id); // the page went away
        }
    };
    run::chat(&c, &request, root, &guard, &emit).await
}

/// ⌘K: the code that replaces the selection, streamed over `on_event` as it is written.
/// `None` when stopped.
#[tauri::command]
pub async fn ai_edit(
    request: EditRequest,
    on_event: Channel<AiEvent>,
    state: State<'_, AppState>,
) -> AppResult<Option<String>> {
    let c = claude(&state).await?;
    let guard = state.ai.start(&request.id)?;
    let emit = move |event: AiEvent| {
        let _ = on_event.send(event);
    };
    run::edit(&c, &request, &guard, &emit).await
}

/// Autocomplete at the cursor. `None` when stopped or when nothing fits.
#[tauri::command]
pub async fn ai_complete(
    request: CompleteRequest,
    state: State<'_, AppState>,
) -> AppResult<Option<String>> {
    let c = claude(&state).await?;
    let guard = state.ai.start(&request.id)?;
    run::complete(&c, &request, &guard).await
}

/// A commit message for what would be committed now: the staged changes, or all of them when
/// nothing is staged. `None` when stopped.
#[tauri::command]
pub async fn ai_commit_message(id: String, model: String, repo: Option<String>, ws: Ws, state: State<'_, AppState>) -> AppResult<Option<String>> {
    let (recent, changes) = blocking(move || super::git::changes_for_message(&ws, repo.as_deref())).await?;
    let c = claude(&state).await?;
    let guard = state.ai.start(&id)?;
    run::commit_message(&c, &model, &recent, &changes, &guard).await
}

/// Stops a request. Unknown ids are ignored (it may have just finished).
#[tauri::command]
pub async fn ai_cancel(id: String, state: State<'_, AppState>) -> AppResult<()> {
    state.ai.cancel(&id);
    Ok(())
}

/// The user's answer to an edit or command Claude proposed.
#[tauri::command]
pub async fn ai_decide(
    id: String,
    tool_id: String,
    approved: bool,
    state: State<'_, AppState>,
) -> AppResult<()> {
    state.ai.decide(&id, &tool_id, approved)
}

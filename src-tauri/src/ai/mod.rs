//! Claude AI: chat, inline edit (⌘K), agent mode and autocomplete, through the Claude API.
//!
//! Every request runs here, in Rust: the API key stays in the OS credential store and never
//! reaches the WebView, and the WebView's content security policy allows no outside connections.

pub mod client;
pub mod prompts;
pub mod run;
pub mod tools;
#[cfg(test)]
mod tests;

use std::collections::HashMap;
use std::sync::Mutex;

use tokio::sync::{oneshot, watch};

use crate::error::{AppError, AppResult};

/// The models DevLite offers, the default first.
pub const MODELS: [&str; 3] = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"];

/// One of [`MODELS`], or an error.
pub fn check_model(model: &str) -> AppResult<&'static str> {
    MODELS
        .iter()
        .find(|m| **m == model)
        .copied()
        .ok_or_else(|| AppError::Ai(format!("Unknown model: {model}")))
}

/// Whether the API can answer with another model when this one declines a request.
/// Claude Haiku 5.5 has no server-side fallback.
pub fn has_server_fallback(model: &str) -> bool {
    model != "claude-haiku-5-5"
}

/// The requests in flight, so they can be stopped and their tool calls approved.
#[derive(Default)]
pub struct AiManager {
    /// Built once per credential; cleared when the API key changes.
    client: Mutex<Option<anthropic::Client>>,
    runs: Mutex<HashMap<String, RunCtl>>,
}

struct RunCtl {
    cancel: watch::Sender<bool>,
    /// Tool calls waiting for the user, by tool-use id.
    approvals: HashMap<String, oneshot::Sender<bool>>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl AiManager {
    pub fn cached_client(&self) -> Option<anthropic::Client> {
        lock(&self.client).clone()
    }

    pub fn set_client(&self, client: Option<anthropic::Client>) {
        *lock(&self.client) = client;
    }

    /// Registers request `id`. The request stops when [`cancel`](Self::cancel) is called or the
    /// returned guard is dropped.
    pub fn start(&self, id: &str) -> AppResult<RunGuard<'_>> {
        let (tx, rx) = watch::channel(false);
        let mut runs = lock(&self.runs);
        if runs.contains_key(id) {
            return Err(AppError::Ai("This request is already running.".into()));
        }
        runs.insert(
            id.to_owned(),
            RunCtl {
                cancel: tx,
                approvals: HashMap::new(),
            },
        );
        Ok(RunGuard {
            mgr: self,
            id: id.to_owned(),
            cancel: rx,
        })
    }

    /// Stops request `id`; tool calls waiting for approval are declined. Unknown ids are ignored.
    pub fn cancel(&self, id: &str) {
        if let Some(run) = lock(&self.runs).get_mut(id) {
            let _ = run.cancel.send(true);
            run.approvals.clear();
        }
    }

    /// The user's answer to tool call `tool_id` of request `id`.
    pub fn decide(&self, id: &str, tool_id: &str, approved: bool) -> AppResult<()> {
        let sender = lock(&self.runs)
            .get_mut(id)
            .and_then(|run| run.approvals.remove(tool_id))
            .ok_or_else(|| AppError::Ai("This request is no longer waiting for an answer.".into()))?;
        let _ = sender.send(approved);
        Ok(())
    }

    pub fn running(&self) -> usize {
        lock(&self.runs).len()
    }
}

/// A running request. Dropping it forgets the request.
pub struct RunGuard<'a> {
    mgr: &'a AiManager,
    id: String,
    pub cancel: watch::Receiver<bool>,
}

impl RunGuard<'_> {
    /// Waits for the user's answer to tool call `tool_id`: `false` if declined or stopped.
    pub fn approval(&self, tool_id: &str) -> oneshot::Receiver<bool> {
        let (tx, rx) = oneshot::channel();
        if let Some(run) = lock(&self.mgr.runs).get_mut(&self.id) {
            run.approvals.insert(tool_id.to_owned(), tx);
        }
        rx
    }

    pub fn is_cancelled(&self) -> bool {
        *self.cancel.borrow()
    }
}

impl Drop for RunGuard<'_> {
    fn drop(&mut self) {
        lock(&self.mgr.runs).remove(&self.id);
    }
}

/// Resolves when `cancel` becomes true (or its sender goes away).
pub async fn cancelled(cancel: &mut watch::Receiver<bool>) {
    let _ = cancel.wait_for(|c| *c).await;
}

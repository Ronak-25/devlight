//! Credentials for the Claude API, and the client built from them.
//!
//! In order: an API key the user saved in DevLite (kept in the OS credential store), then the
//! SDK's own sources: `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN`, then the sign-in made with
//! `ant auth login`. The key is never logged and never sent to the WebView.

use anthropic::Client;
use serde::Serialize;

use crate::database::secrets::SecretStore;
use crate::error::{AppError, AppResult};

/// The credential-store account that holds the API key.
pub const KEY_ACCOUNT: &str = "anthropic-api-key";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Credential {
    /// An API key saved in DevLite.
    Key,
    /// `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` in DevLite's environment.
    Environment,
    /// A Claude Console sign-in made with `ant auth login`.
    SignIn,
    None,
}

/// Which credential DevLite would use. Blocking (the credential store may prompt).
pub fn credential(store: &dyn SecretStore) -> AppResult<Credential> {
    if store.get(KEY_ACCOUNT)?.is_some() {
        return Ok(Credential::Key);
    }
    let env = |name: &str| std::env::var(name).is_ok_and(|v| !v.trim().is_empty());
    if env("ANTHROPIC_API_KEY") || env("ANTHROPIC_AUTH_TOKEN") {
        return Ok(Credential::Environment);
    }
    let signed_in = anthropic::credentials::profiles::ConfigDir::from_env()
        .and_then(|dir| dir.active_profile())
        .is_ok();
    Ok(if signed_in {
        Credential::SignIn
    } else {
        Credential::None
    })
}

/// A key as the user pasted it, trimmed, or a plain-words error. The key itself is never part
/// of the error.
pub fn validate_key(key: &str) -> AppResult<String> {
    let key = key.trim();
    if key.is_empty() {
        return Err(AppError::Ai("Paste your Claude API key.".into()));
    }
    if !key.starts_with("sk-ant-") {
        return Err(AppError::Ai(
            "That does not look like a Claude API key; keys start with \"sk-ant-\".".into(),
        ));
    }
    if key.len() > 512 || !key.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(AppError::Ai("That API key contains characters a key cannot have.".into()));
    }
    Ok(key.to_owned())
}

/// Builds a client from the best credential. Blocking (the credential store may prompt).
pub fn build(store: &dyn SecretStore) -> AppResult<Client> {
    let client = match store.get(KEY_ACCOUNT)? {
        Some(key) => Client::new(key),
        None => Client::from_env(),
    };
    client.map_err(|e| AppError::Ai(format!("Could not set up Claude: {e}")))
}

/// A Claude API error in plain words.
pub fn describe(error: &anthropic::CallError) -> String {
    use anthropic::{ApiErrorKind as K, CallError as E};
    match error {
        E::Api(e) => match e.kind() {
            K::Authentication => {
                "Claude did not accept your credentials. Check your API key in Claude settings.".into()
            }
            K::PermissionDenied => "Your Claude account cannot use this model.".into(),
            K::PaymentRequired => {
                "Your Claude Console account is out of credit. Add credit at platform.claude.com.".into()
            }
            K::RateLimit => "Claude's rate limit was reached. Wait a moment and try again.".into(),
            K::Overloaded | K::ServiceUnavailable => {
                "Claude is busy right now. Try again in a moment.".into()
            }
            K::ContentTooLarge => "This request is too large. Attach fewer or smaller files.".into(),
            _ => format!("Claude returned an error: {e}"),
        },
        E::Timeout(_) => "Claude did not answer in time. Try again.".into(),
        E::Connection(_) => "Could not reach Claude. Check your internet connection.".into(),
        other => format!("Claude request failed: {other}"),
    }
}

/// A stream error in plain words.
pub fn describe_stream(error: &anthropic::StreamError) -> String {
    match error {
        anthropic::StreamError::Event(e) => format!("Claude stopped with an error: {e}"),
        anthropic::StreamError::Timeout(_) => "Claude stopped answering. Try again.".into(),
        anthropic::StreamError::Connection(_) => {
            "The connection to Claude was lost. Check your internet connection.".into()
        }
        other => format!("Claude's answer could not be read: {other}"),
    }
}

//! Requests to Claude: chat (Ask and Agent modes, with the tool loop), inline edit and
//! autocomplete. Answers stream to the WebView as [`AiEvent`]s.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use anthropic::types::beta::messages::{
    BetaCacheControlEphemeral, BetaContentBlock, BetaContentBlockDelta, BetaEffortLevel,
    BetaFallbacksParam, BetaMessage, BetaMessageParam, BetaMessageStreamEvent, BetaOutputConfig,
    BetaStopReason, BetaThinkingConfigAdaptive, BetaThinkingDisplayMode, BetaTool,
    BetaToolResultBlockParam, BetaToolUseBlock, MessageCreateParams,
};
use anthropic::Client;
use serde::{Deserialize, Serialize};
use tokio::sync::watch;

use super::client::{describe, describe_stream};
use super::tools::{self, EditPreview};
use super::{cancelled, check_model, has_server_fallback, prompts, RunGuard};
use crate::commands::blocking;
use crate::error::{AppError, AppResult};

/// Most replies in one agent run, so a confused run cannot go on for ever.
pub const MAX_TURNS: usize = 40;
/// Longest one message, or one attachment, may be.
const MAX_TEXT_BYTES: usize = 512 * 1024;
/// Longest a whole conversation may be.
const MAX_TOTAL_BYTES: usize = 4 * 1024 * 1024;
const MAX_ATTACHMENTS: usize = 20;
/// The editor context sent with an inline edit or a completion, each side of the cursor.
const MAX_CONTEXT_BYTES: usize = 64 * 1024;

/// What the WebView sees of a request, as it happens.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum AiEvent {
    Text {
        delta: String,
    },
    Thinking {
        delta: String,
    },
    /// The model declined and another model answers instead: what this reply showed so far is
    /// replaced.
    Fallback,
    ToolCall {
        id: String,
        name: String,
        /// One line for the user, such as "Read src/main.ts".
        summary: String,
        /// Set when the call waits for the user's approval.
        approval: Option<Approval>,
    },
    ToolResult {
        id: String,
        ok: bool,
        summary: String,
    },
    Usage {
        input_tokens: i64,
        output_tokens: i64,
        cache_read_tokens: i64,
    },
    /// The end: `endTurn`, `cancelled`, `maxTokens`, `refusal`, `turnLimit` or another reason.
    Done {
        stop: String,
    },
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Approval {
    Edit {
        path: String,
        before: Option<String>,
        after: String,
    },
    Command {
        command: String,
    },
}

impl From<EditPreview> for Approval {
    fn from(p: EditPreview) -> Self {
        Self::Edit {
            path: p.path,
            before: p.before,
            after: p.after,
        }
    }
}

pub type Emit<'a> = &'a (dyn Fn(AiEvent) + Send + Sync);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChatMode {
    Ask,
    Agent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Role {
    User,
    Assistant,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatTurn {
    pub role: Role,
    pub text: String,
}

/// A file or selection the user attached to the latest message.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    /// Such as `src/main.ts` or `src/main.ts, lines 3–9`.
    pub label: String,
    pub text: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRequest {
    pub id: String,
    pub model: String,
    pub mode: ChatMode,
    pub messages: Vec<ChatTurn>,
    #[serde(default)]
    pub attached: Vec<Attachment>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditRequest {
    pub id: String,
    pub model: String,
    /// The file, relative to the project, for Claude's context.
    pub path: String,
    pub language: String,
    pub instruction: String,
    pub before: String,
    pub selection: String,
    pub after: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompleteRequest {
    pub id: String,
    pub model: String,
    pub path: String,
    pub language: String,
    pub before: String,
    pub after: String,
}

fn too_long(what: &str) -> AppError {
    AppError::Ai(format!("{what} is too long to send to Claude."))
}

/// The conversation as API messages: empty turns dropped, turns of the same role joined, the
/// attachments put before the latest question.
pub fn conversation(req: &ChatRequest) -> AppResult<Vec<BetaMessageParam>> {
    if req.attached.len() > MAX_ATTACHMENTS {
        return Err(AppError::Ai(format!("Attach at most {MAX_ATTACHMENTS} files.")));
    }
    let mut total = 0;
    for a in &req.attached {
        if a.text.len() > MAX_TEXT_BYTES {
            return Err(too_long(&format!("\"{}\"", a.label)));
        }
        total += a.text.len();
    }
    let mut turns: Vec<(Role, String)> = Vec::new();
    for t in &req.messages {
        if t.text.len() > MAX_TEXT_BYTES {
            return Err(too_long("A message"));
        }
        total += t.text.len();
        if t.text.trim().is_empty() {
            continue;
        }
        match turns.last_mut() {
            Some((role, text)) if *role == t.role => {
                text.push_str("\n\n");
                text.push_str(&t.text);
            }
            _ => turns.push((t.role, t.text.clone())),
        }
    }
    if total > MAX_TOTAL_BYTES {
        return Err(too_long("This conversation"));
    }
    // The API wants the user to speak first and last.
    while turns.first().is_some_and(|(r, _)| *r == Role::Assistant) {
        turns.remove(0);
    }
    match turns.last_mut() {
        Some((Role::User, text)) => {
            if !req.attached.is_empty() {
                let mut with = String::new();
                for a in &req.attached {
                    with.push_str(&format!(
                        "<attached label=\"{}\">\n{}\n</attached>\n\n",
                        a.label.replace('"', "'"),
                        a.text
                    ));
                }
                with.push_str(text);
                *text = with;
            }
        }
        _ => return Err(AppError::Ai("Type a message first.".into())),
    }
    Ok(turns
        .into_iter()
        .map(|(role, text)| match role {
            Role::User => BetaMessageParam::user(text),
            Role::Assistant => BetaMessageParam::assistant(text),
        })
        .collect())
}

/// A request with DevLite's defaults: prompt caching, the given effort, and the server-side
/// refusal fallback where the model has one.
pub fn params(
    model: &str,
    max_tokens: i64,
    system: &str,
    effort: BetaEffortLevel,
    messages: Vec<BetaMessageParam>,
) -> MessageCreateParams {
    let mut p = MessageCreateParams::new(model, messages, max_tokens)
        .system(system)
        .output_config(BetaOutputConfig::new().effort(effort))
        .cache_control(BetaCacheControlEphemeral::new());
    if has_server_fallback(model) {
        p = p
            .add_beta("server-side-fallback-2026-07-01")
            .fallbacks(BetaFallbacksParam::Default);
    }
    p
}

/// Streams one reply. `None` when the user stopped it.
pub async fn stream_reply(
    client: &Client,
    params: &MessageCreateParams,
    emit: Emit<'_>,
    cancel: &mut watch::Receiver<bool>,
) -> AppResult<Option<BetaMessage>> {
    let start = async {
        client
            .beta()
            .messages()
            .create_stream(params)
            .accumulate()
            .await
    };
    let mut stream = tokio::select! {
        r = start => r.map_err(|e| AppError::Ai(describe(&e)))?,
        () = cancelled(cancel) => return Ok(None),
    };
    loop {
        let next = tokio::select! {
            r = stream.try_next() => r,
            () = cancelled(cancel) => return Ok(None), // dropping the stream ends the request
        };
        match next {
            Ok(Some(event)) => forward(&event, emit),
            Ok(None) => break,
            Err(e) => return Err(AppError::Ai(describe_stream(&e))),
        }
    }
    stream
        .final_message()
        .await
        .map(Some)
        .map_err(|e| AppError::Ai(describe_stream(&e)))
}

fn forward(event: &BetaMessageStreamEvent, emit: Emit<'_>) {
    match event {
        BetaMessageStreamEvent::ContentBlockStart(e) if e.content_block.kind() == "fallback" => {
            emit(AiEvent::Fallback);
        }
        BetaMessageStreamEvent::ContentBlockDelta(e) => match &e.delta {
            BetaContentBlockDelta::Text(d) => emit(AiEvent::Text {
                delta: d.text.clone(),
            }),
            BetaContentBlockDelta::Thinking(d) => emit(AiEvent::Thinking {
                delta: d.thinking.clone(),
            }),
            _ => {}
        },
        _ => {}
    }
}

/// Drops what came before the last `fallback` block (it is from the model that declined; the
/// API rejects it in a request), keeps the fallback block, and drops empty text blocks.
pub fn keep_answer(content: &mut Vec<BetaContentBlock>) {
    if let Some(i) = content
        .iter()
        .rposition(|b| matches!(b, BetaContentBlock::Fallback(_)))
    {
        content.drain(..i);
    }
    content.retain(|b| !matches!(b, BetaContentBlock::Text(t) if t.text.is_empty()));
}

fn stop_name(reason: Option<&BetaStopReason>) -> String {
    match reason {
        Some(BetaStopReason::EndTurn) | None => "endTurn".into(),
        Some(BetaStopReason::MaxTokens) => "maxTokens".into(),
        Some(BetaStopReason::Refusal) => "refusal".into(),
        Some(BetaStopReason::StopSequence) => "stopSequence".into(),
        Some(other) => other.as_str().to_owned(),
    }
}

fn usage(message: &BetaMessage, emit: Emit<'_>) {
    emit(AiEvent::Usage {
        input_tokens: message.usage.input_tokens,
        output_tokens: message.usage.output_tokens,
        cache_read_tokens: message.usage.cache_read_input_tokens.unwrap_or(0),
    });
}

/// A chat request in Ask or Agent mode, tools and all. `root` is the open project, if any.
pub async fn chat(
    client: &Client,
    req: &ChatRequest,
    root: Option<PathBuf>,
    run: &RunGuard<'_>,
    emit: Emit<'_>,
) -> AppResult<()> {
    let model = check_model(&req.model)?;
    let agent = req.mode == ChatMode::Agent;
    if agent && root.is_none() {
        return Err(AppError::Ai("Open a folder to use Agent mode.".into()));
    }
    let (system, effort) = if agent {
        (prompts::AGENT, BetaEffortLevel::High)
    } else {
        (prompts::ASK, BetaEffortLevel::Medium)
    };
    let tools: Vec<BetaTool> = match (&root, agent) {
        (None, _) => Vec::new(),
        (Some(_), false) => tools::read_tools(),
        (Some(_), true) => tools::agent_tools(),
    };
    let mut p = params(model, 32_000, system, effort, conversation(req)?)
        .thinking(BetaThinkingConfigAdaptive::new().display(BetaThinkingDisplayMode::Summarized));
    for t in tools {
        p = p.add_tool(t);
    }
    let mut cancel = run.cancel.clone();
    for _ in 0..MAX_TURNS {
        let Some(mut reply) = stream_reply(client, &p, emit, &mut cancel).await? else {
            emit(AiEvent::Done {
                stop: "cancelled".into(),
            });
            return Ok(());
        };
        usage(&reply, emit);
        keep_answer(&mut reply.content);
        match &reply.stop_reason {
            Some(BetaStopReason::ToolUse) => {
                let Some(root) = root.as_deref() else {
                    return Err(AppError::Ai("Claude asked for a tool, but no folder is open.".into()));
                };
                let calls: Vec<BetaToolUseBlock> = reply.tool_uses().cloned().collect();
                let mut results = Vec::with_capacity(calls.len());
                for call in &calls {
                    results.push(run_tool(call, root, agent, run, emit).await);
                    if run.is_cancelled() {
                        emit(AiEvent::Done {
                            stop: "cancelled".into(),
                        });
                        return Ok(());
                    }
                }
                p = p.add_message(reply).add_message(BetaMessageParam::user(results));
            }
            Some(BetaStopReason::PauseTurn) => p = p.add_message(reply),
            other => {
                emit(AiEvent::Done {
                    stop: stop_name(other.as_ref()),
                });
                return Ok(());
            }
        }
    }
    emit(AiEvent::Done {
        stop: "turnLimit".into(),
    });
    Ok(())
}

/// Runs one tool call and returns its result for Claude. Never fails: a failure is an error
/// result, so Claude can try something else.
async fn run_tool(
    call: &BetaToolUseBlock,
    root: &Path,
    agent: bool,
    run: &RunGuard<'_>,
    emit: Emit<'_>,
) -> BetaToolResultBlockParam {
    let id = call.id.clone();
    let announce = |summary: String, approval: Option<Approval>| {
        emit(AiEvent::ToolCall {
            id: id.clone(),
            name: call.name.clone(),
            summary,
            approval,
        });
    };
    let finish = |r: AppResult<String>, done: &str| -> BetaToolResultBlockParam {
        let (ok, text) = match r {
            Ok(t) => (true, t),
            Err(e) => (false, e.to_string()),
        };
        emit(AiEvent::ToolResult {
            id: id.clone(),
            ok,
            summary: if ok { done.to_owned() } else { text.clone() },
        });
        if ok {
            call.result(text)
        } else {
            call.error_result(text)
        }
    };
    // The input streams in; check it is complete and well-formed before acting on it.
    macro_rules! input {
        ($t:ty) => {
            match call.parse_input::<$t>() {
                Ok(v) => v,
                Err(e) => {
                    announce(format!("{} (invalid input)", call.name), None);
                    return finish(
                        Err(AppError::InvalidPath(format!("INVALID_JSON: {e}"))),
                        "",
                    );
                }
            }
        };
    }
    if tools::needs_approval(&call.name) && !agent {
        announce(call.name.clone(), None);
        return finish(
            Err(AppError::Unsupported("This tool is only available in Agent mode.".into())),
            "",
        );
    }
    let root_buf = root.to_path_buf();
    match call.name.as_str() {
        "list_files" => {
            let input = input!(tools::ListFiles);
            let shown = if input.path.trim().is_empty() { "." } else { input.path.as_str() };
            announce(format!("List {shown}"), None);
            finish(blocking(move || tools::list_files(&root_buf, &input)).await, "Listed")
        }
        "read_file" => {
            let input = input!(tools::ReadFile);
            announce(format!("Read {}", input.path), None);
            finish(blocking(move || tools::read_file(&root_buf, &input)).await, "Read")
        }
        "search_text" => {
            let input = input!(tools::SearchText);
            announce(format!("Search for \u{201c}{}\u{201d}", input.query), None);
            let stop = Arc::new(AtomicBool::new(run.is_cancelled()));
            let watcher = {
                let stop = Arc::clone(&stop);
                let mut cancel = run.cancel.clone();
                tauri::async_runtime::spawn(async move {
                    cancelled(&mut cancel).await;
                    stop.store(true, Ordering::Relaxed);
                })
            };
            let r = blocking(move || tools::search_text(&root_buf, &input, &stop)).await;
            watcher.abort();
            finish(r, "Searched")
        }
        "edit_file" | "write_file" => {
            let planned = if call.name == "edit_file" {
                let input = input!(tools::EditFile);
                blocking(move || tools::plan_edit(&root_buf, &input)).await
            } else {
                let input = input!(tools::WriteFile);
                blocking(move || tools::plan_write(&root_buf, &input)).await
            };
            let plan = match planned {
                Ok(p) => p,
                Err(e) => {
                    announce(format!("Edit ({})", call.name), None);
                    return finish(Err(e), "");
                }
            };
            let verb = if plan.before.is_some() { "Edit" } else { "Create" };
            let answer = run.approval(&id);
            announce(format!("{verb} {}", plan.display), Some(plan.preview().into()));
            if !wait(answer, run).await {
                return finish(Err(declined()), "");
            }
            let root_buf = root.to_path_buf();
            finish(blocking(move || tools::apply(&root_buf, &plan)).await, "Applied")
        }
        "run_command" => {
            let input = input!(tools::RunCommand);
            let answer = run.approval(&id);
            announce(
                format!("Run {}", input.command),
                Some(Approval::Command {
                    command: input.command.clone(),
                }),
            );
            if !wait(answer, run).await {
                return finish(Err(declined()), "");
            }
            let cancel = run.cancel.clone();
            finish(
                blocking(move || tools::run_command(&root_buf, &input.command, &cancel)).await,
                "Ran",
            )
        }
        other => {
            announce(other.to_owned(), None);
            finish(Err(AppError::Unsupported(format!("Unknown tool: {other}"))), "")
        }
    }
}

fn declined() -> AppError {
    AppError::Unsupported("The user declined this.".into())
}

/// The user's answer; `false` if they declined or stopped the request.
async fn wait(answer: tokio::sync::oneshot::Receiver<bool>, run: &RunGuard<'_>) -> bool {
    let mut cancel = run.cancel.clone();
    tokio::select! {
        r = answer => r.unwrap_or(false),
        () = cancelled(&mut cancel) => false,
    }
}

/// `text` up to `max` bytes from its end (`from_end`) or its start, on a character boundary.
pub fn clip(text: &str, max: usize, from_end: bool) -> &str {
    if text.len() <= max {
        return text;
    }
    if from_end {
        let mut i = text.len() - max;
        while !text.is_char_boundary(i) {
            i += 1;
        }
        &text[i..]
    } else {
        let mut i = max;
        while !text.is_char_boundary(i) {
            i -= 1;
        }
        &text[..i]
    }
}

/// The text of a reply without a Markdown fence around it, if Claude added one.
pub fn unfence(text: &str) -> String {
    let t = text.trim_matches('\n');
    let trimmed = t.trim();
    if trimmed.starts_with("```") && trimmed.ends_with("```") && trimmed.len() >= 6 {
        let inner = &trimmed[3..trimmed.len() - 3];
        // Drop the language tag line.
        let inner = inner.split_once('\n').map_or("", |(_, rest)| rest);
        return inner.trim_end_matches('\n').to_owned();
    }
    t.to_owned()
}

/// ⌘K: the code that replaces the selection. Streams it as it is written.
pub async fn edit(
    client: &Client,
    req: &EditRequest,
    run: &RunGuard<'_>,
    emit: Emit<'_>,
) -> AppResult<Option<String>> {
    let model = check_model(&req.model)?;
    if req.instruction.trim().is_empty() {
        return Err(AppError::Ai("Say what to change.".into()));
    }
    if req.selection.len() > MAX_TEXT_BYTES || req.instruction.len() > MAX_TEXT_BYTES {
        return Err(too_long("The selection"));
    }
    let message = format!(
        "File: {} ({})\n<file>\n{}<selection>{}</selection>{}\n</file>\n\nInstruction: {}",
        req.path,
        req.language,
        clip(&req.before, MAX_CONTEXT_BYTES, true),
        req.selection,
        clip(&req.after, MAX_CONTEXT_BYTES, false),
        req.instruction.trim()
    );
    let p = params(
        model,
        16_000,
        prompts::EDIT,
        BetaEffortLevel::Medium,
        vec![BetaMessageParam::user(message)],
    );
    let mut cancel = run.cancel.clone();
    let Some(mut reply) = stream_reply(client, &p, emit, &mut cancel).await? else {
        return Ok(None);
    };
    keep_answer(&mut reply.content);
    match reply.stop_reason {
        Some(BetaStopReason::Refusal) => Err(AppError::Ai("Claude declined this edit.".into())),
        Some(BetaStopReason::MaxTokens) => {
            Err(AppError::Ai("The edit is too long; select less code.".into()))
        }
        _ => Ok(Some(unfence(&reply.text()))),
    }
}

/// Autocomplete: the text to insert at the cursor, or `None` when stopped or nothing fits.
pub async fn complete(
    client: &Client,
    req: &CompleteRequest,
    run: &RunGuard<'_>,
) -> AppResult<Option<String>> {
    let model = check_model(&req.model)?;
    let message = format!(
        "File: {} ({})\n<file>\n{}<cursor/>{}\n</file>",
        req.path,
        req.language,
        clip(&req.before, MAX_CONTEXT_BYTES / 4, true),
        clip(&req.after, MAX_CONTEXT_BYTES / 8, false),
    );
    let p = params(
        model,
        2_048,
        prompts::COMPLETE,
        BetaEffortLevel::Low,
        vec![BetaMessageParam::user(message)],
    );
    let mut cancel = run.cancel.clone();
    let request = async { client.beta().messages().create(&p).await };
    let reply = tokio::select! {
        r = request => r.map_err(|e| AppError::Ai(describe(&e)))?,
        () = cancelled(&mut cancel) => return Ok(None),
    };
    if reply.stop_reason != Some(BetaStopReason::EndTurn) {
        return Ok(None);
    }
    let text = unfence(&reply.text());
    Ok((!text.trim().is_empty()).then_some(text))
}

const MAX_CHANGES_BYTES: usize = 60_000;

/// A commit message for `changes` (a diff). `None` when stopped.
pub async fn commit_message(client: &Client, model: &str, recent: &str, changes: &str, run: &RunGuard<'_>) -> AppResult<Option<String>> {
    let model = check_model(model)?;
    let cut = if changes.len() > MAX_CHANGES_BYTES { "\n(the rest of the changes is left out)" } else { "" };
    let message = format!(
        "Recent commits:\n{}\n\n<changes>\n{}{cut}\n</changes>",
        if recent.trim().is_empty() { "(none yet)" } else { recent.trim() },
        clip(changes, MAX_CHANGES_BYTES, false),
    );
    let p = params(model, 2_048, prompts::COMMIT, BetaEffortLevel::Low, vec![BetaMessageParam::user(message)]);
    let mut cancel = run.cancel.clone();
    let request = async { client.beta().messages().create(&p).await };
    let reply = tokio::select! {
        r = request => r.map_err(|e| AppError::Ai(describe(&e)))?,
        () = cancelled(&mut cancel) => return Ok(None),
    };
    if reply.stop_reason == Some(BetaStopReason::Refusal) {
        return Err(AppError::Ai("Claude declined to write this message.".into()));
    }
    let text = unfence(&reply.text()).trim().to_owned();
    if text.is_empty() {
        return Err(AppError::Ai("Claude gave no message. Try again.".into()));
    }
    Ok(Some(text))
}

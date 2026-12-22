//! Claude AI tests. Every request goes to the SDK's mock HTTP client: nothing reaches the API.

use std::path::Path;

use anthropic::transport::mock::{InstantSleep, MockHttpClient};
use anthropic::Client;
use serde_json::{json, Value};
use tokio::sync::mpsc;

use super::client::validate_key;
use super::run::{
    self, clip, conversation, keep_answer, unfence, AiEvent, Approval, Attachment, ChatMode,
    ChatRequest, ChatTurn, CompleteRequest, EditRequest, Role,
};
use super::tools::{self, EditFile, WriteFile};
use super::AiManager;

fn client(mock: &MockHttpClient) -> Client {
    Client::builder()
        .api_key("sk-ant-test")
        .max_retries(0)
        .http_client(mock.clone())
        .async_sleep(InstantSleep::new())
        .build()
        .unwrap()
}

fn start(model: &str) -> (&'static str, Value) {
    (
        "message_start",
        json!({"type": "message_start", "message": {
            "id": "msg_1", "type": "message", "role": "assistant", "model": model,
            "content": [], "stop_reason": null, "stop_sequence": null,
            "usage": {"input_tokens": 12, "output_tokens": 0, "cache_read_input_tokens": 4}
        }}),
    )
}

fn end(stop: &str) -> Vec<(&'static str, Value)> {
    vec![
        (
            "message_delta",
            json!({"type": "message_delta", "delta": {"stop_reason": stop, "stop_sequence": null},
                   "usage": {"output_tokens": 7}}),
        ),
        ("message_stop", json!({"type": "message_stop"})),
    ]
}

fn text_block(index: u32, text: &str) -> Vec<(&'static str, Value)> {
    vec![
        (
            "content_block_start",
            json!({"type": "content_block_start", "index": index,
                   "content_block": {"type": "text", "text": ""}}),
        ),
        (
            "content_block_delta",
            json!({"type": "content_block_delta", "index": index,
                   "delta": {"type": "text_delta", "text": text}}),
        ),
        ("content_block_stop", json!({"type": "content_block_stop", "index": index})),
    ]
}

fn text_reply(text: &str) -> Vec<(&'static str, Value)> {
    let mut e = vec![start("claude-opus-5-5")];
    e.extend(text_block(0, text));
    e.extend(end("end_turn"));
    e
}

fn tool_reply(id: &str, name: &str, input: &Value) -> Vec<(&'static str, Value)> {
    let mut e = vec![start("claude-opus-5-5")];
    e.extend([
        (
            "content_block_start",
            json!({"type": "content_block_start", "index": 0,
                   "content_block": {"type": "tool_use", "id": id, "name": name, "input": {}}}),
        ),
        (
            "content_block_delta",
            json!({"type": "content_block_delta", "index": 0,
                   "delta": {"type": "input_json_delta", "partial_json": input.to_string()}}),
        ),
        ("content_block_stop", json!({"type": "content_block_stop", "index": 0})),
    ]);
    e.extend(end("tool_use"));
    e
}

fn ask(text: &str, mode: ChatMode) -> ChatRequest {
    ChatRequest {
        id: "r1".into(),
        model: "claude-opus-5-5".into(),
        mode,
        messages: vec![ChatTurn {
            role: Role::User,
            text: text.into(),
        }],
        attached: vec![],
    }
}

/// Collects events; the receiver gets them as they happen.
fn sink() -> (
    impl Fn(AiEvent) + Send + Sync,
    mpsc::UnboundedReceiver<AiEvent>,
) {
    let (tx, rx) = mpsc::unbounded_channel();
    (
        move |e| {
            let _ = tx.send(e);
        },
        rx,
    )
}

fn drain(rx: &mut mpsc::UnboundedReceiver<AiEvent>) -> Vec<AiEvent> {
    let mut out = Vec::new();
    while let Ok(e) = rx.try_recv() {
        out.push(e);
    }
    out
}

fn texts(events: &[AiEvent]) -> String {
    events
        .iter()
        .filter_map(|e| match e {
            AiEvent::Text { delta } => Some(delta.as_str()),
            _ => None,
        })
        .collect()
}

fn project() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir(dir.path().join("src")).unwrap();
    std::fs::write(dir.path().join("src/main.rs"), "fn main() {\n    println!(\"hi\");\n}\n").unwrap();
    dir
}

fn root(dir: &tempfile::TempDir) -> std::path::PathBuf {
    dunce::canonicalize(dir.path()).unwrap()
}

// --- requests -----------------------------------------------------------------------------

#[test]
fn conversation_joins_turns_and_puts_attachments_last() {
    let mut req = ask("first", ChatMode::Ask);
    req.messages.insert(
        0,
        ChatTurn {
            role: Role::Assistant,
            text: "greeting".into(),
        },
    );
    req.messages.push(ChatTurn {
        role: Role::User,
        text: "second".into(),
    });
    req.messages.push(ChatTurn {
        role: Role::Assistant,
        text: "  ".into(),
    });
    req.attached.push(Attachment {
        label: "src/a.ts".into(),
        text: "let a = 1;".into(),
    });
    let msgs = conversation(&req).unwrap();
    assert_eq!(msgs.len(), 1, "leading assistant and empty turns go, same-role turns join");
    let body = serde_json::to_value(&msgs[0]).unwrap();
    assert_eq!(body["role"], "user");
    let text = body["content"].as_str().unwrap();
    assert!(text.starts_with("<attached label=\"src/a.ts\">\nlet a = 1;\n</attached>"));
    assert!(text.ends_with("first\n\nsecond"));
}

#[test]
fn conversation_needs_a_user_message_last() {
    let mut req = ask("hi", ChatMode::Ask);
    req.messages.push(ChatTurn {
        role: Role::Assistant,
        text: "hello".into(),
    });
    assert!(conversation(&req).is_err());
    assert!(conversation(&ask("   ", ChatMode::Ask)).is_err());
}

#[test]
fn conversation_limits_size() {
    let mut req = ask("hi", ChatMode::Ask);
    req.attached = (0..21)
        .map(|i| Attachment {
            label: format!("f{i}"),
            text: "x".into(),
        })
        .collect();
    assert!(conversation(&req).is_err());
    let big = ask(&"x".repeat(600 * 1024), ChatMode::Ask);
    assert!(conversation(&big).is_err());
}

#[test]
fn params_cache_effort_and_fallback() {
    use anthropic::types::beta::messages::BetaEffortLevel;
    let p = run::params("claude-opus-5-5", 1000, "sys", BetaEffortLevel::High, vec![]);
    let v = serde_json::to_value(&p).unwrap();
    assert_eq!(v["model"], "claude-opus-5-5");
    assert_eq!(v["system"], "sys");
    assert_eq!(v["output_config"]["effort"], "high");
    assert_eq!(v["cache_control"]["type"], "ephemeral");
    assert_eq!(v["fallbacks"], "default");
    // Haiku 5.5 has no server-side fallback.
    let p = run::params("claude-haiku-5-5", 1000, "sys", BetaEffortLevel::Low, vec![]);
    let v = serde_json::to_value(&p).unwrap();
    assert!(v.get("fallbacks").is_none());
}

#[test]
fn unknown_model_is_refused() {
    assert!(super::check_model("gpt-4").is_err());
    assert!(super::check_model("claude-opus-5-5").is_ok());
}

#[test]
fn keys_are_checked_without_echoing_them() {
    assert_eq!(validate_key("  sk-ant-abc123  ").unwrap(), "sk-ant-abc123");
    let e = validate_key("hello-secret").unwrap_err().to_string();
    assert!(!e.contains("hello-secret"));
    assert!(validate_key("").is_err());
    assert!(validate_key("sk-ant-a b").is_err());
}

#[test]
fn unfence_and_clip() {
    assert_eq!(unfence("```rust\nlet a = 1;\n```"), "let a = 1;");
    assert_eq!(unfence("let a = 1;"), "let a = 1;");
    assert_eq!(unfence("\n    indented\n"), "    indented");
    assert_eq!(clip("héllo", 2, false), "h"); // never splits a character
    assert_eq!(clip("héllo", 3, false), "hé");
    assert_eq!(clip("héllo", 3, true), "llo");
    assert_eq!(clip("abc", 10, true), "abc");
}

// --- manager ------------------------------------------------------------------------------

#[test]
fn manager_tracks_runs() {
    let mgr = AiManager::default();
    let guard = mgr.start("a").unwrap();
    assert!(mgr.start("a").is_err(), "one request per id");
    assert!(mgr.decide("a", "tool", true).is_err(), "nothing is waiting");
    let mut answer = guard.approval("tool");
    mgr.decide("a", "tool", true).unwrap();
    assert_eq!(answer.try_recv(), Ok(true));
    mgr.cancel("a");
    assert!(guard.is_cancelled());
    mgr.cancel("unknown"); // ignored
    drop(guard);
    assert_eq!(mgr.running(), 0);
}

// --- streaming ----------------------------------------------------------------------------

#[tokio::test]
async fn chat_streams_text() {
    let mock = MockHttpClient::new();
    mock.push_events(text_reply("Hello there"));
    let mgr = AiManager::default();
    let guard = mgr.start("r1").unwrap();
    let (emit, mut rx) = sink();
    run::chat(&client(&mock), &ask("hi", ChatMode::Ask), None, &guard, &emit)
        .await
        .unwrap();
    let events = drain(&mut rx);
    assert_eq!(texts(&events), "Hello there");
    assert!(events.contains(&AiEvent::Usage {
        input_tokens: 12,
        output_tokens: 7,
        cache_read_tokens: 4
    }));
    assert_eq!(events.last(), Some(&AiEvent::Done { stop: "endTurn".into() }));
    let req = mock.last_request();
    assert_eq!(req.header("anthropic-beta"), Some("server-side-fallback-2026-07-01"));
    let body = req.json();
    assert_eq!(body["stream"], true);
    assert_eq!(body["thinking"]["type"], "adaptive");
    assert!(body.get("tools").is_none(), "no folder open: no tools");
}

#[tokio::test]
async fn fallback_resets_the_reply() {
    let mock = MockHttpClient::new();
    let mut e = vec![start("claude-opus-5-5")];
    e.extend(text_block(0, "partial"));
    e.extend([
        (
            "content_block_start",
            json!({"type": "content_block_start", "index": 1,
                   "content_block": {"type": "fallback", "from": {"model": "claude-opus-5-5"}, "to": {"model": "claude-opus-4-8"}, "trigger": {"type": "refusal", "category": "cyber"}}}),
        ),
        ("content_block_stop", json!({"type": "content_block_stop", "index": 1})),
    ]);
    e.extend(text_block(2, "answer"));
    e.extend(end("end_turn"));
    mock.push_events(e);
    let mgr = AiManager::default();
    let guard = mgr.start("r1").unwrap();
    let (emit, mut rx) = sink();
    run::chat(&client(&mock), &ask("hi", ChatMode::Ask), None, &guard, &emit)
        .await
        .unwrap();
    let events = drain(&mut rx);
    let at = events.iter().position(|e| *e == AiEvent::Fallback).expect("fallback event");
    assert_eq!(texts(&events[at..]), "answer");
}

#[test]
fn keep_answer_drops_the_declined_part() {
    use anthropic::types::beta::messages::BetaMessage;
    let mut m: BetaMessage = serde_json::from_value(json!({
        "id": "m", "type": "message", "role": "assistant", "model": "claude-opus-5-5",
        "stop_reason": "end_turn", "stop_sequence": null,
        "usage": {"input_tokens": 1, "output_tokens": 1},
        "content": [
            {"type": "text", "text": "declined part"},
            {"type": "fallback", "from": {"model": "claude-opus-5-5"}, "to": {"model": "claude-opus-4-8"}, "trigger": {"type": "refusal", "category": "cyber"}},
            {"type": "text", "text": ""},
            {"type": "text", "text": "answer"}
        ]
    }))
    .unwrap();
    keep_answer(&mut m.content);
    let kinds: Vec<&str> = m.content.iter().map(|b| b.kind()).collect();
    assert_eq!(kinds, ["fallback", "text"]);
    assert_eq!(m.text(), "answer");
}

#[tokio::test]
async fn stop_ends_a_stalled_request() {
    let mock = MockHttpClient::new();
    mock.push_stall();
    let mgr = AiManager::default();
    let guard = mgr.start("r1").unwrap();
    let (emit, mut rx) = sink();
    // A real timer: the stalled response must not time out before the stop.
    let c = Client::builder()
        .api_key("sk-ant-test")
        .http_client(mock.clone())
        .build()
        .unwrap();
    let req = ask("hi", ChatMode::Ask);
    let chat = run::chat(&c, &req, None, &guard, &emit);
    let stop = async {
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        mgr.cancel("r1");
    };
    let (r, ()) = tokio::join!(chat, stop);
    r.unwrap();
    assert_eq!(drain(&mut rx).last(), Some(&AiEvent::Done { stop: "cancelled".into() }));
}

#[tokio::test]
async fn api_errors_are_in_plain_words() {
    let mock = MockHttpClient::new();
    mock.push_json(
        401,
        r#"{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}"#,
    );
    let mgr = AiManager::default();
    let guard = mgr.start("r1").unwrap();
    let (emit, _rx) = sink();
    let e = run::chat(&client(&mock), &ask("hi", ChatMode::Ask), None, &guard, &emit)
        .await
        .unwrap_err();
    assert!(e.to_string().contains("did not accept your credentials"), "{e}");
}

// --- tools --------------------------------------------------------------------------------

#[tokio::test]
async fn ask_mode_reads_files_with_tools() {
    let dir = project();
    let mock = MockHttpClient::new();
    mock.push_events(tool_reply("t1", "read_file", &json!({"path": "src/main.rs"})));
    mock.push_events(text_reply("It prints hi."));
    let mgr = AiManager::default();
    let guard = mgr.start("r1").unwrap();
    let (emit, mut rx) = sink();
    run::chat(&client(&mock), &ask("what?", ChatMode::Ask), Some(root(&dir)), &guard, &emit)
        .await
        .unwrap();
    let events = drain(&mut rx);
    assert!(events.iter().any(|e| matches!(e,
        AiEvent::ToolCall { summary, approval: None, .. } if summary == "Read src/main.rs")));
    assert!(events.iter().any(|e| matches!(e, AiEvent::ToolResult { ok: true, .. })));
    let requests = mock.requests();
    let first = requests[0].json();
    let names: Vec<&str> = first["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["list_files", "read_file", "search_text"], "Ask mode only reads");
    assert_eq!(first["tools"][0]["strict"], true);
    assert_eq!(first["tools"][0]["eager_input_streaming"], true);
    let second = requests[1].json();
    let result = &second["messages"][2]["content"][0];
    assert_eq!(result["type"], "tool_result");
    assert_eq!(result["tool_use_id"], "t1");
    assert!(result["content"].to_string().contains("println!"));
}

#[tokio::test]
async fn ask_mode_cannot_edit() {
    let dir = project();
    let mock = MockHttpClient::new();
    mock.push_events(tool_reply(
        "t1",
        "write_file",
        &json!({"path": "x.txt", "content": "x"}),
    ));
    mock.push_events(text_reply("ok"));
    let mgr = AiManager::default();
    let guard = mgr.start("r1").unwrap();
    let (emit, _rx) = sink();
    run::chat(&client(&mock), &ask("go", ChatMode::Ask), Some(root(&dir)), &guard, &emit)
        .await
        .unwrap();
    assert!(!dir.path().join("x.txt").exists());
    let result = &mock.requests()[1].json()["messages"][2]["content"][0];
    assert_eq!(result["is_error"], true);
}

async fn agent_edit(approve: bool) -> (tempfile::TempDir, Vec<AiEvent>, Value) {
    let dir = project();
    let mock = MockHttpClient::new();
    let input = json!({"path": "src/main.rs", "old_text": "\"hi\"", "new_text": "\"hello\""});
    mock.push_events(tool_reply("t1", "edit_file", &input));
    mock.push_events(text_reply("Done."));
    let mgr = AiManager::default();
    let guard = mgr.start("r1").unwrap();
    let (emit, mut rx) = sink();
    let c = client(&mock);
    let req = ask("say hello", ChatMode::Agent);
    let chat = run::chat(&c, &req, Some(root(&dir)), &guard, &emit);
    let mut seen = Vec::new();
    let answer = async {
        while let Some(e) = rx.recv().await {
            let waiting = matches!(&e, AiEvent::ToolCall { approval: Some(_), .. });
            seen.push(e);
            if waiting {
                mgr.decide("r1", "t1", approve).unwrap();
                break;
            }
        }
    };
    let (r, ()) = tokio::join!(chat, answer);
    r.unwrap();
    seen.extend(drain(&mut rx));
    let result = mock.requests()[1].json()["messages"][2]["content"][0].clone();
    (dir, seen, result)
}

#[tokio::test]
async fn agent_edit_waits_for_approval() {
    let (dir, events, result) = agent_edit(true).await;
    let preview = events.iter().find_map(|e| match e {
        AiEvent::ToolCall {
            approval: Some(Approval::Edit { path, before, after }),
            ..
        } => Some((path.clone(), before.clone(), after.clone())),
        _ => None,
    });
    let (path, before, after) = preview.expect("an edit preview");
    assert_eq!(path, "src/main.rs");
    assert!(before.unwrap().contains("\"hi\""));
    assert!(after.contains("\"hello\""));
    let now = std::fs::read_to_string(dir.path().join("src/main.rs")).unwrap();
    assert!(now.contains("\"hello\""));
    assert!(result.get("is_error").is_none_or(|v| v == false));
}

#[tokio::test]
async fn declined_edit_changes_nothing() {
    let (dir, _, result) = agent_edit(false).await;
    let now = std::fs::read_to_string(dir.path().join("src/main.rs")).unwrap();
    assert!(now.contains("\"hi\""));
    assert_eq!(result["is_error"], true);
    assert!(result["content"].to_string().contains("declined"));
}

#[tokio::test]
async fn invalid_tool_input_is_reported_to_claude() {
    let dir = project();
    let mock = MockHttpClient::new();
    mock.push_events(tool_reply("t1", "read_file", &json!({"file": "src/main.rs"})));
    mock.push_events(text_reply("sorry"));
    let mgr = AiManager::default();
    let guard = mgr.start("r1").unwrap();
    let (emit, _rx) = sink();
    run::chat(&client(&mock), &ask("go", ChatMode::Ask), Some(root(&dir)), &guard, &emit)
        .await
        .unwrap();
    let result = &mock.requests()[1].json()["messages"][2]["content"][0];
    assert_eq!(result["is_error"], true);
    assert!(result["content"].to_string().contains("INVALID_JSON"));
}

#[test]
fn paths_stay_in_the_project() {
    let dir = project();
    let r = root(&dir);
    assert!(tools::project_path(&r, "../etc/passwd").is_err());
    assert!(tools::project_path(&r, "src/../../x").is_err());
    assert!(tools::project_path(&r, "/etc/passwd").is_err());
    assert_eq!(tools::project_path(&r, "src/main.rs").unwrap(), r.join("src/main.rs"));
    assert!(tools::existing(&r, "src/main.rs").is_ok());
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink("/etc", r.join("out")).unwrap();
        assert!(tools::existing(&r, "out/hosts").is_err(), "no symlink out of the project");
        assert!(tools::plan_write(
            &r,
            &WriteFile {
                path: "out/new.txt".into(),
                content: String::new()
            }
        )
        .and_then(|p| tools::apply(&r, &p))
        .is_err());
    }
}

#[test]
fn edits_need_one_exact_match() {
    let dir = project();
    let r = root(&dir);
    let edit = |old: &str| {
        tools::plan_edit(
            &r,
            &EditFile {
                path: "src/main.rs".into(),
                old_text: old.into(),
                new_text: "x".into(),
            },
        )
    };
    assert!(edit("nothing like this").is_err());
    assert!(edit("").is_err());
    std::fs::write(r.join("src/main.rs"), "a\na\n").unwrap();
    assert!(edit("a").unwrap_err().to_string().contains("2 times"));
    assert!(tools::plan_edit(
        &r,
        &EditFile {
            path: "src/missing.rs".into(),
            old_text: "a".into(),
            new_text: "b".into()
        }
    )
    .is_err());
}

#[test]
fn edits_keep_line_endings() {
    let dir = project();
    let r = root(&dir);
    std::fs::write(r.join("win.txt"), "one\r\ntwo\r\n").unwrap();
    let plan = tools::plan_edit(
        &r,
        &EditFile {
            path: "win.txt".into(),
            old_text: "two".into(),
            new_text: "2".into(),
        },
    )
    .unwrap();
    tools::apply(&r, &plan).unwrap();
    assert_eq!(std::fs::read_to_string(r.join("win.txt")).unwrap(), "one\r\n2\r\n");
}

#[test]
fn writes_create_folders_inside_the_project() {
    let dir = project();
    let r = root(&dir);
    let plan = tools::plan_write(
        &r,
        &WriteFile {
            path: "src/new/deep/file.ts".into(),
            content: "export {};\n".into(),
        },
    )
    .unwrap();
    assert!(plan.before.is_none());
    assert_eq!(tools::apply(&r, &plan).unwrap(), "Created src/new/deep/file.ts.");
    assert!(r.join("src/new/deep/file.ts").is_file());
    // The file appeared meanwhile: not overwritten.
    let again = tools::plan_write(
        &r,
        &WriteFile {
            path: "other.ts".into(),
            content: "a".into(),
        },
    )
    .unwrap();
    std::fs::write(r.join("other.ts"), "mine").unwrap();
    assert!(tools::apply(&r, &again).is_err());
    assert_eq!(std::fs::read_to_string(r.join("other.ts")).unwrap(), "mine");
}

#[test]
fn edit_of_a_file_changed_meanwhile_is_refused() {
    let dir = project();
    let r = root(&dir);
    let plan = tools::plan_edit(
        &r,
        &EditFile {
            path: "src/main.rs".into(),
            old_text: "hi".into(),
            new_text: "yo".into(),
        },
    )
    .unwrap();
    std::thread::sleep(std::time::Duration::from_millis(20));
    std::fs::write(r.join("src/main.rs"), "changed by the user\n").unwrap();
    assert!(tools::apply(&r, &plan).is_err());
    assert_eq!(
        std::fs::read_to_string(r.join("src/main.rs")).unwrap(),
        "changed by the user\n"
    );
}

#[test]
fn list_read_and_search() {
    let dir = project();
    let r = root(&dir);
    let listed = tools::list_files(&r, &tools::ListFiles { path: String::new() }).unwrap();
    assert_eq!(listed, "src/\n");
    let read = tools::read_file(&r, &tools::ReadFile { path: "src/main.rs".into() }).unwrap();
    assert!(read.starts_with("    1\tfn main() {"));
    let stop = std::sync::atomic::AtomicBool::new(false);
    let found = tools::search_text(
        &r,
        &tools::SearchText {
            query: "println".into(),
            regex: false,
        },
        &stop,
    )
    .unwrap();
    assert!(found.starts_with("src/main.rs:2:"), "{found}");
}

#[cfg(unix)]
#[test]
fn commands_run_in_the_project() {
    let dir = project();
    let r = root(&dir);
    let (_tx, rx) = tokio::sync::watch::channel(false);
    let out = tools::run_command(&r, "ls src; echo oops >&2; exit 3", &rx).unwrap();
    assert!(out.contains("main.rs"), "{out}");
    assert!(out.contains("stderr:\noops"), "{out}");
    assert!(out.ends_with("[exit code 3]"), "{out}");
    let (tx, rx) = tokio::sync::watch::channel(false);
    let stopper = std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(100));
        let _ = tx.send(true);
    });
    let started = std::time::Instant::now();
    let out = tools::run_command(&r, "sleep 30", &rx).unwrap();
    stopper.join().unwrap();
    assert!(out.ends_with("[stopped by the user]"), "{out}");
    assert!(started.elapsed() < std::time::Duration::from_secs(5));
}

// --- inline edit and autocomplete ---------------------------------------------------------

#[tokio::test]
async fn inline_edit_returns_the_new_code() {
    let mock = MockHttpClient::new();
    mock.push_events(text_reply("```rust\nlet b = 2;\n```"));
    let mgr = AiManager::default();
    let guard = mgr.start("e1").unwrap();
    let (emit, _rx) = sink();
    let req = EditRequest {
        id: "e1".into(),
        model: "claude-sonnet-5-5".into(),
        path: "src/main.rs".into(),
        language: "rust".into(),
        instruction: "rename to b = 2".into(),
        before: "fn main() {\n    ".into(),
        selection: "let a = 1;".into(),
        after: "\n}\n".into(),
    };
    let out = run::edit(&client(&mock), &req, &guard, &emit).await.unwrap();
    assert_eq!(out.as_deref(), Some("let b = 2;"));
    let body = mock.last_request().json();
    let msg = body["messages"][0]["content"].as_str().unwrap();
    assert!(msg.contains("<selection>let a = 1;</selection>"));
    assert_eq!(body["model"], "claude-sonnet-5-5");
}

#[tokio::test]
async fn completion_returns_text_or_nothing() {
    let reply = |text: &str, stop: &str| {
        json!({
            "id": "m", "type": "message", "role": "assistant", "model": "claude-haiku-5-5",
            "content": [{"type": "text", "text": text}], "stop_reason": stop,
            "stop_sequence": null, "usage": {"input_tokens": 5, "output_tokens": 3}
        })
        .to_string()
    };
    let mock = MockHttpClient::new();
    mock.push_json(200, reply("total + 1;", "end_turn"));
    mock.push_json(200, reply("", "end_turn"));
    mock.push_json(200, reply("cut", "max_tokens"));
    let mgr = AiManager::default();
    let req = |id: &str| CompleteRequest {
        id: id.into(),
        model: "claude-haiku-5-5".into(),
        path: "a.js".into(),
        language: "javascript".into(),
        before: "return ".into(),
        after: "\n".into(),
    };
    let c = client(&mock);
    for (id, want) in [("c1", Some("total + 1;")), ("c2", None), ("c3", None)] {
        let guard = mgr.start(id).unwrap();
        let got = run::complete(&c, &req(id), &guard).await.unwrap();
        assert_eq!(got.as_deref(), want);
    }
    let body = mock.requests()[0].json();
    assert_eq!(body["output_config"]["effort"], "low");
    assert!(body.get("stream").is_none_or(|s| s == false));
    assert!(body["messages"][0]["content"].as_str().unwrap().contains("return <cursor/>"));
}

#[test]
fn relative_paths_for_showing() {
    let r = Path::new("/p");
    assert_eq!(tools::relative(r, Path::new("/p/a/b.rs")), "a/b.rs");
    assert_eq!(tools::relative(r, Path::new("/p")), ".");
}

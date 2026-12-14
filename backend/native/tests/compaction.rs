use axhub_native::{
    NativeProtocol, NativeRequest, Route,
    compaction::{compact, parse_response, prepare_compact},
    config::{Model, Provider},
    portable_history::{for_route, save},
};
use serde_json::{Value, json};
use std::{fs, path::Path};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};

fn route() -> Route {
    Route {
        provider: Provider {
            id: "responses-provider".into(),
            base_url: "https://api.example.com/v1".into(),
            ..Default::default()
        },
        model: Model {
            model: "fixture-model".into(),
            ..Default::default()
        },
        api_key: "route-credential-not-transcript".into(),
        instructions: String::new(),
    }
}

fn message(role: &str, text: &str) -> Value {
    json!({"type":"message","role":role,"content":[{"type":if role=="assistant"{"output_text"}else{"input_text"},"text":text}]})
}

fn marker(cipher: &str) -> Value {
    json!({"type":"compaction","encrypted_content":cipher})
}

fn input() -> Vec<Value> {
    vec![
        message("user", "remember the original goal"),
        message(
            "assistant",
            "hidden assistant context and file-edit results",
        ),
    ]
}

fn output() -> Vec<Value> {
    vec![input()[0].clone(), marker("opaque-fixture-cipher")]
}

fn foreign() -> Route {
    let mut route = route();
    route.provider.protocol = NativeProtocol::AnthropicMessages;
    route
}

fn checkpoint_files(home: &Path) -> Vec<std::path::PathBuf> {
    fs::read_dir(home.join("axhub/compactions"))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .collect()
}

#[test]
fn compact_has_its_own_native_json_schema() {
    let req = NativeRequest {
        route: route(),
        instructions: "original system".into(),
        input: input(),
        tools: vec![json!({"type":"function","name":"Read"})],
        service_tier: None,
            output_schema: None,
    };
    let prepared = prepare_compact(&req).unwrap();
    assert_eq!(prepared.url, "https://api.example.com/v1/responses/compact");
    assert_eq!(
        prepared.body,
        json!({"model":"fixture-model","instructions":"original system","input":input()})
    );
    assert_eq!(
        prepared.headers["authorization"],
        "Bearer route-credential-not-transcript"
    );
    let mut other = req;
    other.route = foreign();
    assert!(prepare_compact(&other).is_err());
}

#[tokio::test]
async fn compaction_override_is_scoped_and_all_four_wire_payloads_keep_auth_and_endpoint() {
    use axhub_native::compaction::{route as compaction_route, scope, portable_input};
    use axhub_native::protocols::prepare;
    let home = tempfile::tempdir().unwrap();
    for (selected, suffix, key) in [
        (NativeProtocol::GeminiNative, "/models/fixture-model:streamGenerateContent?alt=sse", "contents"),
        (NativeProtocol::AnthropicMessages, "/messages", "messages"),
        (NativeProtocol::Responses, "/responses", "input"),
        (NativeProtocol::ChatCompletions, "/chat/completions", "messages"),
    ] {
        let mut original = route();
        original.model.compaction_protocol_override = Some(selected);
        original.provider.headers.insert("x-fixture-header".into(), "preserved".into());
        assert_eq!(compaction_route(original.clone()).provider.protocol, NativeProtocol::Responses);
        let request = NativeRequest { route: original.clone(), instructions: "summarize".into(),
            input: vec![message("user","retained transcript"),json!({"type":"reasoning","encrypted_content":"opaque-reasoning","summary":[]})],
            tools:vec![], service_tier:None, output_schema:None };
        let prepared = scope(async {
            let mut compact = request.clone();
            compact.route = compaction_route(compact.route);
            portable_input(&mut compact, home.path()).unwrap();
            if selected != NativeProtocol::Responses {
                assert!(compact.input[1].get("encrypted_content").is_none());
            }
            assert_eq!(compact.route.provider.base_url, original.provider.base_url);
            let concurrent = tokio::spawn({let route=original.clone(); async move {compaction_route(route)}}).await.unwrap();
            assert_eq!(concurrent.provider.protocol, NativeProtocol::Responses);
            prepare(&compact).unwrap()
        }).await;
        assert!(prepared.url.ends_with(suffix), "{}", prepared.url);
        assert!(prepared.body[key].is_array());
        assert!(prepared.body.to_string().contains("retained transcript"));
        assert_eq!(prepared.headers["x-fixture-header"], "preserved");
        let auth = if selected == NativeProtocol::AnthropicMessages {"x-api-key"} else if selected == NativeProtocol::GeminiNative {"x-goog-api-key"} else {"authorization"};
        assert!(prepared.headers[auth].contains("route-credential-not-transcript"));
        assert_eq!(prepare(&request).unwrap().url,"https://api.example.com/v1/responses");
        let mut off=original;
        off.model.compaction_protocol_override=None;
        assert_eq!(scope(async {compaction_route(off)}).await.provider.protocol,NativeProtocol::Responses);
    }
    let parsed: axhub_native::config::HubConfig = toml::from_str("[developer]\ncompaction_protocol_override_enabled=true\ncompaction_protocol_override='google'").unwrap();
    assert!(parsed.developer.compaction_protocol_override_enabled);
    assert_eq!(parsed.developer.compaction_protocol_override,NativeProtocol::GeminiNative);
}

#[test]
fn compaction_envelope_is_strict_and_keeps_the_entire_window() {
    let valid = json!({"id":"cmp_1","object":"response.compaction","output":output()});
    let response = parse_response(valid.clone()).unwrap();
    assert_eq!(response.id, "cmp_1");
    assert_eq!(response.output, output());
    let mut incomplete = valid.clone();
    incomplete["status"] = json!("incomplete");
    let mut with_error = valid;
    with_error["error"] = json!({"message":"credentials-must-not-be-echoed"});
    for invalid in [
        json!({"id":"x","output":output()}),
        json!({"id":"","object":"response.compaction","output":output()}),
        json!({"id":"x","object":"response.compaction","output":[]}),
        json!({"id":"x","object":"response.compaction","output":[message("assistant","not a checkpoint")]}),
        json!({"id":"x","object":"response.compaction","output":[marker("")]}),
        incomplete,
        with_error,
    ] {
        let error = parse_response(invalid).unwrap_err().to_string();
        assert!(!error.contains("credentials-must-not-be-echoed"));
    }
}

#[test]
fn multiple_opaque_items_are_replayed_and_recovered_as_one_complete_window() {
    let home = tempfile::tempdir().unwrap();
    let compacted = vec![
        marker("opaque-first"),
        message("user", "retained between checkpoints"),
        marker("opaque-second"),
    ];
    let response =
        parse_response(json!({"id":"cmp_multi","object":"response.compaction","output":compacted}))
            .unwrap();
    assert_eq!(response.output, compacted);
    save(home.path(), &route(), &input(), &compacted).unwrap();
    assert_eq!(checkpoint_files(home.path()).len(), 2);
    assert_eq!(
        for_route(home.path(), &route(), &compacted).unwrap(),
        compacted
    );
    let mut live = compacted;
    live.push(message("user", "next turn"));
    let mut expected = input();
    expected.push(message("user", "next turn"));
    assert_eq!(for_route(home.path(), &foreign(), &live).unwrap(), expected);
    assert!(
        save(
            home.path(),
            &route(),
            &input(),
            &[marker("same"), marker("same")]
        )
        .is_err()
    );
}

#[test]
fn later_compaction_can_retain_an_older_encrypted_item_without_overwriting_it() {
    let home = tempfile::tempdir().unwrap();
    save(home.path(), &route(), &input(), &output()).unwrap();
    let mut live = output();
    live.push(message("user", "later user"));
    live.push(message("assistant", "later hidden answer"));
    let mut compacted = output();
    compacted.push(message("user", "later user"));
    compacted.push(marker("new-later-checkpoint"));
    save(home.path(), &route(), &live, &compacted).unwrap();
    let mut expected = input();
    expected.extend_from_slice(&live[2..]);
    assert_eq!(
        for_route(home.path(), &foreign(), &compacted).unwrap(),
        expected
    );
    assert_eq!(
        for_route(home.path(), &route(), &compacted).unwrap(),
        compacted
    );
    assert_eq!(
        for_route(home.path(), &foreign(), &output()).unwrap(),
        input()
    );
}

#[test]
fn origin_reuses_cipher_but_other_routes_restore_full_context() {
    let home = tempfile::tempdir().unwrap();
    save(home.path(), &route(), &input(), &output()).unwrap();
    assert_eq!(
        for_route(home.path(), &route(), &output()).unwrap(),
        output()
    );
    assert_eq!(
        for_route(home.path(), &foreign(), &output()).unwrap(),
        input()
    );
    let mut changed = route();
    changed.model.model.push_str("-other");
    assert_eq!(
        for_route(home.path(), &changed, &output()).unwrap(),
        input()
    );
    changed = route();
    changed.api_key = "different-account".into();
    assert_eq!(
        for_route(home.path(), &changed, &output()).unwrap(),
        input()
    );
    changed = route();
    changed.provider.base_url = "https://other.example.com/v1".into();
    assert_eq!(
        for_route(home.path(), &changed, &output()).unwrap(),
        input()
    );
    changed = route();
    changed
        .provider
        .headers
        .insert("x-account".into(), "other".into());
    assert_eq!(
        for_route(home.path(), &changed, &output()).unwrap(),
        input()
    );
    let files = checkpoint_files(home.path());
    assert_eq!(files.len(), 1);
    let serialized = fs::read_to_string(&files[0]).unwrap();
    assert!(!serialized.contains("route-credential-not-transcript"));
    assert!(!serialized.contains("authorization"));
    assert!(!serialized.contains("api.example.com"));
}

#[test]
fn repeated_messages_and_later_turns_are_not_duplicated_or_consumed() {
    let home = tempfile::tempdir().unwrap();
    let original = vec![
        message("user", "same"),
        message("assistant", "first"),
        message("user", "same"),
        message("assistant", "second"),
    ];
    let compacted = vec![
        message("user", "same"),
        message("user", "same"),
        marker("duplicate-text-cipher"),
    ];
    save(home.path(), &route(), &original, &compacted).unwrap();
    let context = message("developer", "new canonical context");
    let mut live = vec![
        compacted[0].clone(),
        context.clone(),
        compacted[1].clone(),
        compacted[2].clone(),
        message("user", "same"),
    ];
    for (index, item) in live.iter_mut().enumerate() {
        item["id"] = json!(format!("assigned-{index}"));
    }
    let restored = for_route(home.path(), &foreign(), &live).unwrap();
    assert_eq!(restored.len(), original.len() + 2);
    assert_eq!(restored[0]["content"], context["content"]);
    assert_eq!(&restored[1..5], original.as_slice());
    assert_eq!(restored[5]["content"], message("user", "same")["content"]);
}

#[test]
fn repeated_compaction_and_reopened_store_keep_original_context() {
    let home = tempfile::tempdir().unwrap();
    save(home.path(), &route(), &input(), &output()).unwrap();
    let mut live = output();
    live.push(message("user", "second window"));
    live.push(message("assistant", "second answer"));
    let second = vec![
        input()[0].clone(),
        message("user", "second window"),
        marker("second-cipher"),
    ];
    save(home.path(), &route(), &live, &second).unwrap();
    let mut expected = input();
    expected.extend_from_slice(&live[2..]);
    assert_eq!(
        for_route(home.path(), &foreign(), &second).unwrap(),
        expected
    );
    for file in checkpoint_files(home.path()) {
        assert!(file.extension().is_some_and(|ext| ext == "json"));
        let value: Value = serde_json::from_slice(&fs::read(file).unwrap()).unwrap();
        assert!(
            !value["input"]
                .as_array()
                .unwrap()
                .iter()
                .any(|i| i["type"] == "compaction")
        );
    }
}

#[test]
fn output_after_the_checkpoint_and_injected_context_are_preserved() {
    let home = tempfile::tempdir().unwrap();
    let compacted = vec![marker("first-cipher"), message("user", "retained tail")];
    save(home.path(), &route(), &input(), &compacted).unwrap();
    let context = message("developer", "context");
    let live = vec![
        compacted[0].clone(),
        context.clone(),
        compacted[1].clone(),
        message("user", "new"),
    ];
    let mut expected = vec![context];
    expected.extend(input());
    expected.push(message("user", "new"));
    assert_eq!(for_route(home.path(), &foreign(), &live).unwrap(), expected);
}

#[test]
fn missing_tampered_or_changed_context_fails_without_silent_loss() {
    let home = tempfile::tempdir().unwrap();
    assert_eq!(
        for_route(home.path(), &route(), &output()).unwrap(),
        output()
    );
    assert!(for_route(home.path(), &foreign(), &output()).is_err());
    assert!(save(home.path(), &route(), &output(), &[marker("new")]).is_err());
    save(home.path(), &route(), &input(), &output()).unwrap();
    assert!(for_route(home.path(), &foreign(), &[marker("opaque-fixture-cipher")]).is_err());
    let files = checkpoint_files(home.path());
    fs::write(&files[0], b"{").unwrap();
    assert!(for_route(home.path(), &foreign(), &output()).is_err());
    assert!(for_route(home.path(), &route(), &output()).is_err());
    fs::remove_file(&files[0]).unwrap();
    save(home.path(), &route(), &input(), &output()).unwrap();
    let mut tampered: Value = serde_json::from_slice(&fs::read(&files[0]).unwrap()).unwrap();
    tampered["origin"] = json!("0".repeat(64));
    fs::write(&files[0], serde_json::to_vec(&tampered).unwrap()).unwrap();
    assert!(for_route(home.path(), &route(), &output()).is_err());
    assert!(for_route(home.path(), &foreign(), &output()).is_err());
}

#[test]
fn failed_writes_and_reused_ciphers_do_not_replace_valid_checkpoints() {
    let home = tempfile::tempdir().unwrap();
    fs::write(home.path().join("axhub"), b"not a directory").unwrap();
    assert!(save(home.path(), &route(), &input(), &output()).is_err());
    fs::remove_file(home.path().join("axhub")).unwrap();
    save(home.path(), &route(), &input(), &output()).unwrap();
    save(home.path(), &route(), &input(), &output()).unwrap();
    assert!(
        save(
            home.path(),
            &route(),
            &[message("user", "different")],
            &output()
        )
        .is_err()
    );
    assert_eq!(
        for_route(home.path(), &foreign(), &output()).unwrap(),
        input()
    );
}

#[test]
fn concurrent_checkpoint_publication_is_atomic_and_idempotent() {
    let home = tempfile::tempdir().unwrap();
    std::thread::scope(|scope| {
        let mut workers = Vec::new();
        for _ in 0..4 {
            let path = home.path();
            workers.push(scope.spawn(move || save(path, &route(), &input(), &output())));
        }
        for worker in workers {
            worker.join().unwrap().unwrap();
        }
    });
    assert_eq!(checkpoint_files(home.path()).len(), 1);
    assert_eq!(
        for_route(home.path(), &foreign(), &output()).unwrap(),
        input()
    );
}

async fn http_fixture(
    status: &str,
    content_type: &str,
    payload: &str,
    extra: &str,
) -> (NativeRequest, tokio::task::JoinHandle<(String, Value)>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nConnection: close\r\n{extra}\r\n{payload}"
    );
    let server = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut bytes = Vec::new();
        let mut buffer = [0u8; 4096];
        let (end, length) = loop {
            let n = socket.read(&mut buffer).await.unwrap();
            assert_ne!(n, 0);
            bytes.extend_from_slice(&buffer[..n]);
            if let Some(index) = bytes.windows(4).position(|b| b == b"\r\n\r\n") {
                let end = index + 4;
                let headers = String::from_utf8_lossy(&bytes[..end]);
                let length = headers
                    .lines()
                    .find_map(|line| {
                        line.to_ascii_lowercase()
                            .strip_prefix("content-length:")
                            .map(|n| n.trim().parse::<usize>().unwrap())
                    })
                    .unwrap();
                break (end, length);
            }
        };
        while bytes.len() < end + length {
            let n = socket.read(&mut buffer).await.unwrap();
            assert_ne!(n, 0);
            bytes.extend_from_slice(&buffer[..n]);
        }
        let headers = String::from_utf8_lossy(&bytes[..end]).to_string();
        let body = serde_json::from_slice(&bytes[end..end + length]).unwrap();
        socket.write_all(response.as_bytes()).await.unwrap();
        socket.shutdown().await.unwrap();
        (headers, body)
    });
    let mut route = route();
    route.provider.base_url = format!("http://{address}/v1");
    (
        NativeRequest {
            route,
            instructions: "native compact fixture".into(),
            input: input(),
            tools: Vec::new(),
            service_tier: None,
            output_schema: None,
        },
        server,
    )
}

#[tokio::test]
async fn native_compact_posts_json_with_auth_and_preserves_returned_items() {
    let payload =
        json!({"id":"cmp_http","object":"response.compaction","output":output()}).to_string();
    let (request, server) =
        http_fixture("200 OK", "application/json; charset=utf-8", &payload, "").await;
    let response = compact(&request).await.unwrap();
    assert_eq!(response.output, output());
    let (headers, body) = server.await.unwrap();
    assert!(headers.starts_with("POST /v1/responses/compact "));
    assert!(
        headers
            .to_ascii_lowercase()
            .contains("accept: application/json")
    );
    assert!(
        headers
            .to_ascii_lowercase()
            .contains("authorization: bearer route-credential-not-transcript")
    );
    assert_eq!(body["input"], json!(input()));
    assert!(body.get("stream").is_none());
    assert!(body.get("tools").is_none());
}

#[tokio::test]
async fn redirects_errors_sse_and_truncation_are_rejected_without_echoing_bodies() {
    for (status, content_type, body, extra) in [
        (
            "307 Temporary Redirect",
            "application/json",
            "echoed-route-credential",
            "Location: https://example.com/credential-sink\r\n",
        ),
        (
            "401 Unauthorized",
            "application/json",
            "route-credential-not-transcript",
            "",
        ),
        ("200 OK", "text/event-stream", "echoed-route-credential", ""),
        ("200 OK", "application/json", "echoed-route-credential", ""),
        ("200 OK", "application/json", "{", "Content-Length: 300\r\n"),
        (
            "200 OK",
            "application/json",
            "{}",
            "Content-Length: 999999999\r\n",
        ),
    ] {
        let (request, server) = http_fixture(status, content_type, body, extra).await;
        let error = compact(&request).await.unwrap_err().to_string();
        assert!(!error.contains("echoed-route-credential"), "{error}");
        assert!(!error.contains("route-credential-not-transcript"), "{error}");
        server.await.unwrap();
    }
}

#[tokio::test]
async fn compact_relay_rejection_retains_redacted_details_and_selects_fallback() {
    for (status, fallback) in [
        ("400 Bad Request", true),
        ("404 Not Found", true),
        ("405 Method Not Allowed", true),
        ("401 Unauthorized", false),
        ("429 Too Many Requests", false),
    ] {
        let payload = r#"{"error":{"message":"compact unsupported: route-credential-not-transcript"}}"#;
        let (request, server) = http_fixture(status, "application/json", payload, "").await;
        let error = compact(&request).await.unwrap_err();
        assert_eq!(axhub_native::compaction::should_fallback(&error), fallback);
        let message = error.to_string();
        assert!(message.contains("compact unsupported: [redacted]"), "{message}");
        assert!(!message.contains("route-credential-not-transcript"), "{message}");
        server.await.unwrap();
    }
}

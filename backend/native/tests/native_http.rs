use axhub_native::config::{Kernel, Model, Provider};
use axhub_native::{NativeEvent, NativeProtocol, NativeRequest, Route};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener,TcpStream},
    sync::mpsc,
};

async fn read_wire(socket: &mut TcpStream) -> (String,Value) {
    let mut bytes=Vec::new();
    let mut buffer=[0u8;4096];
    let end=loop {
        let n=socket.read(&mut buffer).await.unwrap();
        assert_ne!(n,0);
        bytes.extend_from_slice(&buffer[..n]);
        if let Some(index)=bytes.windows(4).position(|value| value==b"\r\n\r\n") {break index+4;}
    };
    let headers=String::from_utf8_lossy(&bytes[..end]).into_owned();
    let length=headers.lines().find_map(|line| line.to_ascii_lowercase()
        .strip_prefix("content-length:").map(|value| value.trim().parse::<usize>().unwrap())).unwrap();
    while bytes.len()<end+length {
        let n=socket.read(&mut buffer).await.unwrap();
        assert_ne!(n,0);bytes.extend_from_slice(&buffer[..n]);
    }
    (headers,serde_json::from_slice(&bytes[end..end+length]).unwrap())
}

async fn fixture(
    protocol: NativeProtocol,
    frames: &str,
) -> (NativeRequest, tokio::task::JoinHandle<(String, Value)>) {
    fixture_with_status(protocol, frames, 200).await
}

async fn fixture_with_status(
    protocol: NativeProtocol,
    frames: &str,
    status: u16,
) -> (NativeRequest, tokio::task::JoinHandle<(String, Value)>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let stream = frames.to_owned();
    let server = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let (headers,body)=read_wire(&mut socket).await;
        socket
            .write_all(
                format!("HTTP/1.1 {status} Fixture\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n").as_bytes(),
            )
            .await
            .unwrap();
        // Deliberately split SSE fields and JSON across TCP packets, including UTF-8.
        for piece in stream.as_bytes().chunks(7) {
            socket.write_all(piece).await.unwrap();
            tokio::task::yield_now().await;
        }
        socket.shutdown().await.unwrap();
        (headers, body)
    });
    let req = NativeRequest {
        route: Route {
            provider: Provider {
                id: "fixture".into(),
                base_url: format!("http://{address}/v1"),
                protocol,
                ..Default::default()
            },
            model: Model {
                model: "fixture-model".into(),
                kernel: Kernel::Claude,
                ..Default::default()
            },
            api_key: "fixture-key".into(),
            instructions: String::new(),
        },
        instructions: "Fixture system".into(),
        input: vec![
            json!({"type":"message","role":"user","content":[{"type":"input_text","text":"test"}]}),
        ],
        tools: axhub_native::kernels::schemas(Kernel::Claude),
        service_tier: None,
            output_schema: None,
    };
    (req, server)
}

#[tokio::test]
async fn adaptive_400_retry_is_once_only_and_keeps_auth_endpoint_and_history() {
    for (none,still_rejected) in [(false,false),(false,true),(true,true)] {
        let (mut req,seed)=fixture(NativeProtocol::AnthropicMessages,"").await;
        // The seed fixture is not used; use its complete request template.
        seed.abort();
        let listener=TcpListener::bind("127.0.0.1:0").await.unwrap();
        req.route.provider.base_url=format!("http://{}/v1",listener.local_addr().unwrap());
        req.route.model.model="claude-sonnet-4-5".into();
        req.route.model.reasoning_effort=Some(if none {"none"} else {"high"}.into());
        req.route.provider.headers.insert("x-route".into(),"fixture-route".into());
        let server=tokio::spawn(async move {
            let mut captured=Vec::new();
            for index in 0..if none {1} else {2} {
                let (mut socket,_)=listener.accept().await.unwrap();
                captured.push(read_wire(&mut socket).await);
                let (status,content)=if index==0||still_rejected {
                    (400,"{\"error\":{\"message\":\"\\\"thinking.type.enabled\\\" is not supported. Use \\\"thinking.type.adaptive\\\"\"}}")
                }else{(200,"event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n")};
                socket.write_all(format!("HTTP/1.1 {status} Fixture\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{content}",content.len()).as_bytes()).await.unwrap();
                socket.shutdown().await.unwrap();
            }
            captured
        });
        let result=collect(req).await;
        let captured=server.await.unwrap();
        assert_eq!(captured.len(),if none {1}else{2});
        assert_eq!(result.iter().any(Result::is_err),still_rejected);
        for (headers,_) in &captured {
            assert!(headers.starts_with("POST /v1/messages "));
            assert!(headers.contains("x-api-key: fixture-key"));
            assert!(headers.contains("x-route: fixture-route"));
        }
        if !none {
            assert_eq!(captured[0].1["thinking"]["type"],"enabled");
            assert_eq!(captured[1].1["thinking"],json!({"type":"adaptive"}));
            assert_eq!(captured[1].1["output_config"]["effort"],"high");
            for key in ["tools","system","messages","max_tokens"] {assert_eq!(captured[0].1[key],captured[1].1[key]);}
        }
    }
}
async fn collect(req: NativeRequest) -> Vec<anyhow::Result<NativeEvent>> {
    let (tx, mut rx) = mpsc::channel(64);
    let worker = tokio::spawn(axhub_native::protocols::stream(req, tx));
    let mut result = Vec::new();
    while let Some(event) = rx.recv().await {
        result.push(event);
    }
    worker.await.unwrap();
    result
}

#[tokio::test]
async fn compaction_override_preserves_all_claude_tiers_and_only_compatible_signatures() {
    for adaptive in [false,true] {
        for tier in ["Auto","None","Minimal","Light","Medium","High","Extra high","Max","Ultra","Persistent"] {
            let (mut req,server)=fixture(NativeProtocol::AnthropicMessages,
                "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n").await;
            req.route.provider.protocol=NativeProtocol::Responses;
            req.route.model.model="[channel-4-5]claude-opus-5-5".into();
            req.route.model.reasoning_effort=Some(tier.into());
            req.route.model.thinking_budget=Some(100000);
            req.route.model.claude_persistent_adaptive=adaptive;
            req.route.model.compaction_protocol_override=Some(NativeProtocol::AnthropicMessages);
            let signed=json!({"protocol":"anthropic","data":[{"type":"thinking","thinking":"prior plan","signature":"fixture-compact-signature"}]});
            req.input.splice(0..0,[
                json!({"type":"reasoning","encrypted_content":format!("axhub-native:{signed}"),"summary":[]}),
                json!({"type":"message","role":"assistant","content":[{"type":"output_text","text":"prior answer"}]}),
                json!({"type":"reasoning","encrypted_content":"responses-only-cipher","summary":[]}),
            ]);
            let home=tempfile::tempdir().unwrap();
            let result=axhub_native::compaction::scope(async {
                req.route=axhub_native::compaction::route(req.route);
                axhub_native::compaction::portable_input(&mut req,home.path()).unwrap();
                collect(req).await
            }).await;
            assert!(result.iter().all(Result::is_ok),"{tier}: {result:?}");
            let (headers,body)=server.await.unwrap();
            assert!(headers.starts_with("POST /v1/messages "));
            assert!(headers.contains("x-api-key: fixture-key"));
            assert!(!body.to_string().contains("responses-only-cipher"));
            assert!(body.to_string().contains("fixture-compact-signature"));
            assert!(body.pointer("/thinking/budget_tokens").is_none());
            if tier=="None" {
                assert!(body.get("thinking").is_none());
                assert!(body.pointer("/output_config/effort").is_none());
            } else {
                assert_eq!(body["thinking"],json!({"type":"adaptive"}));
                let expected=match tier {
                    "Auto"=>None,
                    "Persistent" if adaptive=>None,
                    "Minimal"|"Light"=>Some("low"),
                    "Medium"=>Some("medium"),
                    "High"=>Some("high"),
                    "Extra high"=>Some("xhigh"),
                    _=>Some("max"),
                };
                assert_eq!(body.pointer("/output_config/effort").and_then(Value::as_str),expected);
            }
        }
    }
}

fn without_cache_marks(mut value: Value) -> Value {
    match &mut value {
        Value::Object(object) => {
            object.remove("cache_control");
            for item in object.values_mut() { *item=without_cache_marks(item.take()); }
        }
        Value::Array(items) => for item in items { *item=without_cache_marks(item.take()); },
        _ => {}
    }
    value
}

fn cache_marks(value: &Value) -> usize {
    match value {
        Value::Object(object) => usize::from(object.contains_key("cache_control"))
            + object.values().map(cache_marks).sum::<usize>(),
        Value::Array(items) => items.iter().map(cache_marks).sum(),
        _ => 0,
    }
}

#[tokio::test]
async fn claude_consecutive_wire_prefix_is_identical_with_signed_thinking_tools_and_context_updates() {
    let frames = concat!(
        "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"cache-fixture\",\"usage\":{\"input_tokens\":5,\"cache_read_input_tokens\":3000,\"cache_creation_input_tokens\":295800}}}\n\n",
        "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"thinking\",\"thinking\":\"\"}}\n\n",
        "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"Inspect the fixture\"}}\n\n",
        "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"signature_delta\",\"signature\":\"fixture-signed-thinking\"}}\n\n",
        "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
        "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":1,\"content_block\":{\"type\":\"redacted_thinking\",\"data\":\"fixture-redacted\"}}\n\n",
        "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":1}\n\n",
        "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":2,\"content_block\":{\"type\":\"tool_use\",\"id\":\"fixture-call\",\"name\":\"Read\",\"input\":{\"file_path\":\"fixture.txt\"}}}\n\n",
        "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":2}\n\n",
        "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"tool_use\"},\"usage\":{\"output_tokens\":8}}\n\n",
        "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
    );
    for adaptive in [false,true] {
        let mut history=vec![
            json!({"type":"configuration_update"}),
            json!({"type":"message","role":"developer","content":[{"type":"input_text","text":"Stable project policy"}]}),
            json!({"type":"message","role":"user","content":[{"type":"input_text","text":"Inspect fixture"}]}),
        ];
        let mut previous:Option<Value>=None;
        for index in 0..3 {
            let (mut req, accepted)=fixture(NativeProtocol::AnthropicMessages,frames).await;
            req.route.model.model="anthropic/[route-4-5]claude-opus-5-5".into();
            req.route.model.reasoning_effort=Some("persistent".into());
            req.route.model.claude_persistent_adaptive=adaptive;
            req.route.model.thinking_budget=Some(7000);
            req.route.provider.headers.insert("anthropic-beta".into(),"fixture-cache-beta".into());
            req.input=history.clone();
            if index%2==1 {req.tools.reverse();}
            let results=collect(req).await;
            assert!(results.iter().all(Result::is_ok),"{results:?}");
            assert!(results.iter().any(|event| matches!(event,Ok(NativeEvent::Completed {
                input_tokens:298805,cached_tokens:3000,output_tokens:8,..}))));
            let (headers,body)=accepted.await.unwrap();
            assert!(headers.contains("anthropic-beta: fixture-cache-beta"));
            assert!(headers.contains("x-api-key: fixture-key"));
            assert_eq!(body["thinking"],json!({"type":"adaptive"}));
            assert!(body["system"][0]["text"].as_str().unwrap().contains("Stable project policy"));
            assert_eq!(body.pointer("/output_config/effort").is_none(),adaptive);
            assert!(cache_marks(&body)<=4);
            for message in body["messages"].as_array().unwrap() {
                for block in message["content"].as_array().unwrap() {
                    if matches!(block["type"].as_str(),Some("thinking"|"redacted_thinking")) {
                        assert!(block.get("cache_control").is_none());
                    }
                }
            }
            if let Some(old)=&previous {
                assert_eq!(serde_json::to_vec(&old["tools"]).unwrap(),serde_json::to_vec(&body["tools"]).unwrap());
                assert_eq!(serde_json::to_vec(&old["system"]).unwrap(),serde_json::to_vec(&body["system"]).unwrap());
                let length=old["messages"].as_array().unwrap().len();
                assert_eq!(serde_json::to_vec(&without_cache_marks(old["messages"].clone())).unwrap(),
                    serde_json::to_vec(&without_cache_marks(json!(&body["messages"].as_array().unwrap()[..length]))).unwrap());
                let endpoint=&body["messages"][length-1]["content"].as_array().unwrap().last().unwrap();
                assert_eq!(endpoint["cache_control"],json!({"type":"ephemeral"}));
                assert!(body.to_string().contains("fixture-signed-thinking"));
                assert!(body.to_string().contains("fixture-redacted"));
            }
            previous=Some(body);
            for event in results {
                if let Ok(NativeEvent::Item(mut item))=event {
                    if item["type"]=="function_call" {
                        item["call_id"]=json!(format!("fixture-call-{index}"));
                        item["id"]=json!(format!("fc_fixture-{index}"));
                    }
                    history.push(item);
                }
            }
            history.push(json!({"type":"function_call_output","call_id":format!("fixture-call-{index}"),"output":"fixture output"}));
            // The host appends environment/developer updates after old history.
            history.push(json!({"type":"message","role":"developer","content":[{
                "type":"input_text","text":format!("Environment revision {index}")}]}));
        }
    }
}

#[tokio::test]
async fn ten_efforts_are_verified_at_each_mock_upstream_wire() {
    let tiers = ["Auto", "None", "Minimal", "Light", "Medium", "High", "Extra high", "Max", "Ultra", "Persistent"];
    let openai = [None, Some("none"), Some("low"), Some("low"), Some("medium"), Some("high"), Some("xhigh"), Some("max"), Some("max"), Some("persistent")];
    for (protocol, model) in [
        (NativeProtocol::Responses, "gpt-6.2-sol"),
        (NativeProtocol::ChatCompletions, "gpt-6.2-sol"),
        (NativeProtocol::AnthropicMessages, "claude-sonnet-5-5"),
        (NativeProtocol::AnthropicMessages, "claude-sonnet-4-5"),
        (NativeProtocol::GeminiNative, "gemini-2.5-flash"),
        (NativeProtocol::GeminiNative, "gemini-3-pro-preview"),
        (NativeProtocol::GeminiNative, "gemini-4-hydrogen"),
    ] {
        let frames = match protocol {
            NativeProtocol::Responses => "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r\",\"status\":\"completed\"}}\n\n",
            NativeProtocol::ChatCompletions => "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"ok\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n",
            NativeProtocol::AnthropicMessages => "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n",
            NativeProtocol::GeminiNative => "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"ok\"}]},\"finishReason\":\"STOP\"}]}\n\n",
        };
        for (index, tier) in tiers.iter().enumerate() {
            let (mut req, accepted) = fixture(protocol, frames).await;
            req.route.model.model = model.into();
            req.route.model.reasoning_effort = Some((*tier).into());
            req.route.model.thinking_budget = Some(7000);
            req.route.model.max_output_tokens = Some(8192);
            let results = collect(req).await;
            assert!(results.iter().all(Result::is_ok), "{model}/{tier}: {results:?}");
            let (headers, body) = accepted.await.unwrap();
            assert!(headers.to_ascii_lowercase().contains(if protocol == NativeProtocol::AnthropicMessages {
                "x-api-key: fixture-key"
            } else if protocol == NativeProtocol::GeminiNative {
                "x-goog-api-key: fixture-key"
            } else {
                "authorization: bearer fixture-key"
            }));
            match protocol {
                NativeProtocol::Responses | NativeProtocol::ChatCompletions => {
                    let actual = if protocol == NativeProtocol::Responses {
                        body.pointer("/reasoning/effort")
                    } else { body.get("reasoning_effort") };
                    assert_eq!(actual.and_then(Value::as_str), openai[index], "{model}/{tier}");
                }
                NativeProtocol::AnthropicMessages => {
                    if index == 1 || (index == 0 && model.contains("4-5")) {
                        assert!(body.get("thinking").is_none() && body.get("output_config").is_none());
                    } else if model.contains("4-5") {
                        assert_eq!(body["thinking"]["type"], "enabled");
                        assert_eq!(body["thinking"]["budget_tokens"], match index {2=>1024,3=>2048,4=>4096,_=>6144});
                    } else {
                        assert_eq!(body["thinking"], json!({"type":"adaptive"}));
                        let expected = [None,None,Some("low"),Some("low"),Some("medium"),Some("high"),Some("xhigh"),Some("max"),Some("max"),Some("max")][index];
                        assert_eq!(body.pointer("/output_config/effort").and_then(Value::as_str), expected);
                    }
                }
                NativeProtocol::GeminiNative => {
                    let thinking = body.pointer("/generationConfig/thinkingConfig");
                    if index == 0 { assert!(thinking.is_none()); }
                    else if model.contains("2.5") {
                        assert_eq!(thinking.unwrap()["thinkingBudget"], match index {1=>0,2=>1024,3=>2048,4=>4096,_=>6144});
                    } else {
                        let expected = if model.contains("hydrogen") {
                            match index {1..=3=>"low",4=>"medium",5=>"high",_=>"xhigh"}
                        } else {if index<=3 {"low"} else {"high"}};
                        assert_eq!(thinking.unwrap()["thinkingLevel"], expected, "{model}/{tier}");
                    }
                }
            }
        }
    }
    for enabled in [false,true] {
        let (mut req, accepted) = fixture(NativeProtocol::AnthropicMessages,
            "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n").await;
        req.route.model.model = "claude-sonnet-5-5".into();
        req.route.model.reasoning_effort = Some("persistent".into());
        req.route.model.claude_persistent_adaptive = enabled;
        assert!(collect(req).await.iter().all(Result::is_ok));
        let (_, body) = accepted.await.unwrap();
        assert_eq!(body["thinking"], json!({"type":"adaptive"}));
        assert_eq!(body.get("output_config").is_none(), enabled);
        if !enabled { assert_eq!(body["output_config"]["effort"], "max"); }
    }
}

#[tokio::test]
async fn guardian_chat_relay_rejects_schema_then_returns_a_denial_in_json_mode() {
    let frames = concat!(
        "data: {\"id\":\"review\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"{\\\"outcome\\\":\\\"deny\\\"}\"},\"finish_reason\":\"stop\"}]}\n\n",
        "data: [DONE]\n\n",
    );
    let (mut req, accepted) = fixture(NativeProtocol::ChatCompletions, frames).await;
    let target = req.route.provider.base_url.clone();
    let relay = TcpListener::bind("127.0.0.1:0").await.unwrap();
    req.route.provider.base_url = format!("http://{}/v1", relay.local_addr().unwrap());
    req.output_schema = Some(json!({"type":"object","properties":{
        "outcome":{"type":"string"},"risk_level":{"type":"string"},
        "user_authorization":{"type":"string"}
    }}));
    // Forward the retry into the regular SSE fixture. The first request gets
    // rejected before any stream event or side effect.
    let proxy = tokio::spawn(async move {
        let (mut first, _) = relay.accept().await.unwrap();
        let mut request = Vec::new();
        let mut chunk = [0u8; 4096];
        while !request.windows(4).any(|bytes| bytes == b"\r\n\r\n") {
            let n = first.read(&mut chunk).await.unwrap();
            assert!(n > 0);
            request.extend_from_slice(&chunk[..n]);
        }
        let end = request.windows(4).position(|bytes| bytes == b"\r\n\r\n").unwrap() + 4;
        let length: usize = String::from_utf8_lossy(&request[..end]).lines()
            .find_map(|line| line.to_ascii_lowercase().strip_prefix("content-length:")
                .map(|value| value.trim().parse().unwrap())).unwrap();
        while request.len() < end + length {
            let n = first.read(&mut chunk).await.unwrap();
            assert!(n > 0);
            request.extend_from_slice(&chunk[..n]);
        }
        let first_body: Value = serde_json::from_slice(&request[end..end + length]).unwrap();
        assert_eq!(first_body["response_format"]["type"], "json_schema");
        let body = r#"{"error":{"message":"response_format json_schema is not supported"}}"#;
        first.write_all(format!("HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).await.unwrap();
        first.shutdown().await.unwrap();
        drop(first);
        let (mut retry, _) = relay.accept().await.unwrap();
        let address = target.trim_start_matches("http://").trim_end_matches("/v1");
        let mut upstream = tokio::net::TcpStream::connect(address).await.unwrap();
        tokio::io::copy_bidirectional(&mut retry, &mut upstream).await.unwrap();
    });
    let events = tokio::time::timeout(std::time::Duration::from_secs(5), collect(req)).await.unwrap();
    assert!(events.iter().all(Result::is_ok), "{events:?}");
    assert!(events.iter().any(|event| matches!(event, Ok(NativeEvent::Text(text)) if text.contains("\"deny\""))));
    let (_, body) = accepted.await.unwrap();
    assert_eq!(body["response_format"]["type"], "json_object");
    assert!(body["messages"][0]["content"].as_str().unwrap().starts_with("Fixture system"));
    proxy.await.unwrap();
}

#[tokio::test]
async fn http_failure_preserves_message_model_path_and_retry_classification() {
    use axhub_native::protocols::{ProviderHttpError, retryable_error};
    for status in [400, 401, 404, 422, 429, 500, 503] {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buffer = [0u8; 65536];
            let count = socket.read(&mut buffer).await.unwrap();
            let sent = String::from_utf8_lossy(&buffer[..count]);
            assert!(sent.contains("/v1/chat/completions"));
            let body =
                r#"{"error":{"message":"Unknown model deepseek-v4.1-flash; echoed fixture-key"}}"#;
            socket.write_all(format!(
                "HTTP/1.1 {status} Error\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()
            ).as_bytes()).await.unwrap();
        });
        let req = NativeRequest {
            route: Route {
                provider: Provider {
                    base_url: format!("http://{address}/v1"),
                    protocol: NativeProtocol::ChatCompletions,
                    ..Default::default()
                },
                model: Model {
                    model: "deepseek-v4.1-flash".into(),
                    ..Default::default()
                },
                api_key: "fixture-key".into(),
                instructions: String::new(),
            },
            instructions: String::new(),
            input: vec![],
            tools: vec![],
            service_tier: None,
            output_schema: None,
        };
        let events = collect(req).await;
        let error = events.into_iter().find_map(Result::err).unwrap();
        assert_eq!(retryable_error(&error), status == 429 || status >= 500);
        let typed = error.downcast_ref::<ProviderHttpError>().unwrap();
        assert_eq!(typed.status, status);
        assert!(typed.detail.contains("deepseek-v4.1-flash"));
        assert!(!typed.detail.contains("fixture-key"));
        assert!(typed.endpoint.ends_with("/v1/chat/completions"));
        server.await.unwrap();
    }
}

#[tokio::test]
async fn responses_persistent_rejection_keeps_body_and_never_downgrades() {
    use axhub_native::protocols::{ProviderHttpError, retryable_error};
    let body = r#"{"error":{"message":"persistent is unsupported","param":"reasoning.effort"}}"#;
    let (mut req, server) = fixture_with_status(NativeProtocol::Responses, body, 400).await;
    req.route.model.reasoning_effort = Some("persistent".into());
    let mut results = collect(req).await.into_iter();
    let error = results.next().unwrap().unwrap_err();
    assert!(results.next().is_none());
    assert!(!retryable_error(&error));
    let rejection = error.downcast_ref::<ProviderHttpError>().unwrap();
    assert_eq!(rejection.status, 400);
    assert_eq!(rejection.detail, body);
    let (_, sent) = server.await.unwrap();
    assert_eq!(sent["reasoning"]["effort"], "persistent");
}

#[tokio::test]
async fn responses_native_http_preserves_items_and_usage() {
    let frames = concat!(
        "event: response.created\ndata: {\"type\":\"response.created\",\"response\":{\"id\":\"r1\"}}\n\n",
        "event: response.output_item.added\ndata: {\"type\":\"response.output_item.added\",\"item\":{\"type\":\"message\",\"id\":\"m1\",\"role\":\"assistant\",\"content\":[]}}\n\n",
        "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"你好\"}\n\n",
        "event: response.output_item.done\ndata: {\"type\":\"response.output_item.done\",\"item\":{\"type\":\"message\",\"id\":\"m1\",\"role\":\"assistant\",\"content\":[{\"type\":\"output_text\",\"text\":\"你好\"}]}}\n\n",
        "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"r1\",\"usage\":{\"input_tokens\":4,\"output_tokens\":2}}}\n\n"
    );
    let (req, server) = fixture(NativeProtocol::Responses, frames).await;
    let result = collect(req).await;
    assert!(result.iter().all(Result::is_ok));
    assert!(
        result
            .iter()
            .any(|e| matches!(e,Ok(NativeEvent::Text(t)) if t=="你好"))
    );
    assert!(matches!(
        result.last().unwrap(),
        Ok(NativeEvent::Completed {
            input_tokens: 4,
            output_tokens: 2,
            ..
        })
    ));
    let (headers, body) = server.await.unwrap();
    assert!(headers.starts_with("POST /v1/responses "));
    assert!(
        headers
            .to_lowercase()
            .contains("authorization: bearer fixture-key")
    );
    assert_eq!(body["instructions"], "Fixture system");
}

#[tokio::test]
async fn chat_native_http_streams_thinking_before_text_and_keeps_terminal_usage() {
    let frames = concat!(
        "data: {\"id\":\"c1\",\"choices\":[{\"index\":0,\"delta\":{\"reasoning_content\":\"plan\"}}]}\n\n",
        "data: {\"id\":\"c1\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"done\"},\"finish_reason\":\"stop\"}]}\n\n",
        "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":5,\"completion_tokens\":2,\"prompt_tokens_details\":{\"cached_tokens\":3}}}\n\n",
        "data: [DONE]\n\n"
    );
    let (req, server) = fixture(NativeProtocol::ChatCompletions, frames).await;
    let result = collect(req).await;
    assert!(result.iter().all(Result::is_ok));
    let types = result
        .iter()
        .filter_map(|e| match e.as_ref().unwrap() {
            NativeEvent::ItemAdded(i) => Some(format!("start:{}", i["type"].as_str().unwrap())),
            NativeEvent::Item(i) => Some(format!("done:{}", i["type"].as_str().unwrap())),
            _ => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(
        types,
        [
            "start:reasoning",
            "done:reasoning",
            "start:message",
            "done:message"
        ]
    );
    assert!(matches!(
        result.last().unwrap(),
        Ok(NativeEvent::Completed {
            input_tokens: 5,
            cached_tokens: 3,
            ..
        })
    ));
    let (headers, body) = server.await.unwrap();
    assert!(headers.starts_with("POST /v1/chat/completions "));
    assert_eq!(body["messages"][0]["role"], "system");
}

#[tokio::test]
async fn anthropic_native_http_retains_signature_and_cache_breakpoints() {
    let frames = concat!(
        "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"a1\",\"usage\":{\"input_tokens\":7,\"cache_read_input_tokens\":3}}}\n\n",
        "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"thinking\",\"thinking\":\"\"}}\n\n",
        "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"plan\"}}\n\n",
        "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"signature_delta\",\"signature\":\"opaque\"}}\n\n",
        "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
        "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":1,\"content_block\":{\"type\":\"tool_use\",\"id\":\"tool1\",\"name\":\"Read\",\"input\":{}}}\n\n",
        "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"{\\\"file_path\\\":\\\"a.txt\\\"}\"}}\n\n",
        "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":1}\n\n",
        "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"tool_use\"},\"usage\":{\"output_tokens\":9}}\n\n",
        "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
    );
    let (req, server) = fixture(NativeProtocol::AnthropicMessages, frames).await;
    let result = collect(req).await;
    assert!(result.iter().all(Result::is_ok));
    assert!(result.iter().any(|e|matches!(e,Ok(NativeEvent::Item(i)) if i["type"]=="reasoning"&&i["encrypted_content"].as_str().unwrap().contains("opaque"))));
    assert!(
        result
            .iter()
            .any(|e| matches!(e,Ok(NativeEvent::Item(i)) if i["name"]=="Read"))
    );
    let (headers, body) = server.await.unwrap();
    assert!(headers.starts_with("POST /v1/messages "));
    assert!(headers.to_lowercase().contains("x-api-key: fixture-key"));
    assert_eq!(body["system"][0]["cache_control"]["type"], "ephemeral");
}

#[tokio::test]
async fn gemini_native_http_keeps_function_and_signature() {
    let frames = "data: {\"responseId\":\"g1\",\"candidates\":[{\"index\":0,\"content\":{\"parts\":[{\"functionCall\":{\"name\":\"Read\",\"args\":{\"file_path\":\"a.txt\"}},\"thoughtSignature\":\"opaque\"}]},\"finishReason\":\"STOP\"}],\"usageMetadata\":{\"promptTokenCount\":6,\"candidatesTokenCount\":2}}\n\n";
    let (req, server) = fixture(NativeProtocol::GeminiNative, frames).await;
    let result = collect(req).await;
    assert!(result.iter().all(Result::is_ok));
    assert!(result.iter().any(|e|matches!(e,Ok(NativeEvent::Item(i)) if i["name"]=="Read"&&i["encrypted_content"].as_str().unwrap().contains("opaque"))));
    let (headers, body) = server.await.unwrap();
    assert!(headers.starts_with("POST /v1/models/fixture-model:streamGenerateContent?alt=sse "));
    assert!(
        headers
            .to_lowercase()
            .contains("x-goog-api-key: fixture-key")
    );
    assert!(body["tools"][0]["functionDeclarations"].is_array());
}

#[tokio::test]
async fn truncated_stream_is_an_error_not_a_successful_turn() {
    let (req, server) = fixture(
        NativeProtocol::ChatCompletions,
        "data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n",
    )
    .await;
    let result = collect(req).await;
    assert!(result.last().unwrap().is_err());
    assert!(
        !result
            .iter()
            .any(|e| matches!(e, Ok(NativeEvent::Completed { .. })))
    );
    server.await.unwrap();
}

#[tokio::test]
async fn claude_five_adaptive_wire_body_has_exact_effort_and_no_budget() {
    for (selected, expected) in [("minimal", Some("low")), ("low", Some("low")),
        ("medium", Some("medium")), ("high", Some("high")), ("xhigh", Some("xhigh")),
        ("max", Some("max")), ("persistent", Some("max")), ("none", None)] {
        let frames = concat!(
            "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"a1\",\"usage\":{\"input_tokens\":1}}}\n\n",
            "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
        );
        let (mut request, server) = fixture(NativeProtocol::AnthropicMessages, frames).await;
        request.route.model.model = "claude-opus-5-5".into();
        request.route.model.reasoning_effort = Some(selected.into());
        request.route.model.thinking_budget = Some(4096);
        let events = collect(request).await;
        assert!(events.iter().all(Result::is_ok));
        let (headers, body) = server.await.unwrap();
        assert!(headers.starts_with("POST /v1/messages "));
        assert!(!body.to_string().contains("budget_tokens"));
        if let Some(effort) = expected {
            assert_eq!(body["thinking"], json!({"type":"adaptive"}));
            assert_eq!(body["output_config"], json!({"effort":effort}));
        } else {
            assert!(body.get("thinking").is_none());
            assert!(body.get("output_config").is_none());
        }
    }
}

#[tokio::test]
async fn anthropic_wire_normalizes_every_tool_root_and_keeps_consecutive_prefixes_identical() {
    let frames="event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n";
    let schema=json!({"oneOf":[
        {"properties":{"common":{"type":"string"},"left":{"type":"string"}},"required":["common","left"]},
        {"properties":{"common":{"type":"string"},"right":{"type":"integer"}},"required":["common","right"]}
    ],"not":{"properties":{"unused":{"type":"boolean"}}}});
    let mut previous=None;
    for index in 0..2{
        let (mut request,server)=fixture(NativeProtocol::AnthropicMessages,frames).await;
        request.route.model.model="claude-sonnet-5-6".into();
        request.tools=vec![json!({"type":"function","name":"mcp__fixture","parameters":schema}),
            json!({"type":"namespace","name":"functions","tools":[{"type":"function","name":"builtin","parameters":{"allOf":[schema]}}]})];
        if index==1{request.input.push(json!({"type":"message","role":"assistant","content":[{"type":"output_text","text":"ok"}]}));
            request.input.push(json!({"type":"message","role":"user","content":[{"type":"input_text","text":"again"}]}));}
        assert!(collect(request).await.iter().all(Result::is_ok));
        let (headers,body)=server.await.unwrap();
        assert!(headers.starts_with("POST /v1/messages "));
        for tool in body["tools"].as_array().unwrap(){
            let root=&tool["input_schema"];assert_eq!(root["type"],"object");assert!(root["properties"].is_object());
            for key in ["oneOf","allOf","anyOf","not"]{assert!(root.get(key).is_none());}
            assert_eq!(root["required"],json!(["common"]));
        }
        let serialized=serde_json::to_vec(&body["tools"]).unwrap();
        if let Some(previous)=previous{assert_eq!(previous,serialized);}
        previous=Some(serialized);
    }
}

#[tokio::test]
async fn blank_and_explicit_output_caps_are_verified_on_all_four_http_wires() {
    for protocol in [NativeProtocol::Responses,NativeProtocol::ChatCompletions,NativeProtocol::AnthropicMessages,NativeProtocol::GeminiNative] {
        let frames=match protocol {
            NativeProtocol::Responses=>"data: {\"type\":\"response.completed\",\"response\":{\"id\":\"fixture\",\"status\":\"completed\"}}\n\n",
            NativeProtocol::ChatCompletions=>"data: {\"choices\":[{\"delta\":{\"content\":\"ok\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n",
            NativeProtocol::AnthropicMessages=>"event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n",
            NativeProtocol::GeminiNative=>"data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"ok\"}]},\"finishReason\":\"STOP\"}]}\n\n",
        };
        for limit in [None,Some(24000)]{
            let (mut request,server)=fixture(protocol,frames).await;
            request.route.model.model="claude-sonnet-5-6".into();
            request.route.model.max_output_tokens=limit;
            assert!(collect(request).await.iter().all(Result::is_ok));
            let (_,body)=server.await.unwrap();
            let field=match protocol {
                NativeProtocol::Responses=>body.get("max_output_tokens"),
                NativeProtocol::ChatCompletions=>body.get("max_tokens"),
                NativeProtocol::AnthropicMessages=>body.get("max_tokens"),
                NativeProtocol::GeminiNative=>body["generationConfig"].get("maxOutputTokens"),
            };
            if let Some(limit)=limit{assert_eq!(field,Some(&json!(limit)));}
            else if protocol==NativeProtocol::AnthropicMessages{assert!(field.unwrap().as_u64().unwrap()>8192);}
            else{assert!(field.is_none());}
        }
    }
}

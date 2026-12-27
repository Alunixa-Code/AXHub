use axhub_native::config::{Kernel, Model, Provider};
use axhub_native::protocols::Decoder;
use axhub_native::{NativeEvent, NativeProtocol, NativeRequest, Route};
use serde_json::{Value, json};

const CHUNKS: [&str; 10] = [
    "抱歉", ",", "刚才确实不太", "正常", "。", "现在", "我会", "连续", "回答", "。",
];

fn decoder(protocol: NativeProtocol) -> Decoder {
    Decoder::new(&NativeRequest {
        route: Route {
            provider: Provider { protocol, ..Default::default() },
            model: Model { model: "stream-fixture".into(), kernel: Kernel::Codex, ..Default::default() },
            api_key: String::new(),
            instructions: String::new(),
        },
        instructions: String::new(),
        input: vec![],
        tools: vec![],
        service_tier: None,
        output_schema: None,
    })
}

fn feed(decoder: &mut Decoder, events: &mut Vec<NativeEvent>, value: Value) {
    events.extend(decoder.feed("", &value.to_string()).unwrap());
}

fn assert_one_message(events: &[NativeEvent], context: &str) {
    let started: Vec<_> = events.iter().filter_map(|event| match event {
        NativeEvent::ItemAdded(item) if item["type"] == "message" => Some(item),
        _ => None,
    }).collect();
    let completed: Vec<_> = events.iter().filter_map(|event| match event {
        NativeEvent::Item(item) if item["type"] == "message" => Some(item),
        _ => None,
    }).collect();
    assert_eq!(started.len(), 1, "{context}: message starts: {started:?}");
    assert_eq!(completed.len(), 1, "{context}: message completions: {completed:?}");
    assert_eq!(started[0]["id"], completed[0]["id"], "{context}: stable item ID");
    assert!(!started[0]["id"].as_str().unwrap().is_empty());
    assert_eq!(completed[0]["content"][0]["text"], CHUNKS.concat(), "{context}");
    let deltas: Vec<_> = events.iter().filter_map(|event| match event {
        NativeEvent::Text(text) => Some(text.as_str()),
        _ => None,
    }).collect();
    assert_eq!(deltas, CHUNKS, "{context}: stream all ten deltas continuously");
    assert_eq!(events.iter().filter(|event| matches!(event, NativeEvent::Completed { .. })).count(), 1);
    assert!(!events.iter().any(|event| matches!(event, NativeEvent::Thinking(text) if text.is_empty())),
        "{context}: empty reasoning must be a no-op");
}

#[test]
fn deepseek_empty_siblings_do_not_split_chat_text() {
    for sibling in [
        json!({"reasoning_content":""}),
        json!({"reasoning_content":null,"reasoning":""}),
        json!({"reasoning_content":"","reasoning":null}),
        json!({"reasoning_content":null,"reasoning":null}),
        json!({"reasoning":""}),
    ] {
        let mut decoder = decoder(NativeProtocol::ChatCompletions);
        let mut events = vec![];
        feed(&mut decoder, &mut events, json!({"id":"initial","choices":[{"index":0,"delta":{"reasoning_content":"先检查","content":null}}]}));
        for (index, text) in CHUNKS.iter().enumerate() {
            let mut delta = sibling.clone();
            delta["role"] = json!("assistant");
            delta["content"] = json!(text);
            delta["tool_calls"] = json!([]);
            let mut frame = json!({"choices":[{"index":0,"delta":delta}]});
            if index % 2 == 0 { frame["id"] = json!(format!("relay-{index}")); }
            feed(&mut decoder, &mut events, frame);
            feed(&mut decoder, &mut events, json!({"choices":[],"usage":{"prompt_tokens":20,"completion_tokens":index+1}}));
            feed(&mut decoder, &mut events, json!({"choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[]}}]}));
        }
        feed(&mut decoder, &mut events, json!({"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}));
        events.extend(decoder.feed("", "[DONE]").unwrap());
        assert_one_message(&events, &sibling.to_string());
    }
}

#[test]
fn anthropic_empty_thinking_and_metadata_do_not_split_text() {
    let mut decoder = decoder(NativeProtocol::AnthropicMessages);
    let mut events = vec![];
    feed(&mut decoder, &mut events, json!({"type":"message_start","message":{"id":"message","usage":{"input_tokens":20}}}));
    feed(&mut decoder, &mut events, json!({"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}));
    feed(&mut decoder, &mut events, json!({"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"先检查"}}));
    feed(&mut decoder, &mut events, json!({"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"opaque-signature"}}));
    feed(&mut decoder, &mut events, json!({"type":"content_block_stop","index":0}));
    for (index, text) in CHUNKS.iter().enumerate() {
        // Adjacent text blocks are still one contiguous assistant segment.
        let block = index * 2 + 1;
        feed(&mut decoder, &mut events, json!({"type":"content_block_start","index":block,"content_block":{"type":"text","text":""}}));
        feed(&mut decoder, &mut events, json!({"type":"content_block_delta","index":block,"delta":{"type":"thinking_delta","thinking":""}}));
        feed(&mut decoder, &mut events, json!({"type":"ping"}));
        feed(&mut decoder, &mut events, json!({"type":"message_delta","delta":{},"usage":{"output_tokens":index+1}}));
        feed(&mut decoder, &mut events, json!({"type":"content_block_delta","index":block,"delta":{"type":"text_delta","text":text}}));
        feed(&mut decoder, &mut events, json!({"type":"content_block_stop","index":block}));
    }
    feed(&mut decoder, &mut events, json!({"type":"message_stop"}));
    assert_one_message(&events, "Anthropic");
    let reasoning = events.iter().find_map(|event| match event {
        NativeEvent::Item(item) if item["type"] == "reasoning" => Some(item),
        _ => None,
    }).unwrap();
    assert!(reasoning["encrypted_content"].as_str().unwrap().contains("opaque-signature"));
}

#[test]
fn gemini_empty_thoughts_do_not_split_text() {
    let mut decoder = decoder(NativeProtocol::GeminiNative);
    let mut events = vec![];
    feed(&mut decoder, &mut events, json!({"candidates":[{"content":{"parts":[{"thought":true,"text":"先检查"}]}}]}));
    for (index, text) in CHUNKS.iter().enumerate() {
        feed(&mut decoder, &mut events, json!({"responseId":format!("relay-{index}"),"candidates":[{"index":0,"content":{"role":"model","parts":[
            {"thought":true,"text":""},{"text":null},{"text":text},{"thoughtSignature":"opaque-metadata"}
        ]}}]}));
        feed(&mut decoder, &mut events, json!({"usageMetadata":{"promptTokenCount":20,"candidatesTokenCount":index+1}}));
    }
    feed(&mut decoder, &mut events, json!({"candidates":[{"finishReason":"STOP"}]}));
    assert_one_message(&events, "Gemini");
}

#[test]
fn responses_empty_reasoning_and_metadata_do_not_split_text() {
    let mut decoder = decoder(NativeProtocol::Responses);
    let mut events = vec![];
    feed(&mut decoder, &mut events, json!({"type":"response.created","response":{"id":"response"}}));
    feed(&mut decoder, &mut events, json!({"type":"response.output_item.added","item":{"type":"message","id":"stable-message","role":"assistant","content":[]},"output_index":0}));
    for (index, text) in CHUNKS.iter().enumerate() {
        feed(&mut decoder, &mut events, json!({"type":"response.reasoning_summary_text.delta","delta":"","output_index":1}));
        feed(&mut decoder, &mut events, json!({"type":"response.in_progress","response":{"id":format!("relay-{index}")}}));
        feed(&mut decoder, &mut events, json!({"type":"response.output_text.delta","delta":text,"output_index":0,"content_index":0}));
    }
    feed(&mut decoder, &mut events, json!({"type":"response.output_item.done","item":{"type":"message","id":"stable-message","role":"assistant","content":[{"type":"output_text","text":CHUNKS.concat()}]},"output_index":0}));
    feed(&mut decoder, &mut events, json!({"type":"response.completed","response":{"id":"response","usage":{"input_tokens":20,"output_tokens":10}}}));
    assert_one_message(&events, "Responses");
}

#[test]
fn real_reasoning_transitions_close_text_once_and_preserve_the_fallback_field() {
    let mut decoder = decoder(NativeProtocol::ChatCompletions);
    let mut events = vec![];
    for delta in [
        json!({"content":"before"}),
        json!({"reasoning_content":"","reasoning":"real thought"}),
        json!({"content":"after"}),
    ] {
        feed(&mut decoder, &mut events, json!({"choices":[{"delta":delta}]}));
    }
    events.extend(decoder.feed("", "[DONE]").unwrap());
    let completed: Vec<_> = events.iter().filter_map(|event| match event {
        NativeEvent::Item(item) => Some(item),
        _ => None,
    }).collect();
    assert_eq!(completed.iter().map(|item| item["type"].as_str().unwrap()).collect::<Vec<_>>(),
        ["message", "reasoning", "message"]);
    assert_eq!(completed[0]["content"][0]["text"], "before");
    assert_eq!(completed[1]["summary"][0]["text"], "real thought");
    assert_eq!(completed[2]["content"][0]["text"], "after");
    assert_ne!(completed[0]["id"], completed[2]["id"]);
}

#[test]
fn chat_finish_without_done_preserves_usage_and_ignores_late_text() {
    let mut decoder = decoder(NativeProtocol::ChatCompletions);
    let mut events = vec![];
    for text in CHUNKS {
        feed(&mut decoder, &mut events, json!({"choices":[{"delta":{"content":text}}]}));
    }
    feed(&mut decoder, &mut events, json!({"choices":[{"delta":{},"finish_reason":"stop"}]}));
    feed(&mut decoder, &mut events, json!({"choices":[],"usage":{"prompt_tokens":20,"completion_tokens":10}}));
    feed(&mut decoder, &mut events, json!({"choices":[{"delta":{"content":"late text"}}]}));
    events.extend(decoder.end_of_stream().unwrap());
    assert_one_message(&events, "Chat finish_reason + EOF");
    assert!(matches!(events.last(), Some(NativeEvent::Completed {input_tokens:20,output_tokens:10,..})));
    assert!(decoder.feed("", "[DONE]").unwrap().is_empty());
    assert!(decoder.feed("", "late transport garbage").unwrap().is_empty());
    assert!(decoder.end_of_stream().unwrap().is_empty());
}

#[test]
fn unexpected_disconnect_is_still_an_error_for_every_protocol() {
    for protocol in [
        NativeProtocol::ChatCompletions, NativeProtocol::Responses,
        NativeProtocol::AnthropicMessages, NativeProtocol::GeminiNative,
    ] {
        assert!(decoder(protocol).end_of_stream().is_err(), "{protocol:?}");
    }
}

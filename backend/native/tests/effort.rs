use axhub_native::config::{HubConfig, Kernel, Model, Provider};
use axhub_native::protocols::prepare;
use axhub_native::{NativeProtocol, NativeRequest, Route};
use serde_json::{Value, json};

fn payload(protocol: NativeProtocol, kernel: Kernel, model: &str, effort: &str) -> Value {
    prepare(&NativeRequest {
        route: Route {
            provider: Provider {
                base_url: "http://127.0.0.1:8317/v1".into(),
                protocol,
                ..Default::default()
            },
            model: Model {
                model: model.into(),
                kernel,
                reasoning_effort: Some(effort.into()),
                thinking_budget: Some(7000),
                max_output_tokens: Some(8192),
                ..Default::default()
            },
            api_key: String::new(),
            instructions: String::new(),
        },
        instructions: String::new(),
        input: vec![json!({"type":"message","role":"user","content":[{"type":"input_text","text":"Edited message"}]})],
        tools: vec![],
        service_tier: None,
            output_schema: None,
    })
    .unwrap()
    .body
}

#[test]
fn composer_effort_is_legal_for_every_chat_kernel() {
    for kernel in [Kernel::Codex, Kernel::Claude, Kernel::Dsh] {
        for (selected, expected) in [
            ("minimal", "low"),
            ("low", "low"),
            ("medium", "medium"),
            ("high", "high"),
            ("xhigh", "high"),
            ("extra high", "high"),
            ("max", "high"),
            ("ultra", "high"),
            ("persistent", "high"),
        ] {
            let body = payload(NativeProtocol::ChatCompletions, kernel, "deepseek-reasoner", selected);
            assert_eq!(body["reasoning_effort"], expected);
            assert_eq!(body["model"], "deepseek-reasoner");
            assert!(body["messages"].as_array().unwrap().iter().any(|message|
                message["role"] == "user" && message["content"][0]["text"] == "Edited message"
            ));
        }
        let body = payload(NativeProtocol::ChatCompletions, kernel, "deepseek-chat", "none");
        assert!(body.get("reasoning_effort").is_none());
    }
}

#[test]
fn claude_highest_levels_use_adaptive_thinking_without_budget_or_ultra() {
    for effort in ["xhigh", "extra high", "max", "ultra"] {
        let body = payload(NativeProtocol::AnthropicMessages, Kernel::Claude, "claude-opus-4-6", effort);
        assert_eq!(body["thinking"], json!({"type":"adaptive"}));
        assert_eq!(body["output_config"], json!({"effort":if matches!(effort, "max" | "ultra") {"max"} else {"high"}}));
        assert!(!body.to_string().contains("ultra"));
    }
    let low = payload(NativeProtocol::AnthropicMessages, Kernel::Claude, "claude-sonnet-4-6", "low");
    assert_eq!(low["output_config"]["effort"], "low");
    let disabled = payload(NativeProtocol::AnthropicMessages, Kernel::Claude, "claude-sonnet-4-6", "none");
    assert_eq!(disabled["thinking"]["type"], "disabled");
    let legacy = payload(NativeProtocol::AnthropicMessages, Kernel::Claude, "claude-sonnet-4", "low");
    assert_eq!(legacy["thinking"]["budget_tokens"], 2048);
}

#[test]
fn all_picker_stops_resolve_per_protocol() {
    for (selected, gpt, deepseek, claude, gemini) in [
        ("minimal", "low", "low", "low", "minimal"),
        ("low", "low", "low", "low", "low"),
        ("medium", "medium", "high", "medium", "medium"),
        ("high", "high", "high", "high", "high"),
        ("xhigh", "xhigh", "high", "high", "high"),
        ("max", "xhigh", "max", "max", "high"),
        ("ultra", "xhigh", "max", "max", "high"),
        ("persistent", "persistent", "max", "max", "high"),
    ] {
        assert_eq!(payload(NativeProtocol::Responses, Kernel::Codex, "gpt-5.4", selected)["reasoning"]["effort"], gpt);
        assert_eq!(payload(NativeProtocol::ChatCompletions, Kernel::Dsh, "deepseek-v4-pro", selected)["reasoning_effort"], deepseek);
        assert_eq!(payload(NativeProtocol::AnthropicMessages, Kernel::Claude, "claude-opus-4-6", selected)["output_config"]["effort"], claude);
        assert_eq!(payload(NativeProtocol::GeminiNative, Kernel::Agy, "gemini-3-flash-preview", selected)["generationConfig"]["thinkingConfig"]["thinkingLevel"], gemini);
    }
}

#[test]
fn responses_and_gemini_translate_highest_effort_to_supported_wire_values() {
    for effort in ["max", "ultra"] {
        let gpt = payload(NativeProtocol::Responses, Kernel::Codex, "gpt-5.4", effort);
        assert_eq!(gpt["reasoning"]["effort"], "xhigh");
        let compatible = payload(NativeProtocol::Responses, Kernel::Dsh, "deepseek-reasoner", effort);
        assert_eq!(compatible["reasoning"]["effort"], "high");
        let gemini = payload(NativeProtocol::GeminiNative, Kernel::Codex, "gemini-3-pro", effort);
        assert_eq!(gemini["generationConfig"]["thinkingConfig"]["thinkingLevel"], "high");
    }
}

#[test]
fn legacy_model_configuration_cannot_override_the_composer() {
    let cfg = HubConfig {
        providers: vec![Provider {
            id: "p".into(),
            base_url: "https://example.test/v1".into(),
            ..Default::default()
        }],
        models: vec![Model {
            id: "m".into(),
            provider_id: "p".into(),
            reasoning_effort: Some("ultra".into()),
            ..Default::default()
        }],
        default_model: "m".into(),
        ..Default::default()
    };
    assert!(axhub_native::config::select(&cfg, "", "m").unwrap().model.reasoning_effort.is_none());
}

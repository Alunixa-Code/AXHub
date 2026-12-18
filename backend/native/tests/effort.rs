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
    for model in ["claude-opus-4-6","claude-sonnet-4-6","claude-opus-4-7"] {
        for effort in ["xhigh", "extra high", "max", "ultra","persistent"] {
            let body = payload(NativeProtocol::AnthropicMessages, Kernel::Claude, model, effort);
            assert_eq!(body["thinking"], json!({"type":"adaptive"}));
            let expected = if matches!(effort, "max" | "ultra" | "persistent") {"max"}
                else if model.ends_with("4-7") {"xhigh"} else {"high"};
            assert_eq!(body["output_config"], json!({"effort":expected}));
            assert!(!body.to_string().contains("ultra"));
        }
    }
    let low = payload(NativeProtocol::AnthropicMessages, Kernel::Claude, "claude-sonnet-4-6", "low");
    assert_eq!(low["output_config"]["effort"], "low");
    let disabled = payload(NativeProtocol::AnthropicMessages, Kernel::Claude, "claude-sonnet-4-6", "none");
    assert!(disabled.get("thinking").is_none());
    assert!(disabled.get("output_config").is_none());
    let legacy = payload(NativeProtocol::AnthropicMessages, Kernel::Claude, "claude-sonnet-4", "low");
    assert_eq!(legacy["thinking"]["budget_tokens"], 2048);
}

#[test]
fn gemini_thinking_levels_follow_each_generation_capabilities() {
    for model in ["gemini-4-carbon","gemini-4-argon","gemini-4-hydrogen","gemini-4-neon","gemini-3.8-flash","gemini-3.1-pro-preview"] {
        for (effort, expected) in [("none","low"),("minimal","low"),("medium","medium")] {
            assert_eq!(payload(NativeProtocol::GeminiNative,Kernel::Agy,model,effort)
                ["generationConfig"]["thinkingConfig"]["thinkingLevel"],expected,"{model} {effort}");
        }
    }
}

#[test]
fn all_picker_stops_resolve_per_protocol() {
    for (selected, gpt, deepseek, claude, gemini) in [
        ("minimal", "low", "low", "low", "minimal"),
        ("low", "low", "low", "low", "low"),
        ("medium", "medium", "high", "medium", "medium"),
        ("high", "high", "high", "high", "high"),
        ("xhigh", "xhigh", "high", "high", "high"),
        ("max", "max", "max", "max", "high"),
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
fn responses_preserves_picker_effort_even_for_custom_models() {
    for effort in ["low", "medium", "high", "xhigh", "max", "persistent"] {
        let compatible = payload(NativeProtocol::Responses, Kernel::Dsh, "deepseek-reasoner", effort);
        assert_eq!(compatible["reasoning"]["effort"], effort);
    }
    for effort in ["max", "persistent"] {
        let chat = payload(NativeProtocol::ChatCompletions, Kernel::Codex, "gpt-5.4", effort);
        assert_eq!(chat["reasoning_effort"], effort);
    }
}

#[test]
fn all_ten_tiers_and_display_aliases_use_valid_wire_values() {
    for (selected, wire) in [
        ("Auto", None), ("None", Some("none")), ("Minimal", Some("low")),
        ("Light", Some("low")), ("Medium", Some("medium")), ("High", Some("high")),
        ("Extra high", Some("xhigh")), ("Max", Some("max")),
        ("Ultra", Some("max")), ("Persistent", Some("persistent")),
    ] {
        for protocol in [NativeProtocol::Responses, NativeProtocol::ChatCompletions] {
            let body = payload(protocol, Kernel::Codex, "gpt-6.2-sol", selected);
            let actual = if protocol == NativeProtocol::Responses {
                body.pointer("/reasoning/effort")
            } else {
                body.get("reasoning_effort")
            };
            assert_eq!(actual.and_then(Value::as_str), wire, "{protocol:?}/{selected}");
        }
    }
    for (selected, expected) in [
        ("Auto", None), ("None", Some("low")), ("Minimal", Some("low")),
        ("Light", Some("low")), ("Medium", Some("medium")), ("High", Some("high")),
        ("Extra high", Some("xhigh")), ("Max", Some("xhigh")),
        ("Ultra", Some("xhigh")), ("Persistent", Some("xhigh")),
    ] {
        let body = payload(NativeProtocol::GeminiNative, Kernel::Agy, "gemini-4-hydrogen", selected);
        assert_eq!(body.pointer("/generationConfig/thinkingConfig/thinkingLevel")
            .and_then(Value::as_str), expected, "{selected}");
    }
    for model in ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-3-pro-preview", "gemini-4-carbon"] {
        for selected in ["Auto", "None", "Minimal", "Light", "Medium", "High", "Extra high", "Max", "Ultra", "Persistent"] {
            let body = payload(NativeProtocol::GeminiNative, Kernel::Agy, model, selected);
            let thinking = body.pointer("/generationConfig/thinkingConfig");
            if selected == "Auto" { assert!(thinking.is_none(), "{model}"); continue; }
            if model.starts_with("gemini-2.5") {
                let budget = thinking.unwrap()["thinkingBudget"].as_u64().unwrap();
                assert!(budget <= if model.contains("pro") {32768} else {24576});
                if selected == "None" { assert_eq!(budget, if model.contains("pro") {128} else {0}); }
            } else {
                let expected = match selected {
                    "None" | "Minimal" | "Light" => "low",
                    "Medium" if model == "gemini-4-carbon" => "medium",
                    _ => "high",
                };
                assert_eq!(thinking.unwrap()["thinkingLevel"],expected,"{model} {selected}");
            }
        }
    }
}

#[test]
fn claude_auto_and_persistent_policy_override_legacy_budget() {
    for model in ["claude-sonnet-5-5", "claude-opus-4-7", "claude-opus-4-6"] {
        let automatic = payload(NativeProtocol::AnthropicMessages, Kernel::Claude, model, "Auto");
        assert_eq!(automatic["thinking"], json!({"type":"adaptive"}));
        assert!(automatic.get("output_config").is_none());
        assert!(!automatic.to_string().contains("budget_tokens"));
        for selected in ["None", "none"] {
            let body = payload(NativeProtocol::AnthropicMessages, Kernel::Claude, model, selected);
            assert!(body.get("thinking").is_none() && body.get("output_config").is_none());
        }
    }
    for model in ["claude-3-7-sonnet-20250219", "claude-sonnet-4-5"] {
        let automatic = payload(NativeProtocol::AnthropicMessages, Kernel::Claude, model, "Auto");
        assert!(automatic.get("thinking").is_none());
    }
    for enabled in [false, true] {
        let cfg: HubConfig = toml::from_str(&format!(
            "default_model = 'm'\n[[providers]]\nid = 'p'\nbase_url = 'http://127.0.0.1:8317/v1'\nprotocol = 'anthropic_messages'\n[[models]]\nid = 'm'\nprovider_id = 'p'\nmodel = 'claude-sonnet-5-5'\n[claude]\nreplace_persistent_with_adaptive = {enabled}"
        )).unwrap();
        let mut route = axhub_native::config::select(&cfg, "", "m").unwrap();
        assert_eq!(route.model.claude_persistent_adaptive, enabled);
        route.model.reasoning_effort = Some("persistent".into());
        let body = prepare(&NativeRequest {route, instructions:String::new(),
            input:vec![json!({"type":"message","role":"user","content":[{"type":"input_text","text":"test"}]})],
            tools:vec![],service_tier:None,output_schema:None}).unwrap().body;
        assert_eq!(body["thinking"], json!({"type":"adaptive"}));
        assert_eq!(body.get("output_config").is_none(), enabled);
        if !enabled { assert_eq!(body["output_config"], json!({"effort":"max"})); }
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

#[test]
fn claude_five_and_future_models_never_emit_legacy_thinking_budgets() {
    for model in ["claude-opus-5-5", "claude-sonnet-5", "claude-haiku-5-5",
        "claude-fable-5", "anthropic/claude-mythos-5.5", "claude-future-latest"] {
        for (selected, expected) in [("minimal", "low"), ("low", "low"), ("medium", "medium"),
            ("high", "high"), ("xhigh", "xhigh"), ("max", "max"), ("persistent", "max")] {
            let body = payload(NativeProtocol::AnthropicMessages, Kernel::Claude, model, selected);
            assert_eq!(body["thinking"], json!({"type":"adaptive"}), "{model}/{selected}");
            assert_eq!(body["output_config"], json!({"effort":expected}), "{model}/{selected}");
            assert!(!body.to_string().contains("budget_tokens"));
        }
        let default_budget = payload(NativeProtocol::AnthropicMessages, Kernel::Claude, model, "");
        assert_eq!(default_budget["thinking"], json!({"type":"adaptive"}));
        assert_eq!(default_budget["output_config"]["effort"], "medium");
        let body = payload(NativeProtocol::AnthropicMessages, Kernel::Claude, model, "none");
        assert!(body.get("thinking").is_none());
        assert!(body.get("output_config").is_none());
    }
    for model in ["claude-3-7-sonnet-20250219", "claude-opus-4-20250514", "claude-sonnet-4-5"] {
        let body = payload(NativeProtocol::AnthropicMessages, Kernel::Claude, model, "low");
        assert_eq!(body["thinking"], json!({"type":"enabled", "budget_tokens":2048}));
    }
}

#[test]
fn prefixed_claude_models_keep_all_ten_tiers_adaptive_despite_configured_budgets() {
    for model in ["claude-opus-5-5", "claude-sonnet-5", "claude-sonnet-5-5",
        "claude-haiku-5-5", "claude-fable-5-preview", "claude-mythos-5-5",
        "claude-opus-4-6", "anthropic/claude-opus-5-5",
        "[channel-4-5]claude-opus-5-5", "vendor/[channel-3-5]claude-sonnet-5"] {
        for adaptive in [false, true] {
            for (selected, expected) in [
                ("Auto", None), ("None", None), ("Minimal", Some("low")),
                ("Light", Some("low")), ("Medium", Some("medium")), ("High", Some("high")),
                ("Extra high", Some(if model.ends_with("4-6") {"high"} else {"xhigh"})),
                ("Max", Some("max")), ("Ultra", Some("max")),
                ("Persistent", if adaptive {None} else {Some("max")}),
            ] {
                let mut request = NativeRequest {
                    route: Route {
                        provider: Provider {base_url:"http://127.0.0.1:8317/v1".into(),
                            protocol:NativeProtocol::AnthropicMessages, ..Default::default()},
                        model:Model {model:model.into(), reasoning_effort:Some(selected.into()),
                            thinking_budget:Some(100_000), claude_persistent_adaptive:adaptive,
                            max_output_tokens:Some(8192), ..Default::default()},
                        api_key:String::new(), instructions:String::new(),
                    },
                    instructions:String::new(), input:vec![json!({"type":"message","role":"user",
                        "content":[{"type":"input_text","text":"fixture"}]})],
                    tools:vec![],service_tier:None,output_schema:Some(json!({"type":"object"})),
                };
                let body=prepare(&request).unwrap().body;
                assert_eq!(body.pointer("/output_config/effort").and_then(Value::as_str),expected,"{model}/{selected}/{adaptive}");
                assert!(body.pointer("/thinking/budget_tokens").is_none());
                if selected=="None" {assert!(body.get("thinking").is_none());}
                else {assert_eq!(body["thinking"],json!({"type":"adaptive"}));}
                assert_eq!(body["output_config"]["format"]["type"],"json_schema");
                request.route.provider.protocol=NativeProtocol::ChatCompletions;
                let chat=prepare(&request).unwrap().body;
                assert!(chat.get("thinking").is_none());
                assert!(chat.get("output_config").is_none());
                let relay=if selected=="None" {Some("none")}
                    else if selected=="Auto" || selected=="Persistent" && adaptive {Some("auto")}
                    else {expected};
                assert_eq!(chat["reasoning_effort"].as_str(),relay,"Chat/{model}/{selected}");
                request.route.provider.protocol=NativeProtocol::Responses;
                assert_eq!(prepare(&request).unwrap().body.pointer("/reasoning/effort")
                    .and_then(Value::as_str),relay,"Responses/{model}/{selected}");
            }
        }
    }
}

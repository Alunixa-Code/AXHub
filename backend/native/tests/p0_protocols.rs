use axhub_native::{NativeProtocol,NativeRequest,Kernel};
use axhub_native::config::{Route,Model,Provider,HubConfig};
use axhub_native::protocols::prepare;
use serde_json::json;

fn request(protocol:NativeProtocol)->NativeRequest {
    NativeRequest{route:Route{provider:Provider{base_url:"https://example.test/v1".into(),protocol,..Default::default()},
        model:Model{model:"claude-sonnet-5-6".into(),kernel:Kernel::Codex,..Default::default()},
        api_key:"fixture-key".into(),instructions:String::new()},
        instructions:"Stable policy".into(),input:vec![json!({"type":"message","role":"user","content":[{"type":"input_text","text":"fixture"}]})],
        tools:vec![],service_tier:None,output_schema:None}
}
#[test]
fn anthropic_tool_roots_lower_combinators_without_changing_nested_constraints_or_order() {
    for (operator,required) in [("allOf",json!(["common","left","right"])),("anyOf",json!(["common"])),("oneOf",json!(["common"]))] {
        let schema=json!({operator:[
            {"type":"object","properties":{"common":{"type":"string"},"left":{"type":"integer"}},"required":["left","common"]},
            {"type":"object","properties":{"common":{"type":"string"},"right":{"anyOf":[{"type":"string"},{"type":"null"}]}},"required":["right","common"]}
        ],"not":{"properties":{"forbidden":{"type":"boolean"}}}});
        let mut req=request(NativeProtocol::AnthropicMessages);
        req.tools=vec![json!({"type":"function","name":"mcp__fixture","parameters":schema}),
            json!({"type":"namespace","name":"functions","tools":[{"type":"function","name":"builtin","parameters":schema}]}),
            json!({"type":"custom","name":"custom","format":{"type":"text"}})];
        let first=prepare(&req).unwrap().body;
        let second=prepare(&req).unwrap().body;
        assert_eq!(serde_json::to_vec(&first["tools"]).unwrap(),serde_json::to_vec(&second["tools"]).unwrap());
        for tool in first["tools"].as_array().unwrap(){
            let root=&tool["input_schema"];
            assert_eq!(root["type"],"object");assert!(root["properties"].is_object());
            for key in ["oneOf","allOf","anyOf","not"]{assert!(root.get(key).is_none());}
            if tool["name"]!="custom"{
                assert_eq!(root["required"],required);
                assert_eq!(root["properties"]["right"]["anyOf"],schema[operator][1]["properties"]["right"]["anyOf"]);
            }
        }
    }
}
#[test]
fn blank_output_limit_omits_optional_fields_but_messages_has_a_safe_required_limit() {
    for input in [json!({}),json!({"max_output_tokens":null})] {
        assert!(serde_json::from_value::<Model>(input).unwrap().max_output_tokens.is_none());
    }
    assert!(serde_json::from_value::<Model>(json!({"max_output_tokens":0})).is_err());
    for protocol in [NativeProtocol::Responses,NativeProtocol::ChatCompletions,NativeProtocol::GeminiNative,NativeProtocol::AnthropicMessages] {
        let mut req=request(protocol);req.route.model.thinking_budget=Some(24000);
        let body=prepare(&req).unwrap().body;
        match protocol {
            NativeProtocol::Responses=>assert!(body.get("max_output_tokens").is_none()),
            NativeProtocol::ChatCompletions=>assert!(body.get("max_tokens").is_none()&&body.get("max_completion_tokens").is_none()),
            NativeProtocol::GeminiNative=>assert!(body["generationConfig"].get("maxOutputTokens").is_none()),
            NativeProtocol::AnthropicMessages=>{assert!(body["max_tokens"].as_u64().unwrap()>8192);assert_eq!(body["thinking"]["type"],"adaptive");}
        }
        req.route.model.max_output_tokens=Some(25000);
        let explicit=prepare(&req).unwrap().body;
        let actual=match protocol {
            NativeProtocol::Responses=>&explicit["max_output_tokens"],
            NativeProtocol::ChatCompletions=>&explicit["max_tokens"],
            NativeProtocol::GeminiNative=>&explicit["generationConfig"]["maxOutputTokens"],
            NativeProtocol::AnthropicMessages=>&explicit["max_tokens"],
        };
        assert_eq!(actual,&json!(25000));
    }
    let mut legacy=request(NativeProtocol::AnthropicMessages);
    legacy.route.model.model="claude-sonnet-4-5".into();
    legacy.route.model.thinking_budget=Some(60000);
    let body=prepare(&legacy).unwrap().body;
    assert!(body["max_tokens"].as_u64().unwrap()>body["thinking"]["budget_tokens"].as_u64().unwrap());
    legacy.route.model.thinking_budget=Some(128000);
    let body=prepare(&legacy).unwrap().body;
    assert_eq!(body["max_tokens"],64000);
    assert_eq!(body["thinking"]["budget_tokens"],63999);
    legacy.route.model.max_output_tokens=Some(8192);
    assert!(prepare(&legacy).is_err(),"An explicitly incompatible limit must still fail validation");
    let mut modern=request(NativeProtocol::AnthropicMessages);
    modern.route.model.thinking_budget=Some(128000);
    let body=prepare(&modern).unwrap().body;
    assert_eq!(body["max_tokens"],128000,"Ignored legacy budgets must not raise an adaptive model's safe cap");
    assert_eq!(body["thinking"]["type"],"adaptive");
    assert!(body["thinking"].get("budget_tokens").is_none());
}
#[test]
fn every_auxiliary_policy_follows_binding_or_uses_exact_custom_provider_and_fails_closed() {
    let config=json!({"default_model":"a","providers":[
        {"id":"p","base_url":"https://example.test/v1","protocol":"responses"},
        {"id":"q","base_url":"https://other.example.test/v1","protocol":"anthropic_messages"}],
        "models":[{"id":"a","model":"gpt-6.3-astra","provider_id":"p"},{"id":"b","model":"claude-sonnet-5-5","provider_id":"q"}],
        "sessions":{"thread":{"model_id":"a"}}});
    for task in axhub_native::auxiliary::TASKS{
        let mut cfg:HubConfig=serde_json::from_value(config.clone()).unwrap();
        let route=axhub_native::config::select_task(&cfg,"thread","b",task).unwrap();
        assert_eq!(route.model.id,"a");
        cfg.developer.auxiliary_models.insert(task.to_string(),axhub_native::auxiliary::ModelPolicy{enabled:true,model_id:"b".into()});
        let route=axhub_native::config::select_task(&cfg,"thread","a",task).unwrap();
        assert_eq!(route.model.model,"claude-sonnet-5-5");
        assert_eq!(route.provider.protocol,NativeProtocol::AnthropicMessages);
        assert_eq!(route.provider.base_url,"https://other.example.test/v1");
        cfg.models.retain(|model|model.id!="b");
        assert!(axhub_native::config::select_task(&cfg,"thread","a",task).is_err());
    }
}

use crate::config::{NativeProtocol, Route, validate_endpoint};
use anyhow::{Context, Result, bail};
use base64::Engine;
use eventsource_stream::Eventsource;
use futures::StreamExt;
use serde_json::{Value, json};
use std::{collections::BTreeMap, time::Duration};
use tokio::sync::mpsc;

const NATIVE_META: &str = "axhub-native:";

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct NativeRequest {
    pub route: Route,
    pub instructions: String,
    pub input: Vec<Value>,
    pub tools: Vec<Value>,
    pub service_tier: Option<String>,
    pub output_schema: Option<Value>,
}

#[derive(Debug, Clone)]
pub enum NativeEvent {
    Created(String),
    ItemAdded(Value),
    Text(String),
    Thinking(String),
    ToolDelta {
        id: String,
        call_id: Option<String>,
        delta: String,
    },
    Item(Value),
    Completed {
        id: String,
        input_tokens: i64,
        output_tokens: i64,
        cached_tokens: i64,
    },
}

#[derive(Debug, Clone)]
pub struct PreparedRequest {
    pub url: String,
    pub headers: BTreeMap<String, String>,
    pub body: Value,
}

#[derive(Debug, Clone)]
struct ToolName {
    name: String,
    namespace: Option<String>,
    custom: bool,
}

pub fn preserve_namespaced_tool(tool: &Value) -> bool {
    tool["type"] == "namespace"
        || tool["name"].as_str().is_some_and(|name| name.starts_with("mcp__"))
}

fn tool_names(tools: &[Value]) -> (Vec<Value>, BTreeMap<String, ToolName>) {
    let mut flat = Vec::new();
    let mut names = BTreeMap::new();
    for tool in tools {
        let namespace = (tool["type"] == "namespace")
            .then(|| tool["name"].as_str().unwrap_or("functions").to_owned());
        let members = if namespace.is_some() {
            tool["tools"].as_array().cloned().unwrap_or_default()
        } else {
            vec![tool.clone()]
        };
        for mut member in members {
            let Some(name) = member["name"].as_str().map(str::to_owned) else {
                continue;
            };
            let custom = member["type"] == "custom";
            let wire = if let Some(ns) = &namespace {
                format!("{ns}__{name}")
            } else {
                name.clone()
            };
            member["name"] = json!(wire);
            if custom {
                member["type"] = json!("function");
                member["parameters"] = json!({"type":"object","properties":{"input":{"type":"string"}},"required":["input"],"additionalProperties":false});
            }
            names.insert(
                wire,
                ToolName {
                    name,
                    namespace: namespace.clone(),
                    custom,
                },
            );
            flat.push(member);
        }
    }
    (flat, names)
}

fn gemini_schema(value: &Value) -> Value {
    match value {
        Value::Object(map) => Value::Object(map.iter()
            .filter(|(key, _)| !matches!(key.as_str(), "additionalProperties" | "$schema" | "$id" | "strict" | "default"))
            .map(|(key, value)| (key.clone(), if matches!(key.as_str(), "properties" | "$defs" | "definitions") {
                value.as_object().map(|properties| Value::Object(properties.iter().map(|(name, schema)| (name.clone(), gemini_schema(schema))).collect())).unwrap_or_else(|| value.clone())
            } else { gemini_schema(value) })).collect()),
        Value::Array(values) => Value::Array(values.iter().map(gemini_schema).collect()),
        _ => value.clone(),
    }
}

fn text_content(content: &Value) -> String {
    if let Some(s) = content.as_str() {
        return s.to_owned();
    }
    content
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|i| i["text"].as_str())
                .collect::<Vec<_>>()
                .join("\n")
        })
        .unwrap_or_default()
}

fn output_content(item: &Value) -> Value {
    if !item["output"].is_null() {
        item["output"].clone()
    } else {
        json!("")
    }
}

fn tool_output_text(item: &Value) -> String {
    let value = output_content(item);
    let text = text_content(&value);
    if text.is_empty() && !value.is_string() { value.to_string() } else { text }
}

// Only replay complete, contiguous tool exchanges. An interrupted exchange
// must not pretend that a tool ran; retain its visible information as text.
fn repair_tool_history(input: &mut [Value]) {
    fn call(item: &Value) -> bool {
        matches!(item["type"].as_str(), Some("function_call" | "custom_tool_call"))
    }
    fn output(item: &Value) -> bool {
        matches!(item["type"].as_str(), Some("function_call_output" | "custom_tool_call_output"))
    }
    fn id(item: &Value) -> Option<&str> {
        item["call_id"].as_str().filter(|id| !id.trim().is_empty())
    }
    for item in input.iter_mut() {
        if item["type"] == "message" && item["role"] == "tool" {
            let text = text_content(&item["content"]);
            *item = json!({"type":"message","role":"assistant","content":[
                {"type":"output_text","text":format!("Historical tool output (unpaired):\n{text}")}
            ]});
        }
    }
    let mut seen = std::collections::HashSet::<String>::new();
    let mut start = 0;
    while start < input.len() {
        if !call(&input[start]) && !output(&input[start]) {
            start += 1;
            continue;
        }
        let middle = start + input[start..].iter().take_while(|item| call(item)).count();
        let output_end = middle + input[middle..].iter().take_while(|item| output(item)).count();
        // A trailing orphan must not invalidate an already completed batch.
        let end = if middle > start {
            output_end.min(middle + (middle - start))
        } else {
            output_end
        };
        let calls = &input[start..middle];
        let outputs = &input[middle..end];
        let mut pending = BTreeMap::new();
        let complete = !calls.is_empty() && calls.len() == outputs.len()
            && calls.iter().all(|item| {
                id(item).is_some_and(|id| {
                    item["name"].as_str().is_some_and(|name| !name.trim().is_empty())
                        && !seen.contains(id)
                        && pending.insert(id, item["type"] == "custom_tool_call").is_none()
                })
            })
            && outputs.iter().all(|item| {
                id(item).and_then(|id| pending.remove(id))
                    == Some(item["type"] == "custom_tool_call_output")
            });
        if complete {
            seen.extend(calls.iter().filter_map(id).map(str::to_owned));
        } else {
            for item in &mut input[start..end] {
                let text = if call(item) {
                    format!("Historical tool request (unpaired): {}", item["name"].as_str().unwrap_or("unknown"))
                } else {
                    format!("Historical tool output (unpaired):\n{}", tool_output_text(item))
                };
                *item = json!({"type":"message","role":"assistant","content":[{"type":"output_text","text":text}]});
            }
        }
        start = end;
    }
}

fn meta(item: &Value, protocol: &str) -> Option<Value> {
    let raw = item["encrypted_content"]
        .as_str()?
        .strip_prefix(NATIVE_META)?;
    let value: Value = serde_json::from_str(raw).ok()?;
    (value["protocol"] == protocol).then(|| value["data"].clone())
}

pub(crate) fn compatible_reasoning(item: &Value, protocol: NativeProtocol) -> bool {
    let protocol = match protocol {
        NativeProtocol::AnthropicMessages => "anthropic",
        NativeProtocol::ChatCompletions => "chat",
        NativeProtocol::GeminiNative => "gemini",
        NativeProtocol::Responses => return true,
    };
    meta(item, protocol).is_some()
}

fn encode_meta(protocol: &str, data: &Value) -> String {
    format!("{NATIVE_META}{}", json!({"protocol":protocol,"data":data}))
}

fn image_part(item: &Value, protocol: NativeProtocol) -> Result<Value> {
    let url = item["image_url"]
        .as_str()
        .context("Unsupported image reference; expected a URL")?;
    if protocol == NativeProtocol::ChatCompletions {
        return Ok(json!({"type":"image_url","image_url":{"url":url}}));
    }
    if let Some(data) = url.strip_prefix("data:") {
        let (mime, payload) = data.split_once(";base64,").context("Invalid data image")?;
        if protocol == NativeProtocol::AnthropicMessages {
            return Ok(
                json!({"type":"image","source":{"type":"base64","media_type":mime,"data":payload}}),
            );
        }
        return Ok(json!({"inlineData":{"mimeType":mime,"data":payload}}));
    }
    if protocol == NativeProtocol::AnthropicMessages {
        return Ok(json!({"type":"image","source":{"type":"url","url":url}}));
    }
    Ok(json!({"fileData":{"mimeType":"image/png","fileUri":url}}))
}

fn call_name(item: &Value) -> String {
    let name = item["name"].as_str().unwrap_or("tool");
    match item["namespace"].as_str() {
        Some(ns) => format!("{ns}__{name}"),
        None => name.to_owned(),
    }
}

fn call_arguments(item: &Value) -> Value {
    if item["type"] == "custom_tool_call" {
        return json!({"input":item["input"]});
    }
    item["arguments"]
        .as_str()
        .and_then(|s| serde_json::from_str(s).ok())
        .unwrap_or_else(|| json!({}))
}

fn append_message(messages: &mut Vec<Value>, role: &str, content: Vec<Value>, key: &str) {
    if content.is_empty() {
        return;
    }
    if let Some(last) = messages.last_mut() {
        if last["role"] == role {
            if let Some(parts) = last[key].as_array_mut() {
                parts.extend(content);
                return;
            }
        }
    }
    messages.push(json!({"role":role,key:content}));
}

fn chat_messages(request: &NativeRequest) -> Result<Vec<Value>> {
    let mut messages = vec![json!({"role":"system","content":request.instructions})];
    let mut reasoning = String::new();
    for item in &request.input {
        match item["type"].as_str().unwrap_or("") {
            "message" => {
                let role=item["role"].as_str().unwrap_or("user");
                let mut content=Vec::new();
                for part in item["content"].as_array().into_iter().flatten() {
                    match part["type"].as_str() {
                        Some("input_text"|"output_text")=>content.push(json!({"type":"text","text":part["text"]})),
                        Some("input_image")=>content.push(image_part(part,NativeProtocol::ChatCompletions)?),
                        _=>{}
                    }
                }
                let mut message=json!({"role":if role=="developer" {"system"} else {role},"content":content});
                if role=="assistant" && !reasoning.is_empty() {message["reasoning_content"]=json!(std::mem::take(&mut reasoning));}
                messages.push(message);
            }
            "reasoning" => {
                if let Some(raw)=meta(item,"chat") {reasoning.push_str(raw["reasoning_content"].as_str().unwrap_or(""));}
            }
            "function_call"|"custom_tool_call" => {
                let call=json!({"id":item["call_id"],"type":"function","function":{"name":call_name(item),"arguments":call_arguments(item).to_string()}});
                if let Some(last)=messages.last_mut().filter(|m|m["role"]=="assistant") {
                    if last["tool_calls"].is_null() {last["tool_calls"]=json!([]);}
                    last["tool_calls"].as_array_mut().unwrap().push(call);
                    if !reasoning.is_empty() {last["reasoning_content"]=json!(std::mem::take(&mut reasoning));}
                } else {
                    let mut message=json!({"role":"assistant","content":null,"tool_calls":[call]});
                    if !reasoning.is_empty() {message["reasoning_content"]=json!(std::mem::take(&mut reasoning));}
                    messages.push(message);
                }
            }
            "function_call_output"|"custom_tool_call_output" => messages.push(json!({"role":"tool","tool_call_id":item["call_id"],"content":tool_output_text(item)})),
            "compaction" => messages.push(json!({"role":"system","content":item["summary"].as_str().unwrap_or("")})),
            _=>{}
        }
    }
    Ok(messages)
}

fn anthropic_messages(request: &NativeRequest) -> Result<Vec<Value>> {
    let mut messages = Vec::new();
    let mut thinking = Vec::new();
    let mut in_history = false;
    for item in &request.input {
        match item["type"].as_str().unwrap_or("") {
            "reasoning" => {
                in_history = true;
                if let Some(raw) = meta(item, "anthropic") {
                    thinking.extend(raw.as_array().cloned().unwrap_or_default());
                }
            }
            "message" => {
                if matches!(item["role"].as_str(), Some("system" | "developer")) {
                    // Only the leading instruction prefix belongs in `system`.
                    // Moving later context ahead of old messages invalidates their cache.
                    if in_history {
                        let text = text_content(&item["content"]);
                        if !text.is_empty() {
                            append_message(&mut messages, "user", vec![json!({
                                "type":"text",
                                "text":format!("<developer-instructions>\n{text}\n</developer-instructions>"),
                            })], "content");
                        }
                    }
                    continue;
                }
                in_history = true;
                let role = if item["role"] == "assistant" {
                    "assistant"
                } else {
                    "user"
                };
                let mut parts = Vec::new();
                if role == "assistant" {
                    parts.append(&mut thinking);
                }
                for part in item["content"].as_array().into_iter().flatten() {
                    match part["type"].as_str() {
                        Some("input_text" | "output_text") => {
                            parts.push(json!({"type":"text","text":part["text"]}))
                        }
                        Some("input_image") => {
                            parts.push(image_part(part, NativeProtocol::AnthropicMessages)?)
                        }
                        _ => {}
                    }
                }
                append_message(&mut messages, role, parts, "content");
            }
            "function_call" | "custom_tool_call" => {
                in_history = true;
                let mut parts = std::mem::take(&mut thinking);
                parts.push(json!({"type":"tool_use","id":item["call_id"],"name":call_name(item),"input":call_arguments(item)}));
                append_message(&mut messages, "assistant", parts, "content");
            }
            "function_call_output" | "custom_tool_call_output" => {
                in_history = true;
                let content = tool_output_text(item);
                append_message(
                    &mut messages,
                    "user",
                    vec![
                        json!({"type":"tool_result","tool_use_id":item["call_id"],"content":content}),
                    ],
                    "content",
                );
            }
            _ => {}
        }
    }
    // A request ends at user input or tool results. Mark both the current end
    // and the preceding request end, rather than the newly generated assistant.
    // The latter has never been a cached request prefix.
    let mut boundaries = Vec::new();
    if let Some(latest) = messages.len().checked_sub(1) {
        boundaries.push(latest);
        if let Some(previous) = messages[..latest].iter().rposition(|message| message["role"] == "user") {
            boundaries.push(previous);
        }
    }
    for index in boundaries {
        if let Some(last) = messages[index]["content"].as_array_mut()
            .and_then(|parts| parts.iter_mut().rev().find(|part| {
                matches!(part["type"].as_str(), Some("text" | "tool_result" | "tool_use" | "image"))
            })) {
            last["cache_control"] = json!({"type":"ephemeral"});
        }
    }
    Ok(messages)
}

fn gemini_contents(request: &NativeRequest) -> Result<Vec<Value>> {
    let mut messages = Vec::new();
    let mut calls = BTreeMap::<String, String>::new();
    for item in &request.input {
        match item["type"].as_str().unwrap_or("") {
            "reasoning" => {
                if let Some(raw) = meta(item, "gemini") {
                    append_message(
                        &mut messages,
                        "model",
                        raw.as_array().cloned().unwrap_or_default(),
                        "parts",
                    );
                }
            }
            "message" => {
                if matches!(item["role"].as_str(), Some("system" | "developer")) {
                    continue;
                }
                let role = if item["role"] == "assistant" {
                    "model"
                } else {
                    "user"
                };
                let mut parts = Vec::new();
                for part in item["content"].as_array().into_iter().flatten() {
                    match part["type"].as_str() {
                        Some("input_text" | "output_text") => {
                            parts.push(json!({"text":part["text"]}))
                        }
                        Some("input_image") => {
                            parts.push(image_part(part, NativeProtocol::GeminiNative)?)
                        }
                        _ => {}
                    }
                }
                append_message(&mut messages, role, parts, "parts");
            }
            "function_call" | "custom_tool_call" => {
                let id = item["call_id"].as_str().unwrap_or("");
                let name = call_name(item);
                calls.insert(id.to_owned(), name.clone());
                let mut part = json!({"functionCall":{"name":name,"args":call_arguments(item)}});
                if let Some(raw) = meta(item, "gemini-call") {
                    if !raw["thoughtSignature"].is_null() {
                        part["thoughtSignature"] = raw["thoughtSignature"].clone();
                    }
                }
                append_message(&mut messages, "model", vec![part], "parts");
            }
            "function_call_output" | "custom_tool_call_output" => {
                let id = item["call_id"].as_str().unwrap_or("");
                let name = calls
                    .get(id)
                    .cloned()
                    .unwrap_or_else(|| item["name"].as_str().unwrap_or("tool").to_owned());
                append_message(
                    &mut messages,
                    "user",
                    vec![
                        json!({"functionResponse":{"name":name,"response":{"result":output_content(item)}}}),
                    ],
                    "parts",
                );
            }
            _ => {}
        }
    }
    Ok(messages)
}

pub(crate) fn responses_input(input: &[Value]) -> Vec<Value> {
    input
        .iter()
        .filter_map(|item| {
            if item["type"] == "reasoning"
                && item["encrypted_content"]
                    .as_str()
                    .is_some_and(|value| value.starts_with(NATIVE_META))
            {
                // Other providers' signatures are retained in the transcript, but are
                // not OpenAI ciphertext. Replay their visible summary as assistant text.
                let summary = text_content(&item["summary"]);
                return (!summary.is_empty()).then(|| {
                    json!({"type":"message","role":"assistant","content":[{"type":"output_text","text":summary}]})
                });
            }
            let mut portable = item.clone();
            if portable["encrypted_content"]
                .as_str()
                .is_some_and(|value| value.starts_with(NATIVE_META))
            {
                portable.as_object_mut().unwrap().remove("encrypted_content");
            }
            Some(portable)
        })
        .collect()
}

fn effort_level(value: &str) -> Option<&'static str> {
    match value
        .trim()
        .to_ascii_lowercase()
        .replace([' ', '-', '_'], "")
        .as_str()
    {
        "none" | "zero" => Some("none"),
        "minimal" | "min" => Some("minimal"),
        "low" | "light" => Some("low"),
        "medium" | "standard" => Some("medium"),
        "high" | "extended" => Some("high"),
        "xhigh" | "extrahigh" => Some("xhigh"),
        "max" => Some("max"),
        "ultra" => Some("ultra"),
        "persistent" => Some("persistent"),
        _ => None,
    }
}

fn openai_effort(model: &str, effort: &'static str) -> &'static str {
    let family = model.rsplit('/').next().unwrap_or(model).to_ascii_lowercase();
    let modern = family.starts_with("gpt-5.") || family.starts_with("gpt-6");
    match effort {
        "minimal" if modern => "low",
        "ultra" if family.starts_with("gpt-6") || family.starts_with("gpt-5.5")
            || family.starts_with("gpt-5.6") => "max",
        "max" | "persistent" if modern => effort,
        "ultra" | "xhigh" if modern => "xhigh",
        "max" | "ultra" | "persistent" | "xhigh" => "high",
        value => value,
    }
}

fn log_effort(request: &NativeRequest, body: &Value) {
    let selected = request.route.model.reasoning_effort.as_deref();
    let resolved = selected.and_then(effort_level).unwrap_or("unset");
    let ui = selected.filter(|value| matches!(*value,
        "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra" | "persistent"
    )).unwrap_or(if selected.is_some() { "unknown" } else { "unset" });
    let (protocol, fields): (&str, &[(&str, &str)]) = match request.route.provider.protocol {
        NativeProtocol::Responses => ("responses", &[("reasoning.effort", "/reasoning/effort")]),
        NativeProtocol::ChatCompletions => ("chat", &[("reasoning_effort", "/reasoning_effort"), ("thinking.type", "/thinking/type")]),
        NativeProtocol::AnthropicMessages => ("anthropic", &[("thinking.type", "/thinking/type"), ("output_config.effort", "/output_config/effort"), ("thinking.budget_tokens", "/thinking/budget_tokens")]),
        NativeProtocol::GeminiNative => ("gemini", &[("thinkingLevel", "/generationConfig/thinkingConfig/thinkingLevel"), ("thinkingBudget", "/generationConfig/thinkingConfig/thinkingBudget")]),
    };
    let outbound: Vec<_> = fields.iter().filter_map(|(field, pointer)| {
        let value = body.pointer(pointer)?;
        let value = if let Some(number) = value.as_u64() {
            number.to_string()
        } else {
            let level = value.as_str()?;
            if effort_level(level) != Some(level) && !matches!(level, "enabled" | "disabled" | "adaptive") {
                return None;
            }
            level.to_owned()
        };
        Some(format!("{field}={value}"))
    }).collect();
    let outbound = if outbound.is_empty() { "unset".into() } else { outbound.join(",") };
    eprintln!("AXHUB_EFFORT ui={ui} resolved={resolved} protocol={protocol} outbound={outbound}");
}

fn thinking_budget(effort: &str, max: u32) -> Option<u32> {
    if effort == "none" || max <= 1024 {
        return None;
    }
    let budget = match effort {
        "minimal" => max / 16,
        "low" => max / 4,
        "medium" => max / 2,
        _ => max.saturating_mul(3) / 4,
    };
    // Leave room for the answer instead of spending max_tokens - 1 on thinking.
    Some(budget.max(1024).min(max - 1))
}

fn system_instructions(request: &NativeRequest) -> String {
    let mut parts = vec![request.instructions.clone()];
    for item in &request.input {
        if item["type"] == "message"
            && matches!(item["role"].as_str(), Some("system" | "developer"))
        {
            let text = text_content(&item["content"]);
            if !text.is_empty() {
                parts.push(text);
            }
        }
    }
    parts.join("\n\n")
}

fn anthropic_system(request: &NativeRequest) -> String {
    let mut parts = vec![request.instructions.clone()];
    for item in &request.input {
        if item["type"] != "message" {
            if matches!(item["type"].as_str(),Some("reasoning" | "function_call" | "custom_tool_call"
                | "function_call_output" | "custom_tool_call_output")) {
                break;
            }
            continue;
        }
        if !matches!(item["role"].as_str(), Some("system" | "developer")) {
            break;
        }
        let text = text_content(&item["content"]);
        if !text.is_empty() {
            parts.push(text);
        }
    }
    parts.join("\n\n")
}

fn claude_version(model: &str) -> (Option<u32>, Option<u32>) {
    let model = model.to_ascii_lowercase();
    let Some((_, family)) = model.rsplit_once("claude-") else {
        return (None, None);
    };
    let mut version = family.split(['-', '.'])
        .filter_map(|part| part.parse::<u32>().ok());
    (version.next(), version.next())
}

fn supports_adaptive_thinking(model: &str) -> bool {
    // Only known legacy generations use token budgets. Future/aliased models
    // default to adaptive rather than sending a rejected legacy enabled block.
    !matches!(claude_version(model),
        (Some(0..=3), _) | (Some(4), None | Some(0..=5 | 100..)))
}

fn adaptive_effort(model: &str, effort: &str) -> &'static str {
    match effort {
        "minimal" | "low" => "low",
        "medium" => "medium",
        "high" => "high",
        "xhigh" if claude_version(model).0 != Some(4)
            || claude_version(model).1.is_some_and(|minor| (7..100).contains(&minor)) => "xhigh",
        "max" | "ultra" | "persistent" if claude_version(model).0 != Some(4)
            || claude_version(model).1.is_some_and(|minor| (6..100).contains(&minor)) => "max",
        _ => "high",
    }
}

fn claude_relay_effort(request: &NativeRequest, effort: Option<&'static str>, automatic: bool) -> Option<&'static str> {
    if !request.route.model.model.to_ascii_lowercase().contains("claude-")
        || !supports_adaptive_thinking(&request.route.model.model) {
        return effort;
    }
    if automatic || effort == Some("persistent") && request.route.model.claude_persistent_adaptive {
        return Some("auto");
    }
    match effort {
        Some("none") => Some("none"),
        Some(value) => Some(adaptive_effort(&request.route.model.model, value)),
        None => request.route.model.thinking_budget.filter(|value| *value > 0).map(|_| "medium"),
    }
}

// serde_json's preserve_order feature may be unified by the host. Sort object
// keys explicitly so native tool schemas and argument objects are deterministic.
fn canonical_json(value: Value) -> Value {
    match value {
        Value::Object(values) => {
            let sorted: BTreeMap<_, _> = values.into_iter()
                .map(|(key, value)| (key, canonical_json(value))).collect();
            Value::Object(sorted.into_iter().collect())
        }
        Value::Array(values) => Value::Array(values.into_iter().map(canonical_json).collect()),
        value => value,
    }
}

fn responses_item(item: &Value) -> Value {
    let mut item = item.clone();
    if item["type"] == "message" {
        for part in item["content"].as_array_mut().into_iter().flatten() {
            if part["type"] == "refusal" {
                *part = json!({"type":"output_text","text":part["refusal"].as_str().unwrap_or("")});
            }
        }
    }
    item
}

pub fn prepare(request: &NativeRequest) -> Result<PreparedRequest> {
    prepare_with_home(request, &crate::config::home())
}

fn prepare_with_home(request: &NativeRequest, home: &std::path::Path) -> Result<PreparedRequest> {
    validate_endpoint(&request.route.provider.base_url)?;
    let compaction = request
        .input
        .iter()
        .any(crate::portable_history::is_compaction);
    let non_responses = request.route.provider.protocol != NativeProtocol::Responses;
    let mut restored;
    let has_tool_history = non_responses && request.input.iter().any(|item| {
        matches!(item["type"].as_str(),
            Some("function_call" | "custom_tool_call" | "function_call_output" | "custom_tool_call_output")
        ) || (item["type"] == "message" && item["role"] == "tool")
    });
    let request = if compaction || has_tool_history {
        restored = request.clone();
        if compaction {
            restored.input = crate::portable_history::for_route(
                home,
                &request.route,
                &request.input,
            )?;
        }
        if non_responses {
            repair_tool_history(&mut restored.input);
        }
        &restored
    } else {
        request
    };
    let route = &request.route;
    let base = route.provider.base_url.trim_end_matches('/');
    let model = &route.model.model;
    let effort = route
        .model
        .reasoning_effort
        .as_deref()
        .and_then(effort_level);
    let automatic = route.model.reasoning_effort.as_deref()
        .is_some_and(|value| value.trim().eq_ignore_ascii_case("auto"));
    let (tools, _) = tool_names(&request.tools);
    let mut headers = route.provider.headers.clone();
    headers.insert("content-type".into(), "application/json".into());
    let max = route.model.max_output_tokens.unwrap_or_else(|| {
        if route.provider.protocol == NativeProtocol::AnthropicMessages {
            match claude_version(model) {
                (Some(4), Some(6)) if model.to_ascii_lowercase().contains("sonnet") => 64_000,
                (Some(5..), _) | (Some(4), Some(6..=99)) => 128_000,
                (Some(4), _) => 64_000,
                (Some(3), Some(7)) => 64_000,
                _ => 8_192,
            }
        } else { 8192 }
    });
    let (url, mut body) = match route.provider.protocol {
        NativeProtocol::Responses => {
            let mut body = json!({"model":model,"instructions":request.instructions,"input":responses_input(&request.input),"tools":request.tools,"stream":true,"store":false,"parallel_tool_calls":true,"max_output_tokens":max,"include":["reasoning.encrypted_content"]});
            if let Some(effort) = claude_relay_effort(request, effort, automatic) {
                let effort = match effort {
                    "minimal" | "ultra" => openai_effort(model, effort),
                    value => value,
                };
                body["reasoning"] = json!({"effort":effort,"summary":"auto"});
            }
            (format!("{base}/responses"), body)
        }
        NativeProtocol::ChatCompletions => {
            let tools=tools.iter().map(|t|json!({"type":"function","function":{"name":t["name"],"description":t["description"],"parameters":t["parameters"]}})).collect::<Vec<_>>();
            let mut body = json!({"model":model,"messages":chat_messages(request)?,"stream":true,"stream_options":{"include_usage":true},"max_tokens":max});
            let family = model
                .rsplit('/')
                .next()
                .unwrap_or(model)
                .to_ascii_lowercase();
            if family.starts_with("gpt-5")
                || family.starts_with("gpt-6")
                || ["o1", "o3", "o4"]
                    .iter()
                    .any(|prefix| family == *prefix || family.starts_with(&format!("{prefix}-")))
            {
                body.as_object_mut().unwrap().remove("max_tokens");
                body["max_completion_tokens"] = json!(max);
            }
            if !tools.is_empty() {
                body["tools"] = json!(tools);
            }
            if let Some(effort) = claude_relay_effort(request, effort, automatic) {
                let effort = if family.starts_with("gpt-5") || family.starts_with("gpt-6")
                    || ["o1", "o3", "o4"].iter().any(|prefix|
                        family == *prefix || family.starts_with(&format!("{prefix}-"))) {
                    Some(openai_effort(model, effort))
                } else if family.starts_with("deepseek-v4") {
                    body["thinking"] = json!({"type": if effort == "none" { "disabled" } else { "enabled" }});
                    match effort {
                        "none" => None,
                        "max" | "ultra" | "persistent" => Some("max"),
                        "minimal" | "low" => Some("low"),
                        _ => Some("high"),
                    }
                } else if model.to_ascii_lowercase().contains("claude-") && supports_adaptive_thinking(model) {
                    Some(effort)
                } else { match effort {
                    "none" => None,
                    "minimal" | "low" => Some("low"),
                    "medium" => Some("medium"),
                    _ => Some("high"),
                }};
                if let Some(effort) = effort {
                    body["reasoning_effort"] = json!(effort);
                }
            }
            (format!("{base}/chat/completions"), body)
        }
        NativeProtocol::AnthropicMessages => {
            headers.insert("anthropic-version".into(), "2023-06-01".into());
            if !route.api_key.is_empty() {
                headers.insert("x-api-key".into(), route.api_key.clone());
            }
            let mut tools=tools.iter().map(|t|json!({"name":t["name"],"description":t["description"],"input_schema":crate::anthropic_schema::normalize(&t["parameters"])})).collect::<Vec<_>>();
            tools.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
            let mut body = json!({"model":model,"system":[{"type":"text","text":anthropic_system(request),"cache_control":{"type":"ephemeral"}}],"messages":anthropic_messages(request)?,"max_tokens":max,"stream":true});
            if !tools.is_empty() {
                body["tools"] = json!(tools);
            }
            if effort != Some("none") && supports_adaptive_thinking(model) {
                if let Some(selected) = effort.or_else(|| (!automatic).then_some(
                    route.model.thinking_budget).flatten()
                    .filter(|value| *value > 0).map(|_| "medium")) {
                    body["thinking"] = json!({"type":"adaptive"});
                    if selected != "persistent" || !route.model.claude_persistent_adaptive {
                        body["output_config"] = json!({"effort":adaptive_effort(model, selected)});
                    }
                } else if automatic {
                    body["thinking"] = json!({"type":"adaptive"});
                }
            } else if effort != Some("none") && !automatic {
                if let Some(budget) = effort.and_then(|value| thinking_budget(value, max))
                    .or_else(|| effort.is_none().then_some(route.model.thinking_budget).flatten()) {
                    let budget = if route.model.max_output_tokens.is_none() {
                        budget.min(max.saturating_sub(1))
                    } else { budget };
                    if budget < 1024 || budget >= max {
                        bail!("Anthropic thinking budget must be at least 1024 and below max output tokens");
                    }
                    body["thinking"] = json!({"type":"enabled","budget_tokens":budget});
                }
            }
            (format!("{base}/messages"), body)
        }
        NativeProtocol::GeminiNative => {
            if !route.api_key.is_empty() {
                headers.insert("x-goog-api-key".into(), route.api_key.clone());
            }
            let tools=tools.iter().map(|t|json!({"name":t["name"],"description":t["description"],"parameters":gemini_schema(&t["parameters"])})).collect::<Vec<_>>();
            let mut body = json!({"systemInstruction":{"parts":[{"text":system_instructions(request)}]},"contents":gemini_contents(request)?,"generationConfig":{"maxOutputTokens":max}});
            if !tools.is_empty() {
                body["tools"] = json!([{"functionDeclarations":tools}]);
            }
            let family = model.rsplit('/').next().unwrap_or(model).to_ascii_lowercase();
            if let Some(effort) = effort {
                // Gemini 3+ cannot disable thinking. None requests the lowest
                // valid level; 2.5 Pro likewise requires a budget of at least 128.
                if family.contains("gemini-3") || family.contains("gemini-4") {
                    let xhigh = family.contains("gemini-4-hydrogen")
                        || family.contains("gemini-4-neon");
                    let minimal = family.contains("gemini-3") && family.contains("flash")
                        && !family.contains("gemini-3.8");
                    let medium = family.contains("gemini-4") || family.contains("flash")
                        || family.contains("gemini-3.1");
                    let level = match effort {
                        "none" | "minimal" if minimal => "minimal",
                        "none" | "minimal" | "low" => "low",
                        "medium" if medium => "medium",
                        "xhigh" | "max" | "ultra" | "persistent" if xhigh => "xhigh",
                        _ => "high",
                    };
                    body["generationConfig"]["thinkingConfig"] =
                        json!({"thinkingLevel":level,"includeThoughts":true});
                } else {
                    if !family.contains("gemini-2.0") {
                        let budget = thinking_budget(effort, max).unwrap_or(0);
                        let budget = if family.contains("gemini-2.5-pro") {
                            budget.clamp(128, 32768)
                        } else {
                            budget.min(24576)
                        };
                        body["generationConfig"]["thinkingConfig"] =
                            json!({"thinkingBudget":budget,"includeThoughts":true});
                    }
                }
            } else if !automatic && let Some(budget) = route.model.thinking_budget {
                body["generationConfig"]["thinkingConfig"] =
                    json!({"thinkingBudget":budget,"includeThoughts":true});
            }
            let mut url = reqwest::Url::parse(&format!("{base}/"))?;
            url.path_segments_mut()
                .map_err(|_| anyhow::anyhow!("Invalid Gemini URL"))?
                .pop_if_empty()
                .push("models")
                .push(&format!("{model}:streamGenerateContent"));
            url.query_pairs_mut().append_pair("alt", "sse");
            (url.to_string(), body)
        }
    };
    if let Some(schema) = &request.output_schema {
        match route.provider.protocol {
            NativeProtocol::Responses => body["text"] = json!({"format":{"type":"json_schema","name":"axhub_result","schema":schema,"strict":false}}),
            NativeProtocol::ChatCompletions => body["response_format"] = json!({"type":"json_schema","json_schema":{"name":"axhub_result","schema":schema,"strict":false}}),
            NativeProtocol::AnthropicMessages => body["output_config"]["format"] = json!({"type":"json_schema","schema":schema}),
            NativeProtocol::GeminiNative => { body["generationConfig"]["responseMimeType"] = json!("application/json"); body["generationConfig"]["responseJsonSchema"] = schema.clone(); }
        }
    }
    match request.service_tier.as_deref() {
        Some(tier @ ("priority" | "fast" | "ultrafast" | "flex"))
            if matches!(
                route.provider.protocol,
                NativeProtocol::Responses | NativeProtocol::ChatCompletions
            ) =>
        {
            body["service_tier"] = json!(if tier == "fast" { "priority" } else { tier });
        }
        Some("priority" | "fast" | "ultrafast")
            if route.provider.protocol == NativeProtocol::AnthropicMessages =>
        {
            body["speed"] = json!("fast");
            let beta = headers.entry("anthropic-beta".into()).or_default();
            if !beta
                .split(',')
                .any(|value| value.trim() == "fast-mode-2026-02-01")
            {
                if !beta.is_empty() {
                    beta.push(',');
                }
                beta.push_str("fast-mode-2026-02-01");
            }
        }
        Some("priority" | "fast" | "ultrafast")
            if route.provider.protocol == NativeProtocol::GeminiNative =>
        {
            body["serviceTier"] = json!("priority");
        }
        _ => {}
    }
    if matches!(
        route.provider.protocol,
        NativeProtocol::Responses | NativeProtocol::ChatCompletions
    ) && !route.api_key.is_empty()
    {
        headers.insert("authorization".into(), format!("Bearer {}", route.api_key));
    }
    if request.tools.is_empty() && route.provider.protocol == NativeProtocol::Responses {
        body.as_object_mut().unwrap().remove("tools");
    }
    if route.model.max_output_tokens.is_none() {
        match route.provider.protocol {
            NativeProtocol::Responses => { body.as_object_mut().unwrap().remove("max_output_tokens"); }
            NativeProtocol::ChatCompletions => {
                body.as_object_mut().unwrap().remove("max_tokens");
                body.as_object_mut().unwrap().remove("max_completion_tokens");
            }
            NativeProtocol::GeminiNative => { body["generationConfig"].as_object_mut().unwrap().remove("maxOutputTokens"); }
            NativeProtocol::AnthropicMessages => {}
        }
    }
    let body = if route.provider.protocol == NativeProtocol::AnthropicMessages {
        canonical_json(body)
    } else {
        body
    };
    Ok(PreparedRequest { url, headers, body })
}

#[derive(Default)]
struct Call {
    id: String,
    name: String,
    args: String,
    signature: Option<String>,
}

pub struct Decoder {
    protocol: NativeProtocol,
    secrets: Vec<String>,
    names: BTreeMap<String, ToolName>,
    id: String,
    text: String,
    reasoning: String,
    blocks: BTreeMap<usize, Value>,
    calls: BTreeMap<usize, Call>,
    input_tokens: i64,
    output_tokens: i64,
    cached_tokens: i64,
    cache_creation_tokens: i64,
    uncached_tokens: i64,
    terminal: bool,
    chat_finished: bool,
    active_kind: Option<&'static str>,
    active_id: String,
    segment: u32,
}

impl Decoder {
    pub fn new(request: &NativeRequest) -> Self {
        Self {
            protocol: request.route.provider.protocol,
            secrets: error_secrets(request),
            names: tool_names(&request.tools).1,
            id: format!("ax_{}", uuid::Uuid::new_v4().simple()),
            text: String::new(),
            reasoning: String::new(),
            blocks: BTreeMap::new(),
            calls: BTreeMap::new(),
            input_tokens: 0,
            output_tokens: 0,
            cached_tokens: 0,
            cache_creation_tokens: 0,
            uncached_tokens: 0,
            terminal: false,
            chat_finished: false,
            active_kind: None,
            active_id: String::new(),
            segment: 0,
        }
    }
    fn anthropic_usage(&mut self, usage: &Value) {
        if let Some(tokens) = usage["input_tokens"].as_i64() {
            self.uncached_tokens = tokens.max(0);
        }
        if let Some(tokens) = usage["cache_read_input_tokens"].as_i64() {
            self.cached_tokens = tokens.max(0);
        }
        if let Some(tokens) = usage["cache_creation_input_tokens"].as_i64() {
            self.cache_creation_tokens = tokens.max(0);
        }
        self.input_tokens = self.uncached_tokens.saturating_add(self.cached_tokens)
            .saturating_add(self.cache_creation_tokens);
    }
    fn call_item(&self, call: &Call) -> Result<Value> {
        let mapping = self
            .names
            .get(&call.name)
            .context(format!("Provider returned unknown tool {}", call.name))?;
        let id = if call.id.is_empty() {
            format!("call_{}", uuid::Uuid::new_v4().simple())
        } else {
            call.id.clone()
        };
        let mut item = if mapping.custom {
            let args: Value =
                serde_json::from_str(&call.args).context("Invalid custom-tool JSON arguments")?;
            json!({"type":"custom_tool_call","id":format!("ct_{id}"),"call_id":id,"name":mapping.name,"input":args["input"].as_str().unwrap_or("")})
        } else {
            let args = if call.args.is_empty() {
                "{}"
            } else {
                &call.args
            };
            serde_json::from_str::<Value>(args).context("Invalid function-call JSON arguments")?;
            json!({"type":"function_call","id":format!("fc_{id}"),"call_id":id,"name":mapping.name,"arguments":args})
        };
        if let Some(ns) = &mapping.namespace {
            item["namespace"] = json!(ns);
        }
        if let Some(signature) = &call.signature {
            item["encrypted_content"] = json!(encode_meta(
                "gemini-call",
                &json!({"thoughtSignature":signature})
            ));
        }
        Ok(item)
    }
    fn close_active(&mut self) -> Vec<NativeEvent> {
        let mut events = Vec::new();
        let Some(kind) = self.active_kind.take() else {
            return events;
        };
        let raw = match self.protocol {
            NativeProtocol::ChatCompletions if !self.reasoning.is_empty() => {
                Some(("chat", json!({"reasoning_content":self.reasoning})))
            }
            NativeProtocol::AnthropicMessages => {
                let blocks = self
                    .blocks
                    .values()
                    .filter(|b| {
                        matches!(b["type"].as_str(), Some("thinking" | "redacted_thinking"))
                    })
                    .cloned()
                    .collect::<Vec<_>>();
                (!blocks.is_empty()).then(|| ("anthropic", json!(blocks)))
            }
            NativeProtocol::GeminiNative => {
                let blocks = self
                    .blocks
                    .values()
                    .filter(|b| b["thought"] == true)
                    .cloned()
                    .collect::<Vec<_>>();
                (!blocks.is_empty()).then(|| ("gemini", json!(blocks)))
            }
            _ => None,
        };
        if kind == "reasoning" {
            let mut item = json!({"type":"reasoning","id":self.active_id,"summary":[{"type":"summary_text","text":self.reasoning}],"encrypted_content":null});
            if let Some((protocol, data)) = raw {
                item["encrypted_content"] = json!(encode_meta(protocol, &data));
            }
            events.push(NativeEvent::Item(item));
            self.reasoning.clear();
            self.blocks.retain(|_, b| {
                !matches!(b["type"].as_str(), Some("thinking" | "redacted_thinking"))
                    && b["thought"] != true
            });
        } else {
            events.push(NativeEvent::Item(json!({"type":"message","id":self.active_id,"role":"assistant","content":[{"type":"output_text","text":self.text}]})));
            self.text.clear();
        }
        events
    }
    fn begin(&mut self, kind: &'static str) -> Vec<NativeEvent> {
        if self.active_kind == Some(kind) {
            return Vec::new();
        }
        let mut events = self.close_active();
        self.segment += 1;
        self.active_kind = Some(kind);
        self.active_id = format!("ax_{}_{}", self.id, self.segment);
        let item = if kind == "reasoning" {
            json!({"type":"reasoning","id":self.active_id,"summary":[],"encrypted_content":null})
        } else {
            json!({"type":"message","id":self.active_id,"role":"assistant","content":[]})
        };
        events.push(NativeEvent::ItemAdded(item));
        events
    }
    // Empty siblings and transport metadata are not semantic transitions.
    // In particular, begin("reasoning") would finish an active text message.
    fn text_delta(&mut self, kind: &'static str, text: &str) -> Vec<NativeEvent> {
        if text.is_empty() {
            return Vec::new();
        }
        let mut events = self.begin(kind);
        if kind == "reasoning" {
            self.reasoning.push_str(text);
            events.push(NativeEvent::Thinking(text.to_owned()));
        } else {
            self.text.push_str(text);
            events.push(NativeEvent::Text(text.to_owned()));
        }
        events
    }
    fn finish(&mut self) -> Result<Vec<NativeEvent>> {
        if self.terminal {
            return Ok(Vec::new());
        }
        let mut events = self.close_active();
        for call in self.calls.values() {
            let item = self.call_item(call)?;
            events.push(NativeEvent::ItemAdded(item.clone()));
            events.push(NativeEvent::Item(item));
        }
        events.push(NativeEvent::Completed {
            id: self.id.clone(),
            input_tokens: self.input_tokens,
            output_tokens: self.output_tokens,
            cached_tokens: self.cached_tokens,
        });
        self.terminal = true;
        Ok(events)
    }
    pub fn feed(&mut self, event: &str, data: &str) -> Result<Vec<NativeEvent>> {
        if self.terminal {
            return Ok(Vec::new());
        }
        if data == "[DONE]" {
            return self.finish();
        }
        let value: Value = serde_json::from_str(data).context("Invalid streaming JSON")?;
        if !value["error"].is_null() {
            bail!(
                "Provider stream error: {}",
                sanitize_error_detail(&value["error"].to_string(), &self.secrets)
            );
        }
        let kind = value["type"].as_str().unwrap_or(event);
        if kind.starts_with("response.") && self.protocol != NativeProtocol::Responses
            || matches!(
                kind,
                "message_start"
                    | "message_delta"
                    | "message_stop"
                    | "content_block_start"
                    | "content_block_delta"
                    | "content_block_stop"
            ) && self.protocol != NativeProtocol::AnthropicMessages
        {
            bail!(
                "Provider protocol mismatch: configured {:?}, received {}",
                self.protocol,
                sanitize_error_detail(kind, &self.secrets)
            );
        }
        let mut events = Vec::new();
        match self.protocol {
            NativeProtocol::Responses => {
                let kind = value["type"].as_str().unwrap_or(event);
                match kind {
                    "response.created" => events.push(NativeEvent::Created(
                        value["response"]["id"]
                            .as_str()
                            .unwrap_or(&self.id)
                            .to_owned(),
                    )),
                    "response.output_item.added" => {
                        events.push(NativeEvent::ItemAdded(responses_item(&value["item"])))
                    }
                    "response.output_text.delta" | "response.refusal.delta" => {
                        if let Some(text) = value["delta"].as_str().filter(|text| !text.is_empty()) {
                            events.push(NativeEvent::Text(text.to_owned()));
                        }
                    }
                    "response.reasoning_summary_text.delta" | "response.reasoning_text.delta" => {
                        if let Some(text) = value["delta"].as_str().filter(|text| !text.is_empty()) {
                            events.push(NativeEvent::Thinking(text.to_owned()));
                        }
                    }
                    "response.function_call_arguments.delta"
                    | "response.custom_tool_call_input.delta" => {
                        if let Some(delta) = value["delta"].as_str().filter(|delta| !delta.is_empty()) {
                            events.push(NativeEvent::ToolDelta {
                                id: value["item_id"].as_str().unwrap_or("").to_owned(),
                                call_id: value["call_id"].as_str().map(str::to_owned),
                                delta: delta.to_owned(),
                            })
                        }
                    }
                    "response.output_item.done" => {
                        events.push(NativeEvent::Item(responses_item(&value["item"])))
                    }
                    "response.completed" => {
                        let r = &value["response"];
                        self.id = r["id"].as_str().unwrap_or(&self.id).to_owned();
                        self.input_tokens = r["usage"]["input_tokens"].as_i64().unwrap_or(0);
                        self.output_tokens = r["usage"]["output_tokens"].as_i64().unwrap_or(0);
                        self.cached_tokens = r["usage"]["input_tokens_details"]["cached_tokens"]
                            .as_i64()
                            .unwrap_or(0);
                        events.extend(self.finish()?);
                    }
                    "response.failed" | "response.incomplete" | "error" => {
                        let details = json!({
                            "status": value["response"]["status"],
                            "incomplete_details": value["response"]["incomplete_details"],
                            "error": value["response"]["error"],
                        });
                        bail!(
                            "Responses stream terminated without completion: {kind}: {}",
                            sanitize_error_detail(&details.to_string(), &self.secrets)
                        )
                    }
                    _ => {}
                }
            }
            NativeProtocol::ChatCompletions => {
                if let Some(id) = value["id"].as_str().filter(|id| !id.is_empty() && self.segment == 0) {
                    self.id = id.to_owned();
                }
                if !value["usage"].is_null() {
                    self.input_tokens = value["usage"]["prompt_tokens"].as_i64().unwrap_or(self.input_tokens);
                    self.output_tokens = value["usage"]["completion_tokens"].as_i64().unwrap_or(self.output_tokens);
                    self.cached_tokens = value["usage"]["prompt_tokens_details"]["cached_tokens"]
                        .as_i64()
                        .unwrap_or(self.cached_tokens);
                }
                if self.chat_finished {
                    return Ok(events);
                }
                for choice in value["choices"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|c| c["index"].as_u64().unwrap_or(0) == 0)
                {
                    let d = &choice["delta"];
                    if let Some(text) = d["reasoning_content"]
                        .as_str()
                        .filter(|text| !text.is_empty())
                        .or_else(|| d["reasoning"].as_str().filter(|text| !text.is_empty()))
                    {
                        events.extend(self.text_delta("reasoning", text));
                    }
                    if let Some(text) = d["content"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .or_else(|| d["refusal"].as_str().filter(|s| !s.is_empty()))
                    {
                        events.extend(self.text_delta("message", text));
                    }
                    for tool in d["tool_calls"].as_array().into_iter().flatten().filter(|tool| {
                        ["/id", "/function/name", "/function/arguments"].iter().any(|path| {
                            tool.pointer(path).and_then(Value::as_str).is_some_and(|text| !text.is_empty())
                        })
                    }) {
                        events.extend(self.close_active());
                        let index = tool["index"].as_u64().unwrap_or(0) as usize;
                        let call = self.calls.entry(index).or_default();
                        if let Some(id) = tool["id"].as_str() {
                            call.id = id.to_owned();
                        }
                        if let Some(name) = tool["function"]["name"].as_str() {
                            call.name.push_str(name);
                        }
                        if let Some(args) = tool["function"]["arguments"].as_str().filter(|args| !args.is_empty()) {
                            call.args.push_str(args);
                            events.push(NativeEvent::ToolDelta {
                                id: call.id.clone(),
                                call_id: Some(call.id.clone()),
                                delta: args.to_owned(),
                            });
                        }
                    }
                    if let Some(reason) = choice["finish_reason"].as_str() {
                        if !matches!(reason, "stop" | "tool_calls" | "function_call") {
                            bail!(
                                "Chat stream ended early: {}",
                                sanitize_error_detail(&choice.to_string(), &self.secrets)
                            );
                        }
                        // Finish the semantic segment now; usage may still arrive
                        // before [DONE], which completes the response only once.
                        events.extend(self.close_active());
                        self.chat_finished = true;
                    }
                }
            }
            NativeProtocol::AnthropicMessages => {
                let kind = value["type"].as_str().unwrap_or(event);
                let index = value["index"].as_u64().unwrap_or(0) as usize;
                match kind {
                    "message_start" => {
                        let m = &value["message"];
                        self.id = m["id"].as_str().unwrap_or(&self.id).to_owned();
                        self.anthropic_usage(&m["usage"]);
                        events.push(NativeEvent::Created(self.id.clone()));
                    }
                    "content_block_start" => {
                        let block = value["content_block"].clone();
                        if block["type"] == "tool_use" {
                            events.extend(self.close_active());
                            let mut call = Call {
                                id: block["id"].as_str().unwrap_or("").to_owned(),
                                name: block["name"].as_str().unwrap_or("").to_owned(),
                                ..Default::default()
                            };
                            if block["input"].as_object().is_some_and(|v| !v.is_empty()) {
                                call.args = block["input"].to_string();
                            }
                            self.calls.insert(index, call);
                        }
                        if block["type"] == "redacted_thinking"
                            && block["data"].as_str().is_some_and(|data| !data.is_empty())
                        {
                            events.extend(self.begin("reasoning"));
                        }
                        if block["type"] == "thinking" {
                            if let Some(text) = block["thinking"].as_str() {
                                events.extend(self.text_delta("reasoning", text));
                            }
                        }
                        if let Some(text) = block["text"].as_str() {
                            events.extend(self.text_delta("message", text));
                        }
                        self.blocks.insert(index, block);
                    }
                    "content_block_delta" => {
                        let d = &value["delta"];
                        match d["type"].as_str().unwrap_or("") {
                            "text_delta" => {
                                let t = d["text"].as_str().unwrap_or("");
                                events.extend(self.text_delta("message", t));
                            }
                            "thinking_delta" => {
                                let t = d["thinking"].as_str().unwrap_or("");
                                if t.is_empty() {
                                    return Ok(events);
                                }
                                events.extend(self.text_delta("reasoning", t));
                                let block = self
                                    .blocks
                                    .entry(index)
                                    .or_insert_with(|| json!({"type":"thinking","thinking":""}));
                                let text =
                                    format!("{}{}", block["thinking"].as_str().unwrap_or(""), t);
                                block["thinking"] = json!(text);
                            }
                            "signature_delta" => {
                                let block = self
                                    .blocks
                                    .entry(index)
                                    .or_insert_with(|| json!({"type":"thinking","thinking":""}));
                                block["signature"] = json!(format!(
                                    "{}{}",
                                    block["signature"].as_str().unwrap_or(""),
                                    d["signature"].as_str().unwrap_or("")
                                ));
                            }
                            "input_json_delta" => {
                                let t = d["partial_json"].as_str().unwrap_or("");
                                if t.is_empty() {
                                    return Ok(events);
                                }
                                let call = self.calls.entry(index).or_default();
                                call.args.push_str(t);
                                events.push(NativeEvent::ToolDelta {
                                    id: call.id.clone(),
                                    call_id: Some(call.id.clone()),
                                    delta: t.into(),
                                });
                            }
                            _ => {}
                        }
                    }
                    "content_block_stop" => {
                        if let Some(call) = self.calls.get_mut(&index) {
                            if call.args.is_empty() {
                                call.args = "{}".into();
                            }
                        }
                        // A provider content-block boundary is not necessarily
                        // a UI message boundary. Keep adjacent text blocks joined;
                        // reasoning/signatures close at the next real transition.
                    }
                    "message_delta" => {
                        self.anthropic_usage(&value["usage"]);
                        self.output_tokens = value["usage"]["output_tokens"]
                            .as_i64()
                            .unwrap_or(self.output_tokens);
                        if let Some(reason) = value["delta"]["stop_reason"].as_str() {
                            if !matches!(
                                reason,
                                "end_turn" | "tool_use" | "stop_sequence" | "refusal"
                            ) {
                                bail!(
                                    "Anthropic stream ended early: {}",
                                    sanitize_error_detail(
                                        &value["delta"].to_string(),
                                        &self.secrets
                                    )
                                );
                            }
                        }
                    }
                    "message_stop" => events.extend(self.finish()?),
                    "error" => bail!(
                        "Anthropic stream error: {}",
                        sanitize_error_detail(&value.to_string(), &self.secrets)
                    ),
                    _ => {}
                }
            }
            NativeProtocol::GeminiNative => {
                if let Some(id) = value["responseId"].as_str().filter(|id| !id.is_empty() && self.segment == 0) {
                    self.id = id.to_owned();
                }
                if !value["usageMetadata"].is_null() {
                    self.input_tokens = value["usageMetadata"]["promptTokenCount"]
                        .as_i64()
                        .unwrap_or(0);
                    self.output_tokens = value["usageMetadata"]["candidatesTokenCount"]
                        .as_i64()
                        .unwrap_or(0)
                        + value["usageMetadata"]["thoughtsTokenCount"]
                            .as_i64()
                            .unwrap_or(0);
                    self.cached_tokens = value["usageMetadata"]["cachedContentTokenCount"]
                        .as_i64()
                        .unwrap_or(0);
                }
                for candidate in value["candidates"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|c| c["index"].as_u64().unwrap_or(0) == 0)
                {
                    for part in candidate["content"]["parts"]
                        .as_array()
                        .into_iter()
                        .flatten()
                    {
                        if let Some(text) = part["text"].as_str().filter(|text| !text.is_empty()) {
                            if part["thought"] == true {
                                events.extend(self.text_delta("reasoning", text));
                                let index = self.blocks.len();
                                self.blocks.insert(index, part.clone());
                            } else {
                                events.extend(self.text_delta("message", text));
                            }
                        }
                        if part["functionCall"].as_object().is_some_and(|call| !call.is_empty()) {
                            events.extend(self.close_active());
                            let index = self.calls.len();
                            self.calls.insert(
                                index,
                                Call {
                                    id: part["functionCall"]["id"]
                                        .as_str()
                                        .map(str::to_owned)
                                        .unwrap_or_else(|| {
                                            format!("call_{}", uuid::Uuid::new_v4().simple())
                                        }),
                                    name: part["functionCall"]["name"]
                                        .as_str()
                                        .unwrap_or("")
                                        .to_owned(),
                                    args: part["functionCall"]["args"].to_string(),
                                    signature: part["thoughtSignature"].as_str().map(str::to_owned),
                                },
                            );
                        }
                    }
                    if let Some(reason) = candidate["finishReason"].as_str() {
                        if reason != "STOP" {
                            bail!("Gemini stream ended early: {}", sanitize_error_detail(&json!({"finishReason":reason,"finishMessage":candidate["finishMessage"],"safetyRatings":candidate["safetyRatings"]}).to_string(), &self.secrets));
                        }
                        events.extend(self.finish()?);
                    }
                }
                if !value["promptFeedback"]["blockReason"].is_null() {
                    bail!(
                        "Gemini returned no completion: {}",
                        sanitize_error_detail(&value["promptFeedback"].to_string(), &self.secrets)
                    );
                }
            }
        }
        Ok(events)
    }
    pub fn is_terminal(&self) -> bool {
        self.terminal
    }
    pub fn end_of_stream(&mut self) -> Result<Vec<NativeEvent>> {
        if self.terminal || self.protocol == NativeProtocol::ChatCompletions && self.chat_finished {
            return self.finish();
        }
        bail!("Provider disconnected before its terminal event")
    }
}

pub async fn stream(request: NativeRequest, tx: mpsc::Sender<Result<NativeEvent>>) {
    let cwd = std::env::current_dir().unwrap_or_default();
    stream_in_workspace(request, tx, cwd).await;
}

pub async fn stream_in_workspace(
    request: NativeRequest,
    tx: mpsc::Sender<Result<NativeEvent>>,
    cwd: std::path::PathBuf,
) {
    let result = if request.route.model.image_generation || request.route.model.video_generation {
        crate::tools::imagegen_stream(&request, &tx, &cwd).await
    } else {
        stream_inner(&request, &tx).await
    };
    if let Err(error) = result {
        let _ = tx.send(Err(error)).await;
    }
}

#[derive(Debug)]
pub struct ProviderHttpError {
    pub status: u16,
    pub endpoint: String,
    pub detail: String,
}

impl ProviderHttpError {
    pub fn retryable(&self) -> bool {
        self.status == 429 || self.status >= 500
    }
}

impl std::fmt::Display for ProviderHttpError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "Provider HTTP {} at {}: {}",
            self.status, self.endpoint, self.detail
        )
    }
}

impl std::error::Error for ProviderHttpError {}

pub fn retryable_error(error: &anyhow::Error) -> bool {
    if let Some(http) = error.downcast_ref::<ProviderHttpError>() {
        return http.retryable();
    }
    error
        .downcast_ref::<reqwest::Error>()
        .is_some_and(|network| network.is_timeout() || network.is_connect() || network.is_body())
}

fn error_secrets(request: &NativeRequest) -> Vec<String> {
    std::iter::once(request.route.api_key.as_str())
        .chain(
            request
                .route
                .provider
                .headers
                .iter()
                .filter(|(k, _)| {
                    let k = k.to_ascii_lowercase();
                    k.contains("auth") || k.contains("key") || k.contains("token") || k == "cookie"
                })
                .map(|(_, v)| v.as_str()),
        )
        .filter(|secret| !secret.is_empty())
        .map(str::to_owned)
        .collect()
}

fn sanitize_error_detail(detail: &str, secrets: &[String]) -> String {
    let mut detail = detail.to_owned();
    for secret in secrets {
        detail = detail.replace(secret, "[redacted]");
        if let Ok(encoded) = serde_json::to_string(secret) {
            let escaped = &encoded[1..encoded.len() - 1];
            if !escaped.is_empty() {
                detail = detail.replace(escaped, "[redacted]");
            }
        }
    }
    let detail: String = detail
        .chars()
        .filter(|c| !c.is_control() || *c == '\n' || *c == '\t')
        .take(4096)
        .collect();
    if detail.trim().is_empty() {
        "Empty upstream error response".into()
    } else {
        detail
    }
}

pub(crate) fn http_error_detail(bytes: &[u8], request: &NativeRequest) -> String {
    let raw = String::from_utf8_lossy(bytes);
    sanitize_error_detail(&raw, &error_secrets(request))
}

async fn stream_inner(
    request: &NativeRequest,
    tx: &mpsc::Sender<Result<NativeEvent>>,
) -> Result<()> {
    let mut prepared = prepare(request)?;
    log_effort(request, &prepared.body);
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(300))
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    // Compatibility retries happen only before any events/tools are emitted.
    let mut adaptive_retried = false;
    let response = loop {
        let mut builder = client.post(&prepared.url).json(&prepared.body)
            .header("accept", "text/event-stream");
        for (key, value) in &prepared.headers {
            builder = builder.header(key, value);
        }
        let mut response =
            tokio::select! { _=tx.closed()=>return Ok(()),result=builder.send()=>result? };
        if response.status().is_success() {
            break response;
        }
        let status = response.status().as_u16();
        let mut bytes = Vec::new();
        while bytes.len() < 16 * 1024 {
            let chunk = tokio::select! {
                _ = tx.closed() => return Ok(()),
                result = tokio::time::timeout(Duration::from_secs(10), response.chunk()) => result,
            };
            match chunk {
                Ok(Ok(Some(chunk))) => {
                    let remaining = 16 * 1024 - bytes.len();
                    bytes.extend_from_slice(&chunk[..chunk.len().min(remaining)]);
                }
                _ => break,
            }
        }
        let detail = http_error_detail(&bytes, request);
        if !adaptive_retried && retry_adaptive_thinking(request, &mut prepared.body, status, &detail) {
            adaptive_retried = true;
            log_effort(request, &prepared.body);
            continue;
        }
        if status == 400
            && prepared.body.pointer("/reasoning/effort").and_then(Value::as_str) == Some("persistent")
        {
            // Keep the relay body in the user-facing error, not the persistent log.
            eprintln!("AXHUB_UPSTREAM_REJECTED status=400 protocol=responses effort=persistent");
        }
        if downgrade_review_format(request, &mut prepared.body, status, &detail) {
            continue;
        }
        return Err(ProviderHttpError {
            status,
            endpoint: prepared
                .url
                .split('?')
                .next()
                .unwrap_or(&prepared.url)
                .to_string(),
            detail,
        }
        .into());
    };
    let mut decoder = Decoder::new(request);
    let mut events = response.bytes_stream().eventsource();
    loop {
        let next = tokio::select! { _=tx.closed()=>return Ok(()),result=events.next()=>result };
        let Some(event) = next else { break };
        let event = event.context("Provider streaming transport failed")?;
        if event.data.trim().is_empty() {
            continue;
        }
        let decoded = decoder.feed(&event.event, &event.data).map_err(|error| {
            anyhow::anyhow!(
                "{:?} stream at {} (model {}): {error}",
                request.route.provider.protocol,
                prepared.url,
                request.route.model.model,
            )
        })?;
        for item in decoded {
            if tx.send(Ok(item)).await.is_err() {
                return Ok(());
            }
        }
        if decoder.is_terminal() {
            return Ok(());
        }
    }
    for item in decoder.end_of_stream()? {
        if tx.send(Ok(item)).await.is_err() {
            break;
        }
    }
    Ok(())
}

fn retry_adaptive_thinking(request: &NativeRequest, body: &mut Value, status: u16, detail: &str) -> bool {
    if status != 400
        || body["thinking"]["type"] == "disabled"
        || request.route.model.reasoning_effort.as_deref().and_then(effort_level) == Some("none")
    {
        return false;
    }
    let detail = detail.to_ascii_lowercase();
    if !(detail.contains("thinking.type.enabled") && detail.contains("not supported")
        || detail.contains("thinking.type.adaptive") && detail.contains("use"))
    {
        return false;
    }
    if request.route.provider.protocol != NativeProtocol::AnthropicMessages {
        if !request.route.model.model.to_ascii_lowercase().contains("claude-") {
            return false;
        }
        match request.route.provider.protocol {
            NativeProtocol::Responses => body["reasoning"]["effort"] = json!("auto"),
            NativeProtocol::ChatCompletions => body["reasoning_effort"] = json!("auto"),
            _ => return false,
        }
        return true;
    }
    body["thinking"] = json!({"type":"adaptive"});
    let effort = request.route.model.reasoning_effort.as_deref().and_then(effort_level);
    let automatic = request.route.model.reasoning_effort.as_deref()
        .is_some_and(|value| value.trim().eq_ignore_ascii_case("auto"));
    if effort != Some("persistent") || !request.route.model.claude_persistent_adaptive {
        if let Some(selected) = effort.or_else(|| (!automatic).then_some(request.route.model.thinking_budget).flatten()
            .filter(|value| *value > 0).map(|_| "medium")) {
            body["output_config"]["effort"] = json!(adaptive_effort(&request.route.model.model, selected));
        }
    } else if let Some(output) = body["output_config"].as_object_mut() {
        output.remove("effort");
    }
    true
}

fn downgrade_review_format(request: &NativeRequest, body: &mut Value, status: u16, detail: &str) -> bool {
    let Some(schema) = request.output_schema.as_ref().filter(|schema| guardian_review_schema(schema)) else { return false; };
    if request.route.provider.protocol != NativeProtocol::ChatCompletions
        || ![400, 422].contains(&status)
        || body["response_format"]["type"] != "json_schema"
    {
        return false;
    }
    let detail = detail.to_ascii_lowercase();
    if !(detail.contains("response_format") || detail.contains("json_schema"))
        || !(detail.contains("support") || detail.contains("must be") || detail.contains("allowed"))
    {
        return false;
    }
    let Some(system) = body["messages"].get_mut(0) else { return false; };
    let Some(content) = system["content"].as_str() else { return false; };
    system["content"] = json!(format!("{content}\nReturn a JSON object matching this schema: {schema}"));
    body["response_format"] = json!({"type":"json_object"});
    true
}

pub fn guardian_review_schema(schema: &Value) -> bool {
    ["outcome", "risk_level", "user_authorization"].iter()
        .all(|key| schema["properties"].get(*key).is_some())
}

pub fn decode_opaque(data: &str) -> Result<Vec<u8>> {
    Ok(base64::engine::general_purpose::STANDARD.decode(data)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{Kernel, Model, Provider};

    #[test]
    fn malformed_long_tool_history_is_only_repaired_on_the_wire() {
        let mut history = vec![json!({"type":"message","role":"user","content":[{"type":"input_text","text":"Continue"}]})];
        for index in 0..250 {
            let id = format!("call_{index}");
            history.push(json!({"type":"function_call","name":"lookup","call_id":id,"arguments":"{}"}));
            history.push(json!({"type":"function_call_output","call_id":id,"output":"Valid result"}));
        }
        history.extend([
            json!({"type":"function_call_output","output":"Missing ID"}),
            json!({"type":"function_call","name":"unfinished","call_id":"pending","arguments":"{}"}),
            json!({"type":"function_call_output","call_id":"orphan","output":"Orphaned result"}),
            json!({"type":"function_call_output","call_id":"","output":"Empty ID"}),
            json!({"type":"message","role":"tool","content":"Legacy raw tool message"}),
        ]);
        for protocol in [NativeProtocol::ChatCompletions, NativeProtocol::AnthropicMessages, NativeProtocol::GeminiNative] {
            let mut req = request(protocol);
            req.input = history.clone();
            let body = prepare(&req).unwrap().body;
            let count = match protocol {
                NativeProtocol::ChatCompletions => {
                    let mut ids = std::collections::HashSet::new();
                    let mut count = 0;
                    for message in body["messages"].as_array().unwrap() {
                        for call in message["tool_calls"].as_array().into_iter().flatten() {
                            assert!(ids.insert(call["id"].as_str().unwrap()));
                        }
                        if message["role"] == "tool" {
                            assert!(ids.remove(message["tool_call_id"].as_str().unwrap()));
                            count += 1;
                        }
                    }
                    assert!(ids.is_empty());
                    count
                }
                NativeProtocol::AnthropicMessages => body["messages"].as_array().unwrap().iter()
                    .flat_map(|message| message["content"].as_array().unwrap())
                    .filter(|block| block["type"] == "tool_result").count(),
                NativeProtocol::GeminiNative => body["contents"].as_array().unwrap().iter()
                    .flat_map(|message| message["parts"].as_array().unwrap())
                    .filter(|block| block.get("functionResponse").is_some()).count(),
                _ => unreachable!(),
            };
            assert_eq!(count, 250);
            assert!(body.to_string().contains("Orphaned result"));
            assert!(body.to_string().contains("Legacy raw tool message"));
            assert_eq!(req.input, history);
        }
    }

    #[test]
    fn recovered_cross_protocol_history_repairs_unpaired_output_before_chat_encoding() {
        let home = tempfile::tempdir().unwrap();
        let origin = request(NativeProtocol::Responses);
        let mut original = origin.input.clone();
        original.push(json!({"type":"function_call_output","output":"Recovered orphan"}));
        let compacted = vec![json!({"type":"compaction","encrypted_content":"fixture-opaque-checkpoint"})];
        crate::portable_history::save(home.path(), &origin.route, &original, &compacted).unwrap();
        let mut destination = request(NativeProtocol::ChatCompletions);
        destination.route.model.kernel = Kernel::Dsh;
        destination.input = compacted;
        let messages = prepare_with_home(&destination, home.path()).unwrap().body["messages"].clone();
        assert!(messages.as_array().unwrap().iter().all(|message| message["role"] != "tool"));
        assert!(messages.to_string().contains("Recovered orphan"));
    }

    #[test]
    fn guardian_relay_fallback_preserves_the_policy_and_requires_json() {
        let mut req = request(NativeProtocol::ChatCompletions);
        req.instructions = "Review this action under the existing policy".to_owned();
        req.output_schema = Some(json!({"type":"object","properties":{
            "outcome":{"type":"string"},"risk_level":{"type":"string"},
            "user_authorization":{"type":"string"}
        }}));
        let mut body = prepare(&req).unwrap().body;
        let error = "response_format json_schema not supported";
        assert!(!downgrade_review_format(&req, &mut body, 403, error));
        assert!(!downgrade_review_format(&req, &mut body, 400, "Context length exceeded"));
        assert!(downgrade_review_format(&req, &mut body, 400, error));
        assert_eq!(body["response_format"]["type"], "json_object");
        assert!(body["messages"][0]["content"].as_str().unwrap().starts_with(&req.instructions));
        assert!(!downgrade_review_format(&req, &mut body, 400, error));
    }

    #[test]
    fn callable_mcp_namespace_survives_kernel_tool_selection() {
        let tools = vec![
            json!({"type":"function","name":"exec_command"}),
            json!({"type":"namespace","name":"reports","tools":[{"type":"function","name":"summary"}]})
        ];
        let retained: Vec<_> = tools.into_iter().filter(preserve_namespaced_tool).collect();
        let (_, names) = tool_names(&retained);
        assert_eq!(names.len(), 1);
        assert_eq!(names["reports__summary"].namespace.as_deref(), Some("reports"));
    }

    fn request(protocol: NativeProtocol) -> NativeRequest {
        NativeRequest {
            route: Route {
                provider: Provider {
                    base_url: "https://api.example.com/v1".into(),
                    protocol,
                    ..Default::default()
                },
                model: Model {
                    model: "test".into(),
                    kernel: Kernel::Claude,
                    ..Default::default()
                },
                api_key: "test-not-a-secret".into(),
                instructions: String::new(),
            },
            instructions: "test system".into(),
            input: vec![
                json!({"type":"message","role":"user","content":[{"type":"input_text","text":"hello"}]}),
            ],
            tools: crate::kernels::schemas(Kernel::Claude),
            service_tier: None,
            output_schema: None,
        }
    }
    #[test]
    fn four_native_endpoints_and_system_shapes() {
        for p in [
            NativeProtocol::Responses,
            NativeProtocol::ChatCompletions,
            NativeProtocol::AnthropicMessages,
            NativeProtocol::GeminiNative,
        ] {
            let prepared = prepare(&request(p)).unwrap();
            assert!(prepared.body.to_string().contains("test system"));
            assert!(!prepared.body.to_string().contains("test-not-a-secret"));
            match p {
                NativeProtocol::Responses => assert!(prepared.url.ends_with("/responses")),
                NativeProtocol::ChatCompletions => {
                    assert!(prepared.url.ends_with("/chat/completions"))
                }
                NativeProtocol::AnthropicMessages => {
                    assert!(prepared.url.ends_with("/messages"));
                    assert_eq!(
                        prepared.body["system"][0]["cache_control"]["type"],
                        "ephemeral"
                    );
                }
                NativeProtocol::GeminiNative => {
                    assert!(prepared.url.contains(":streamGenerateContent?alt=sse"))
                }
            }
        }
    }
    #[test]
    fn guardian_structured_assessment_is_preserved_in_all_protocols() {
        let schema = json!({"type":"object","properties":{"decision":{"type":"string","enum":["allow","deny"]}},"required":["decision"],"additionalProperties":false});
        for protocol in [NativeProtocol::Responses,NativeProtocol::ChatCompletions,NativeProtocol::AnthropicMessages,NativeProtocol::GeminiNative] {
            let mut req = request(protocol); req.output_schema = Some(schema.clone());
            req.route.model.kernel = Kernel::Agy; req.tools = crate::kernels::schemas(Kernel::Agy);
            let prepared = prepare(&req).unwrap();
            let result = match protocol {
                NativeProtocol::Responses => &prepared.body["text"]["format"]["schema"],
                NativeProtocol::ChatCompletions => &prepared.body["response_format"]["json_schema"]["schema"],
                NativeProtocol::AnthropicMessages => &prepared.body["output_config"]["format"]["schema"],
                NativeProtocol::GeminiNative => &prepared.body["generationConfig"]["responseJsonSchema"],
            };
            assert_eq!(result, &schema);
            if protocol == NativeProtocol::GeminiNative {
                assert!(!prepared.body["tools"].to_string().contains("additionalProperties"));
                assert!(prepared.body["tools"].to_string().contains("view_file"));
            }
        }
    }
    #[test]
    fn service_tiers_follow_each_protocol_and_are_absent_when_disabled() {
        for protocol in [
            NativeProtocol::Responses,
            NativeProtocol::ChatCompletions,
            NativeProtocol::AnthropicMessages,
            NativeProtocol::GeminiNative,
        ] {
            let mut req = request(protocol);
            let off = prepare(&req).unwrap().body;
            assert!(
                off["service_tier"].is_null()
                    && off["speed"].is_null()
                    && off["serviceTier"].is_null()
            );
            for tier in ["priority", "ultrafast"] {
                req.service_tier = Some(tier.into());
                let body = prepare(&req).unwrap().body;
                match protocol {
                    NativeProtocol::Responses | NativeProtocol::ChatCompletions => {
                        assert_eq!(body["service_tier"], tier)
                    }
                    NativeProtocol::AnthropicMessages => assert_eq!(body["speed"], "fast"),
                    NativeProtocol::GeminiNative => assert_eq!(body["serviceTier"], "priority"),
                }
            }
        }
    }
    #[test]
    fn native_system_roles_and_empty_tool_inputs_roundtrip() {
        for protocol in [
            NativeProtocol::AnthropicMessages,
            NativeProtocol::GeminiNative,
        ] {
            let mut req = request(protocol);
            req.input.insert(0, json!({"type":"message","role":"developer","content":[{"type":"input_text","text":"Project engineering instructions"}]}));
            let body = prepare(&req).unwrap().body;
            let (instructions, conversation) = if protocol == NativeProtocol::AnthropicMessages {
                (&body["system"][0]["text"], &body["messages"])
            } else {
                (
                    &body["systemInstruction"]["parts"][0]["text"],
                    &body["contents"],
                )
            };
            assert!(
                instructions
                    .as_str()
                    .unwrap()
                    .contains("Project engineering instructions")
            );
            assert_eq!(conversation.as_array().unwrap().len(), 1);
            assert!(conversation[0].to_string().contains("hello"));
        }
        let mut decoder = Decoder::new(&request(NativeProtocol::AnthropicMessages));
        decoder.feed("content_block_start", r#"{"index":0,"content_block":{"type":"tool_use","id":"empty","name":"LS","input":{}}}"#).unwrap();
        let events = decoder.feed("message_stop", "{}").unwrap();
        assert!(
            events
                .iter()
                .any(|event| matches!(event, NativeEvent::Item(item) if item["arguments"] == "{}"))
        );
    }

    #[test]
    fn protocol_mismatch_and_real_refusal_are_not_reported_as_incomplete() {
        let mut decoder = Decoder::new(&request(NativeProtocol::AnthropicMessages));
        let error = decoder
            .feed("", r#"{"type":"response.incomplete","response":{}}"#)
            .unwrap_err()
            .to_string();
        assert!(
            error.contains("protocol mismatch")
                && error.contains("AnthropicMessages")
                && error.contains("response.incomplete")
        );
        let mut decoder = Decoder::new(&request(NativeProtocol::Responses));
        let events = decoder.feed("", r#"{"type":"response.output_item.done","item":{"type":"message","role":"assistant","content":[{"type":"refusal","refusal":"Provider refusal text"}]}}"#).unwrap();
        assert!(
            events
                .iter()
                .any(|event| matches!(event, NativeEvent::Item(item)
            if item["content"][0]["type"] == "output_text"
                && item["content"][0]["text"] == "Provider refusal text"))
        );
        let mut decoder = Decoder::new(&request(NativeProtocol::AnthropicMessages));
        decoder
            .feed(
                "content_block_delta",
                r#"{"delta":{"type":"text_delta","text":"Provider refusal text"}}"#,
            )
            .unwrap();
        decoder
            .feed("message_delta", r#"{"delta":{"stop_reason":"refusal"}}"#)
            .unwrap();
        assert!(
            decoder
                .feed("message_stop", "{}")
                .unwrap()
                .iter()
                .any(|event| matches!(event, NativeEvent::Completed { .. }))
        );
    }

    #[test]
    fn reasoning_budgets_reserve_answer_tokens_and_follow_model_versions() {
        assert_eq!(thinking_budget("high", 8192), Some(6144));
        for model in ["claude-sonnet-4-6", "claude-opus-4.7", "claude-sonnet-5-5"] {
            assert!(supports_adaptive_thinking(model), "{model}");
            let mut req = request(NativeProtocol::AnthropicMessages);
            req.route.model.model = model.into();
            req.route.model.reasoning_effort = Some("low".into());
            assert_eq!(prepare(&req).unwrap().body["thinking"]["type"], "adaptive");
        }
        for model in [
            "claude-sonnet-4-20250514",
            "claude-sonnet-4-5-20250929",
            "claude-3-7-sonnet-20250219",
        ] {
            assert!(!supports_adaptive_thinking(model), "{model}");
        }
        let mut req = request(NativeProtocol::ChatCompletions);
        req.route.model.model = "openai/gpt-5.4".into();
        let body = prepare(&req).unwrap().body;
        assert!(body["max_tokens"].is_null());
        assert!(body.get("max_completion_tokens").is_none());
        req.route.provider.protocol = NativeProtocol::GeminiNative;
        req.route.model.model = "gemini-2.5-pro".into();
        req.route.model.reasoning_effort = Some("none".into());
        assert_eq!(
            prepare(&req).unwrap().body["generationConfig"]["thinkingConfig"]["thinkingBudget"],
            128
        );
    }
    #[test]
    fn responses_replay_preserves_native_reasoning_without_forwarding_foreign_signatures() {
        let mut req = request(NativeProtocol::Responses);
        req.input.push(json!({
            "type":"function_call","name":"Read","call_id":"gemini-call","arguments":"{}",
            "encrypted_content":encode_meta("gemini-call",&json!({"thoughtSignature":"foreign-tool-signature"})),
        }));
        req.input.push(json!({
            "type":"reasoning",
            "summary":[{"type":"summary_text","text":"Previously inspected the project"}],
            "encrypted_content":encode_meta("anthropic",&json!([{"type":"thinking","thinking":"Previously inspected the project","signature":"foreign-signature"}])),
        }));
        req.input.push(json!({
            "type":"reasoning",
            "id":"rs_native",
            "summary":[],
            "encrypted_content":"openai-opaque",
        }));
        let body = prepare(&req).unwrap().body;
        let encoded = body.to_string();
        assert!(!encoded.contains(NATIVE_META));
        assert!(!encoded.contains("foreign-signature"));
        assert!(!encoded.contains("foreign-tool-signature"));
        assert!(encoded.contains("Previously inspected the project"));
        assert!(
            body["input"]
                .as_array()
                .unwrap()
                .iter()
                .any(|item| item["encrypted_content"] == "openai-opaque")
        );
        assert_eq!(body["include"][0], "reasoning.encrypted_content");
        assert!(body.get("max_output_tokens").is_none());
    }
    #[test]
    fn fragmented_chat_tools_and_reasoning_are_retained() {
        let req = request(NativeProtocol::ChatCompletions);
        let mut decoder = Decoder::new(&req);
        let mut events=decoder.feed("",r#"{"id":"r1","choices":[{"index":0,"delta":{"reasoning_content":"plan","tool_calls":[{"index":0,"id":"c1","function":{"name":"Read","arguments":"{\"file_"}}]}}]}"#).unwrap();
        events.extend(decoder.feed("",r#"{"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"path\":\"a.txt\"}"}}]},"finish_reason":"tool_calls"}]}"#).unwrap());
        events.extend(decoder.feed("", "[DONE]").unwrap());
        assert!(events.iter().any(|e|matches!(e,NativeEvent::Item(i)if i["name"]=="Read"&&i["arguments"]==r#"{"file_path":"a.txt"}"#)));
        let reasoning = events
            .iter()
            .find_map(|e| {
                if let NativeEvent::Item(i) = e {
                    if i["type"] == "reasoning" {
                        Some(i.clone())
                    } else {
                        None
                    }
                } else {
                    None
                }
            })
            .unwrap();
        assert_eq!(
            meta(&reasoning, "chat").unwrap()["reasoning_content"],
            "plan"
        );
    }
    #[test]
    fn anthropic_signature_roundtrips_without_translation() {
        let mut req = request(NativeProtocol::AnthropicMessages);
        let mut decoder = Decoder::new(&req);
        for (event, data) in [
            (
                "content_block_start",
                json!({"index":0,"content_block":{"type":"thinking","thinking":""}}),
            ),
            (
                "content_block_delta",
                json!({"index":0,"delta":{"type":"thinking_delta","thinking":"plan"}}),
            ),
            (
                "content_block_delta",
                json!({"index":0,"delta":{"type":"signature_delta","signature":"opaque-signature"}}),
            ),
        ] {
            decoder.feed(event, &data.to_string()).unwrap();
        }
        let events = decoder.feed("message_stop", "{}").unwrap();
        let item = events
            .iter()
            .find_map(|e| {
                if let NativeEvent::Item(i) = e {
                    Some(i.clone())
                } else {
                    None
                }
            })
            .unwrap();
        req.input.push(item);
        req.input.push(json!({"type":"message","role":"assistant","content":[{"type":"output_text","text":"done"}]}));
        let body = prepare(&req).unwrap().body;
        assert_eq!(
            body["messages"][1]["content"][0]["signature"],
            "opaque-signature"
        );
    }
    #[test]
    fn gemini_thought_signature_is_attached_to_original_call() {
        let req = request(NativeProtocol::GeminiNative);
        let mut decoder = Decoder::new(&req);
        let events=decoder.feed("",&json!({"candidates":[{"content":{"parts":[{"functionCall":{"name":"Read","args":{"file_path":"x"}},"thoughtSignature":"opaque"}]},"finishReason":"STOP"}]}).to_string()).unwrap();
        let item = events
            .iter()
            .find_map(|e| {
                if let NativeEvent::Item(i) = e {
                    Some(i.clone())
                } else {
                    None
                }
            })
            .unwrap();
        assert_eq!(
            meta(&item, "gemini-call").unwrap()["thoughtSignature"],
            "opaque"
        );
    }
    #[test]
    fn premature_finish_is_not_reported_as_success() {
        let mut decoder = Decoder::new(&request(NativeProtocol::ChatCompletions));
        assert!(
            decoder
                .feed("", r#"{"choices":[{"finish_reason":"length","delta":{}}]}"#)
                .is_err()
        );
        assert!(!decoder.is_terminal());
    }
    #[test]
    fn upstream_stream_failures_keep_reasons_without_exposing_credentials() {
        let cases = [
            (
                NativeProtocol::Responses,
                json!({"type":"response.incomplete","response":{"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"},"error":{"message":"test-not-a-secret"}}}),
                "max_output_tokens",
            ),
            (
                NativeProtocol::ChatCompletions,
                json!({"choices":[{"finish_reason":"content_filter","delta":{}}]}),
                "content_filter",
            ),
            (
                NativeProtocol::AnthropicMessages,
                json!({"type":"message_delta","delta":{"stop_reason":"max_tokens"}}),
                "max_tokens",
            ),
            (
                NativeProtocol::GeminiNative,
                json!({"candidates":[{"finishReason":"SAFETY","finishMessage":"test-not-a-secret"}]}),
                "SAFETY",
            ),
        ];
        for (protocol, event, reason) in cases {
            let mut decoder = Decoder::new(&request(protocol));
            let error = decoder
                .feed("", &event.to_string())
                .unwrap_err()
                .to_string();
            assert!(error.contains(reason), "{error}");
            assert!(!error.contains("test-not-a-secret"), "{error}");
            assert!(!decoder.is_terminal());
        }
    }

    #[test]
    fn anthropic_normal_stop_is_completed_and_error_body_is_retained() {
        let mut decoder = Decoder::new(&request(NativeProtocol::AnthropicMessages));
        decoder
            .feed("message_delta", r#"{"delta":{"stop_reason":"end_turn"}}"#)
            .unwrap();
        assert!(
            decoder
                .feed("message_stop", "{}")
                .unwrap()
                .iter()
                .any(|event| matches!(event, NativeEvent::Completed { .. }))
        );
        let mut decoder = Decoder::new(&request(NativeProtocol::AnthropicMessages));
        let error = decoder
            .feed(
                "error",
                r#"{"error":{"type":"overloaded_error","message":"provider busy"}}"#,
            )
            .unwrap_err()
            .to_string();
        assert!(error.contains("overloaded_error") && error.contains("provider busy"));
    }
}

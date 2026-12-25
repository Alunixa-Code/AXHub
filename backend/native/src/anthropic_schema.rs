use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

/// Anthropic requires an object at the tool root. Nested JSON Schema unions
/// remain valid; only root combinators are lowered into an object envelope.
pub fn normalize(schema: &Value) -> Value {
    let mut root = schema.as_object().cloned().unwrap_or_default();
    let mut properties: BTreeMap<String, Value> = root.remove("properties")
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default().into_iter().collect();
    let mut required = required_fields(root.remove("required").as_ref());
    let mut constraints = BTreeMap::new();
    for operator in ["allOf", "anyOf", "oneOf", "not"] {
        let Some(branches) = root.remove(operator) else { continue };
        constraints.insert(operator, branches.clone());
        let branches = if operator == "not" { vec![branches] }
            else { branches.as_array().cloned().unwrap_or_default() };
        let mut shared: Option<BTreeSet<String>> = None;
        for branch in &branches {
            let normalized = normalize(branch);
            if let Some(fields) = normalized["properties"].as_object() {
                for (name, value) in fields {
                    match properties.get_mut(name) {
                        Some(previous) if previous != value => {
                            let candidates = if operator == "allOf" { "allOf" } else { "anyOf" };
                            *previous = json!({candidates:[previous.clone(),value]});
                        }
                        None => { properties.insert(name.clone(), value.clone()); }
                        _ => {}
                    }
                }
            }
            let fields = required_fields(normalized.get("required"));
            if operator == "allOf" { required.extend(fields); }
            else if operator != "not" {
                shared = Some(match shared {
                    None => fields,
                    Some(previous) => previous.intersection(&fields).cloned().collect(),
                });
            }
        }
        if let Some(shared) = shared { required.extend(shared); }
    }
    if !constraints.is_empty() {
        // Preserve branch intent for the model; the local tool still validates
        // its original schema rather than treating this envelope as validation.
        let original = root.get("description").and_then(Value::as_str).unwrap_or("");
        root.insert("description".into(), json!(format!(
            "{original}\nArgument constraints: {}", canonical(json!(constraints)))));
    }
    root.insert("type".into(), json!("object"));
    root.insert("properties".into(), json!(properties));
    required.retain(|name| properties.contains_key(name));
    if !required.is_empty() { root.insert("required".into(), json!(required)); }
    canonical(Value::Object(root))
}

fn required_fields(value: Option<&Value>) -> BTreeSet<String> {
    value.and_then(Value::as_array).into_iter().flatten()
        .filter_map(Value::as_str).map(str::to_owned).collect()
}

pub fn canonical(value: Value) -> Value {
    match value {
        Value::Object(map) => {
            let sorted: BTreeMap<_, _> = map.into_iter()
                .map(|(key, value)| (key, canonical(value))).collect();
            Value::Object(sorted.into_iter().collect())
        }
        Value::Array(values) => Value::Array(values.into_iter().map(canonical).collect()),
        value => value,
    }
}

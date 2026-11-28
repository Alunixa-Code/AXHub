//! Official history identity and AXHub runtime routing have separate owners.
//! Only native rollout items are published; private overrides never enter shared history.
use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, OpenOptions},
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SharedIdentity {
    pub model_provider: String,
    pub model: String,
    pub reasoning_effort: Option<String>,
}

fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub fn official_defaults(home: &Path) -> SharedIdentity {
    let config = fs::read_to_string(home.join("config.toml"))
        .ok()
        .and_then(|text| toml::from_str::<toml::Value>(&text).ok())
        .unwrap_or_else(|| toml::Value::Table(Default::default()));
    let active = config
        .get("profile")
        .and_then(toml::Value::as_str)
        .and_then(|name| config.get("profiles")?.get(name));
    let setting = |name: &str| {
        active
            .and_then(|profile| profile.get(name))
            .or_else(|| config.get(name))
            .and_then(toml::Value::as_str)
    };
    SharedIdentity {
        model_provider: setting("model_provider")
            .filter(|name| !name.is_empty() && *name != "axhub")
            .unwrap_or("openai")
            .to_owned(),
        model: setting("model")
            .filter(|name| !name.is_empty() && !name.starts_with("axhub-"))
            .unwrap_or("gpt-5.4")
            .to_owned(),
        reasoning_effort: setting("model_reasoning_effort").map(compatible_effort),
    }
}

fn compatible_effort(effort: &str) -> String {
    match effort {
        "max" | "ultra" | "persistent" => "xhigh",
        value => value,
    }
    .to_owned()
}

pub fn state_path(home: &Path, thread: &str) -> Result<PathBuf> {
    if thread.len() > 64
        || thread.len() < 32
        || !thread.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
    {
        bail!("Invalid history thread ID");
    }
    Ok(home
        .join("axhub")
        .join("thread-state")
        .join(format!("{thread}.json")))
}

/// Projection rows belong to immutable rollout IDs, which can differ from the thread ID.
pub fn rollout_id(path: &Path) -> Option<String> {
    let name = path.file_name()?.to_str()?;
    let stem = name.strip_suffix(".zst").unwrap_or(name);
    let stem = stem.strip_suffix(".jsonl")?;
    let id = stem.get(stem.len().checked_sub(36)?..)?;
    uuid::Uuid::parse_str(id).ok().map(|id| id.to_string())
}

pub fn read_state(home: &Path, thread: &str) -> Result<Value> {
    let file = state_path(home, thread)?;
    match fs::read(file) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(json!({})),
        Err(error) => Err(error.into()),
    }
}

/// Atomic replacement only. Unlike settings, history must never fall back to truncation.
pub fn atomic_private(file: &Path, bytes: &[u8]) -> Result<()> {
    fs::create_dir_all(file.parent().context("Missing history parent")?)?;
    let temp = file.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| -> Result<()> {
        let mut output = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)?;
        output.write_all(bytes)?;
        output.sync_all()?;
        drop(output);
        for attempt in 0..=8 {
            match fs::rename(&temp, file) {
                Ok(()) => return Ok(()),
                Err(error) if attempt < 8 && matches!(error.raw_os_error(), Some(5 | 32 | 33)) => {
                    std::thread::sleep(std::time::Duration::from_millis(20));
                }
                Err(error) => return Err(error.into()),
            }
        }
        unreachable!()
    })();
    let _ = fs::remove_file(temp);
    result
}

pub fn metadata(value: &Value) -> Option<&Value> {
    match value["type"].as_str()? {
        "session_meta" | "turn_context" => Some(&value["payload"]),
        "event_msg" => match value["payload"]["type"].as_str()? {
            "thread_settings_applied" => Some(&value["payload"]["thread_settings"]),
            "session_configured" => Some(&value["payload"]),
            _ => None,
        },
        _ => None,
    }
}

pub fn polluted(value: &Value) -> bool {
    metadata(value).is_some_and(|meta| {
        meta["model_provider"] == "axhub" || meta["model_provider_id"] == "axhub"
    })
}

/// Infer the original identity before accepting AXHub's runtime snapshot.
pub fn identity_from_items(home: &Path, items: &[Value]) -> SharedIdentity {
    let mut identity = official_defaults(home);
    let canonical = items
        .iter()
        .find(|item| item["type"] == "session_meta")
        .and_then(|item| item["payload"]["id"].as_str());
    let canonical_provider = items
        .iter()
        .find(|item| item["type"] == "session_meta")
        .and_then(|item| item["payload"]["model_provider"].as_str())
        .filter(|provider| !provider.is_empty() && *provider != "axhub");
    if let Some(provider) = canonical_provider {
        identity.model_provider = provider.to_owned();
    }
    let mut compatible_context = true;
    for item in items {
        let Some(meta) = metadata(item) else { continue };
        if item["type"] == "session_meta" {
            let owned = meta["id"].as_str() == canonical;
            compatible_context =
                owned || meta["model_provider"].as_str() == Some(identity.model_provider.as_str());
            if !owned {
                continue;
            }
        }
        if item["type"] == "event_msg"
            && let Some(owner) = item["payload"]["thread_id"].as_str()
        {
            if Some(owner) != canonical {
                compatible_context = false;
                continue;
            }
            compatible_context = true;
        }
        if !compatible_context {
            continue;
        }
        if polluted(item) {
            break;
        }
        if let Some(provider) = meta["model_provider"]
            .as_str()
            .or_else(|| meta["model_provider_id"].as_str())
            .filter(|name| !name.is_empty())
        {
            if canonical_provider.is_some_and(|original| original != provider) {
                break;
            }
            identity.model_provider = provider.to_owned();
        }
        if let Some(model) = meta["model"].as_str().filter(|name| !name.is_empty()) {
            identity.model = model.to_owned();
        }
        if let Some(effort) = meta["effort"]
            .as_str()
            .or_else(|| meta["reasoning_effort"].as_str())
        {
            identity.reasoning_effort = Some(compatible_effort(effort));
        }
    }
    identity
}

pub fn read_metadata(path: &Path) -> Result<Vec<Value>> {
    let compressed;
    let path = if !path.is_file() && path.extension().is_some_and(|e| e == "jsonl") {
        compressed = PathBuf::from(format!("{}.zst", path.display()));
        if compressed.is_file() {
            compressed.as_path()
        } else {
            path
        }
    } else {
        path
    };
    let file = fs::File::open(path)?;
    let input: Box<dyn std::io::Read> = if path.extension().is_some_and(|e| e == "zst") {
        Box::new(zstd::stream::read::Decoder::new(file)?)
    } else {
        Box::new(file)
    };
    let mut items = Vec::new();
    for line in BufReader::new(input).lines() {
        let line = line?;
        if !(line.contains("\"session_meta\"")
            || line.contains("\"turn_context\"")
            || line.contains("\"thread_settings_applied\"")
            || line.contains("\"session_configured\""))
        {
            continue;
        }
        if let Ok(value) = serde_json::from_str::<Value>(&line)
            && metadata(&value).is_some()
        {
            items.push(value);
        }
    }
    Ok(items)
}

pub fn identity(home: &Path, thread: &str, history: &[Value]) -> Result<SharedIdentity> {
    let mut state = read_state(home, thread)?;
    if let Some(saved) = state.get("shared") {
        let saved: SharedIdentity = serde_json::from_value(saved.clone())?;
        if saved.model_provider != "axhub" && !saved.model_provider.is_empty() {
            return Ok(saved);
        }
    }
    let identity = identity_from_items(home, history);
    state["shared"] = serde_json::to_value(&identity)?;
    atomic_private(&state_path(home, thread)?, &serde_json::to_vec(&state)?)?;
    Ok(identity)
}

fn rewrite_settings(value: &mut Value, identity: &SharedIdentity) {
    let Some(object) = value.as_object_mut() else {
        return;
    };
    for key in ["model_provider", "model_provider_id"] {
        if object.contains_key(key) {
            object.insert(key.to_owned(), json!(identity.model_provider));
        }
    }
    if object.contains_key("model") {
        object.insert("model".to_owned(), json!(identity.model));
    }
    for key in ["effort", "reasoning_effort"] {
        if object.contains_key(key) {
            object.insert(key.to_owned(), json!(identity.reasoning_effort));
        }
    }
    // AXHub speed choices belong to the route, not the official provider.
    if object.contains_key("service_tier") {
        object.insert("service_tier".to_owned(), Value::Null);
    }
    if let Some(mode) = object.get_mut("collaboration_mode")
        && let Some(settings) = mode.get_mut("settings")
    {
        rewrite_settings(settings, identity);
    }
}

pub fn sanitize(home: &Path, value: &mut Value, identity: &SharedIdentity) -> Result<()> {
    match value["type"].as_str() {
        Some("session_meta" | "turn_context") => rewrite_settings(&mut value["payload"], identity),
        Some("event_msg") => match value["payload"]["type"].as_str() {
            Some("thread_settings_applied") => {
                rewrite_settings(&mut value["payload"]["thread_settings"], identity);
            }
            Some("session_configured") => rewrite_settings(&mut value["payload"], identity),
            _ => {}
        },
        Some("response_item") => {
            sanitize_native_reasoning(&mut value["payload"]);
        }
        Some("compacted") => {
            if let Some(history) = value["payload"]["replacement_history"].as_array_mut() {
                let portable = crate::portable_history::for_shared_history(home, history)?;
                let expanded = portable != *history;
                *history = portable;
                for item in history.iter_mut() {
                    sanitize_native_reasoning(item);
                }
                // Parallel envelope metadata describes the original encrypted
                // window, not the expanded portable transcript. Omit it so the
                // official reader creates fresh envelopes with matching length.
                if expanded {
                    value["payload"].as_object_mut().unwrap().remove("replacement_history_metadata");
                }
            }
        }
        _ => {}
    }
    Ok(())
}

fn sanitize_native_reasoning(value: &mut Value) {
    if value["encrypted_content"]
        .as_str()
        .is_some_and(|s| s.starts_with("axhub-native:"))
    {
        value.as_object_mut().unwrap().remove("encrypted_content");
    }
}

fn override_path(home: &Path, value: &Value) -> Result<PathBuf> {
    Ok(home
        .join("axhub")
        .join("history-overrides")
        .join(format!("{}.json", digest(&serde_json::to_vec(value)?))))
}

/// Preserve exact runtime settings/ciphertext privately before publishing their portable form.
pub fn publish(
    home: &Path,
    thread: &str,
    items: &[Value],
    identity: &SharedIdentity,
) -> Result<Vec<Value>> {
    let mut output = Vec::with_capacity(items.len());
    let mut state = read_state(home, thread)?;
    let previous = state.clone();
    for original in items {
        let mut shared = original.clone();
        sanitize(home, &mut shared, identity)?;
        if shared != *original {
            let path = override_path(home, &shared)?;
            let record = json!({ "shared": shared, "runtime": original });
            // Identity is also in the key to prevent equal snapshots crossing conversations.
            let file = path.with_file_name(format!(
                "{thread}-{}",
                path.file_name().unwrap().to_string_lossy()
            ));
            atomic_private(&file, &serde_json::to_vec(&record)?)?;
        }
        if let Some(settings) = metadata(original)
            && (settings.get("model").is_some() || settings.get("collaboration_mode").is_some())
        {
            // Whitelist routing fields; never duplicate prompts, credentials or user content.
            let mut runtime = state["runtime"].as_object().cloned().unwrap_or_default();
            for key in [
                "model",
                "effort",
                "reasoning_effort",
                "service_tier",
                "collaboration_mode",
            ] {
                if let Some(value) = settings.get(key) {
                    if key == "collaboration_mode" {
                        runtime.insert(
                            key.to_owned(),
                            json!({
                                "mode": value["mode"], "settings": {
                                    "model": value["settings"]["model"],
                                    "reasoning_effort": value["settings"]["reasoning_effort"],
                                    "developer_instructions": null,
                                }
                            }),
                        );
                    } else {
                        runtime.insert(key.to_owned(), value.clone());
                    }
                }
            }
            state["runtime"] = Value::Object(runtime);
        }
        output.push(shared);
    }
    if state != previous {
        atomic_private(&state_path(home, thread)?, &serde_json::to_vec(&state)?)?;
    }
    Ok(output)
}

pub fn restore(home: &Path, thread: &str, shared: &Value) -> Result<Value> {
    let path = override_path(home, shared)?;
    let file = path.with_file_name(format!(
        "{thread}-{}",
        path.file_name().unwrap().to_string_lossy()
    ));
    match fs::read(file) {
        Ok(bytes) => {
            let record: Value = serde_json::from_slice(&bytes)?;
            if record["shared"] != *shared {
                bail!("AXHub private history override does not match shared history");
            }
            Ok(record["runtime"].clone())
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(shared.clone()),
        Err(error) => Err(error.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn official_identity_and_runtime_snapshot_are_independent_and_reversible() -> Result<()> {
        let home = tempfile::tempdir()?;
        fs::write(
            home.path().join("config.toml"),
            "model_provider='custom'\nmodel='official-model'\n",
        )?;
        let items = vec![
            json!({"type":"session_meta","payload":{"model_provider":"openai","id":"01234567-89ab-cdef-0123-456789abcdef"}}),
            json!({"type":"event_msg","payload":{"type":"thread_settings_applied","thread_settings":{
                "model_provider_id":"openai","model":"original-model","reasoning_effort":"high"}}}),
        ];
        let thread = "01234567-89ab-cdef-0123-456789abcdef";
        let identity = identity(home.path(), thread, &items)?;
        assert_eq!(identity.model_provider, "openai");
        assert_eq!(identity.model, "original-model");
        let original = json!({"type":"event_msg","payload":{"type":"thread_settings_applied","thread_settings":{
            "model_provider_id":"axhub","model":"claude-route","reasoning_effort":"ultra","service_tier":"ultrafast",
            "collaboration_mode":{"mode":"default","settings":{"model":"claude-route","reasoning_effort":"ultra"}},
            "cwd":"workspace","approval_policy":"on-request"}}});
        let shared = publish(home.path(), thread, &[original.clone()], &identity)?;
        assert!(!polluted(&shared[0]));
        assert_eq!(
            shared[0]["payload"]["thread_settings"]["model"],
            "original-model"
        );
        assert_eq!(
            shared[0]["payload"]["thread_settings"]["approval_policy"],
            "on-request"
        );
        assert_eq!(restore(home.path(), thread, &shared[0])?, original);
        let other_thread = "11234567-89ab-cdef-0123-456789abcdef";
        assert_eq!(restore(home.path(), other_thread, &shared[0])?, shared[0]);
        assert_eq!(
            identity_from_items(home.path(), &[]).model_provider,
            "custom"
        );
        assert_eq!(
            official_defaults(tempfile::tempdir()?.path()).model_provider,
            "openai"
        );
        Ok(())
    }

    #[test]
    fn only_metadata_and_axhub_ciphertext_change() -> Result<()> {
        let home = tempfile::tempdir()?;
        let identity = official_defaults(home.path());
        let mut user = json!({"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"model_provider=axhub"}]}});
        let original = user.clone();
        sanitize(home.path(), &mut user, &identity)?;
        assert_eq!(user, original);
        let mut thought = json!({"type":"response_item","payload":{"type":"reasoning","summary":[{"type":"summary_text","text":"thought"}],"encrypted_content":"axhub-native:signature"}});
        sanitize(home.path(), &mut thought, &identity)?;
        assert!(thought["payload"].get("encrypted_content").is_none());
        thought["payload"]["encrypted_content"] = json!("official-cipher");
        let original = thought.clone();
        sanitize(home.path(), &mut thought, &identity)?;
        assert_eq!(thought, original);
        let mut gemini_call = json!({"type":"response_item","payload":{"type":"function_call","name":"Read","call_id":"call","arguments":"{}","encrypted_content":"axhub-native:gemini-call"}});
        sanitize(home.path(), &mut gemini_call, &identity)?;
        assert!(gemini_call["payload"].get("encrypted_content").is_none());
        assert_eq!(gemini_call["payload"]["arguments"], "{}");
        assert!(state_path(home.path(), "../../outside").is_err());
        Ok(())
    }

    #[test]
    fn imported_headers_and_polluted_turns_cannot_replace_original_provider() -> Result<()> {
        let home = tempfile::tempdir()?;
        fs::write(
            home.path().join("config.toml"),
            "model_provider='custom'\nmodel='official-model'\n",
        )?;
        let items = vec![
            json!({"type":"session_meta","payload":{"id":"owner","model_provider":"openai"}}),
            json!({"type":"turn_context","payload":{"model":"native-model","effort":"high"}}),
            json!({"type":"event_msg","payload":{"type":"thread_settings_applied","thread_settings":{"model_provider_id":"axhub","model":"deepseek-route"}}}),
            json!({"type":"turn_context","payload":{"model":"deepseek-route","effort":"ultra"}}),
            json!({"type":"session_meta","payload":{"id":"copied-source","model_provider":"foreign"}}),
        ];
        let identity = identity_from_items(home.path(), &items);
        assert_eq!(identity.model_provider, "openai");
        assert_eq!(identity.model, "native-model");
        assert_eq!(identity.reasoning_effort.as_deref(), Some("high"));
        Ok(())
    }

    #[test]
    fn shared_compaction_expands_only_locally_owned_ciphertext() -> Result<()> {
        let home = tempfile::tempdir()?;
        let route = crate::Route {
            provider: crate::config::Provider {
                id: "p".into(),
                ..Default::default()
            },
            model: Default::default(),
            api_key: String::new(),
            instructions: String::new(),
        };
        let input = vec![
            json!({"type":"message","role":"user","content":[{"type":"input_text","text":"preserve this context"}]}),
        ];
        let output = vec![json!({"type":"compaction","encrypted_content":"local-opaque-window"})];
        crate::portable_history::save(home.path(), &route, &input, &output)?;
        let mut compacted =
            json!({"type":"compacted","payload":{"message":"","replacement_history":output,"replacement_history_metadata":[{},{}]}});
        sanitize(home.path(), &mut compacted, &official_defaults(home.path()))?;
        assert_eq!(compacted["payload"]["replacement_history"], json!(input));
        assert!(compacted["payload"].get("replacement_history_metadata").is_none());
        let mut imported = json!({"type":"compacted","payload":{"replacement_history":[{"type":"compaction","encrypted_content":"official-import"}]}});
        let before = imported.clone();
        sanitize(home.path(), &mut imported, &official_defaults(home.path()))?;
        assert_eq!(imported, before);
        Ok(())
    }

    #[test]
    fn compressed_official_history_retains_its_provider_through_plain_path_resolution() -> Result<()>
    {
        let home = tempfile::tempdir()?;
        let plain = home.path().join("rollout.jsonl");
        let compressed = home.path().join("rollout.jsonl.zst");
        let bytes =
            br#"{"type":"session_meta","payload":{"id":"owner","model_provider":"original-custom"}}
"#;
        fs::write(compressed, zstd::stream::encode_all(bytes.as_slice(), 1)?)?;
        let items = read_metadata(&plain)?;
        assert_eq!(
            identity_from_items(home.path(), &items).model_provider,
            "original-custom"
        );
        assert!(!plain.exists());
        Ok(())
    }

    #[test]
    fn immutable_rollout_identity_is_resolved_from_plain_and_compressed_filenames() {
        let id = "01234567-89ab-cdef-0123-456789abcdef";
        for suffix in [".jsonl", ".jsonl.zst"] {
            let file = format!("rollout-2026-11-24T12-00-00-{id}{suffix}");
            assert_eq!(rollout_id(Path::new(&file)).as_deref(), Some(id));
        }
        assert!(rollout_id(Path::new("unrelated.jsonl")).is_none());
        assert!(rollout_id(Path::new(&format!("{id}.json"))).is_none());
        assert!(rollout_id(Path::new(&format!("{id}/rollout.jsonl"))).is_none());
    }

    #[test]
    fn foreign_settings_and_context_cannot_replace_canonical_identity() -> Result<()> {
        let home = tempfile::tempdir()?;
        fs::write(
            home.path().join("config.toml"),
            "model_provider='custom'\nmodel='fallback-model'\n",
        )?;
        let items = vec![
            json!({"type":"session_meta","payload":{"id":"owner","model_provider":"openai"}}),
            json!({"type":"event_msg","payload":{"type":"thread_settings_applied","thread_id":"owner","thread_settings":{
                "model_provider_id":"openai","model":"owned-model","reasoning_effort":"high"}}}),
            json!({"type":"session_meta","payload":{"id":"source","model_provider":"foreign"}}),
            json!({"type":"event_msg","payload":{"type":"thread_settings_applied","thread_id":"source","thread_settings":{
                "model_provider_id":"foreign","model":"foreign-model","reasoning_effort":"ultra"}}}),
            json!({"type":"turn_context","payload":{"model":"foreign-model","effort":"ultra"}}),
            json!({"type":"event_msg","payload":{"type":"thread_settings_applied","thread_id":"owner","thread_settings":{
                "model_provider_id":"axhub","model":"axhub-route","reasoning_effort":"ultra"}}}),
        ];
        for with_foreign_header in [true, false] {
            let history: Vec<_> = items
                .iter()
                .filter(|item| {
                    with_foreign_header
                        || item["type"] != "session_meta"
                        || item["payload"]["id"] != "source"
                })
                .cloned()
                .collect();
            let identity = identity_from_items(home.path(), &history);
            assert_eq!(identity.model_provider, "openai");
            assert_eq!(identity.model, "owned-model");
            assert_eq!(identity.reasoning_effort.as_deref(), Some("high"));
        }
        Ok(())
    }
}

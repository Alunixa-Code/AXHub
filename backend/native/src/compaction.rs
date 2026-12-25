use crate::{
    NativeProtocol, NativeRequest,
    protocols::{PreparedRequest, ProviderHttpError, http_error_detail, prepare, responses_input},
};
use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use std::time::Duration;

const MAX_RESPONSE_BYTES: usize = 32 * 1024 * 1024;
const MAX_ERROR_BYTES: usize = 8 * 1024;

tokio::task_local! {
    static COMPACTING: bool;
}

/// This scope covers server Compact and the host's summarizer fallback, including
/// automatic compaction. Tokio task locals isolate concurrent ordinary turns.
pub async fn scope<T>(future: impl std::future::Future<Output = T>) -> T {
    crate::auxiliary::scope("compaction", COMPACTING.scope(true, future)).await
}

pub fn route(mut route: crate::Route) -> crate::Route {
    if COMPACTING.try_with(|value| *value).unwrap_or(false) {
        if let Some(protocol) = route.model.compaction_protocol_override {
            route.provider.protocol = protocol;
        }
    }
    route
}

/// Recover locally owned opaque checkpoints before removing Responses-only
/// reasoning ciphertext. Missing imported checkpoints fail without losing data.
pub fn portable_input(request: &mut NativeRequest, home: &std::path::Path) -> Result<()> {
    if COMPACTING.try_with(|value| *value).unwrap_or(false)
        && request.route.provider.protocol != NativeProtocol::Responses
    {
        request.input = crate::portable_history::for_route(home, &request.route, &request.input)?;
        for item in &mut request.input {
            if item["type"] == "reasoning"
                && !crate::protocols::compatible_reasoning(item, request.route.provider.protocol) {
                if let Some(object) = item.as_object_mut() {
                    object.remove("encrypted_content");
                }
            }
        }
    }
    Ok(())
}

/// Relays may implement ordinary Responses streaming but reject Compact.
/// Authentication, rate limits and malformed successful replies are not fallbacks.
pub fn should_fallback(error: &anyhow::Error) -> bool {
    error
        .downcast_ref::<ProviderHttpError>()
        .is_some_and(|http| matches!(http.status, 400 | 404 | 405))
}

#[derive(Debug)]
pub struct CompactResponse {
    pub id: String,
    /// The entire returned window, in server order, not just its encrypted item.
    pub output: Vec<Value>,
}

pub fn prepare_compact(request: &NativeRequest) -> Result<PreparedRequest> {
    if request.route.provider.protocol != NativeProtocol::Responses {
        bail!("Server compaction requires the Responses protocol");
    }
    let prepared = prepare(request)?;
    // /responses/compact has its own JSON schema; do not send stream, store,
    // tools, reasoning, or ordinary /responses output-token parameters.
    Ok(PreparedRequest {
        url: format!("{}/compact", prepared.url),
        headers: prepared.headers,
        body: json!({
            "model": request.route.model.model,
            "instructions": request.instructions,
            "input": responses_input(
                prepared.body["input"].as_array().context("Invalid compact input")?
            ),
        }),
    })
}

pub fn parse_response(value: Value) -> Result<CompactResponse> {
    if value["object"] != "response.compaction"
        || !value["error"].is_null()
        || value.get("status").is_some_and(|s| s != "completed")
    {
        bail!("Provider returned an invalid Responses compaction envelope");
    }
    let id = value["id"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .context("Provider omitted the compaction response ID")?
        .to_owned();
    let output = value["output"]
        .as_array()
        .filter(|items| !items.is_empty())
        .context("Provider omitted the compacted output window")?
        .clone();
    let mut checkpoints = 0;
    for item in &output {
        let kind = item["type"]
            .as_str()
            .context("Provider returned an invalid compaction output item")?;
        if kind == "compaction" {
            if item["encrypted_content"]
                .as_str()
                .is_none_or(|s| s.trim().is_empty())
            {
                bail!("Provider returned an empty compaction checkpoint");
            }
            checkpoints += 1;
        }
    }
    if checkpoints == 0 {
        bail!("Provider omitted the encrypted compaction checkpoint");
    }
    Ok(CompactResponse { id, output })
}

pub async fn compact(request: &NativeRequest) -> Result<CompactResponse> {
    let prepared = prepare_compact(request)?;
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(300))
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    let mut builder = client
        .post(&prepared.url)
        .json(&prepared.body)
        .header("accept", "application/json");
    for (key, value) in &prepared.headers {
        builder = builder.header(key, value);
    }
    let mut response = builder
        .send()
        .await
        .map_err(|_| anyhow::anyhow!("Responses compaction transport failed"))?;
    if !response.status().is_success() {
        let status = response.status().as_u16();
        let mut body = Vec::new();
        // Redirects are never followed and their bodies need not be surfaced.
        if (400..=599).contains(&status) {
            while body.len() < MAX_ERROR_BYTES {
                let Ok(Some(chunk)) = response.chunk().await else {
                    break;
                };
                body.extend_from_slice(&chunk[..chunk.len().min(MAX_ERROR_BYTES - body.len())]);
            }
        }
        return Err(ProviderHttpError {
            status,
            endpoint: "/responses/compact".to_owned(),
            detail: http_error_detail(&body, request),
        }
        .into());
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if content_type != "application/json" && !content_type.ends_with("+json") {
        bail!("Responses compaction requires a JSON response");
    }
    if response
        .content_length()
        .is_some_and(|n| n > MAX_RESPONSE_BYTES as u64)
    {
        bail!("Responses compaction response exceeds the size limit");
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| anyhow::anyhow!("Responses compaction response was truncated"))?
    {
        if body.len().saturating_add(chunk.len()) > MAX_RESPONSE_BYTES {
            bail!("Responses compaction response exceeds the size limit");
        }
        body.extend_from_slice(&chunk);
    }
    let value = serde_json::from_slice(&body)
        .map_err(|_| anyhow::anyhow!("Provider returned invalid compaction JSON"))?;
    parse_response(value)
}

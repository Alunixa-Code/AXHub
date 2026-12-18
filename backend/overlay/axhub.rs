use crate::client_common::Prompt;
use axhub_native::{NativeEvent, NativeRequest};
use codex_api::{ApiError, ResponseEvent, ResponseStream};
use codex_protocol::error::{CodexErr, Result};
use codex_protocol::models::ResponseItem;
use codex_protocol::protocol::TokenUsage;
use tokio::sync::mpsc;

/// Apply the current AXHub route after any host catalog/config overrides.
pub(crate) fn context_model(
    thread: &str,
    mut model: codex_protocol::openai_models::CatalogModel,
) -> codex_protocol::openai_models::CatalogModel {
    if std::env::var_os("AXHUB_MODE").is_some()
        && let Some(limits) = axhub_native::config::configured_context_limits(
            thread, &model.slug, model.resolved_context_window(),
        )
    {
        if let Some(window) = limits.context_window {
            model.context_window = Some(window);
            model.max_context_window = Some(window);
            model.effective_context_window_percent = 100;
        }
        if limits.auto_compact_percent.is_some() {
            model.auto_compact_token_limit = Some(
                limits.auto_compact_token_limit().unwrap_or(i64::MAX),
            );
        }
    }
    model
}

pub(crate) async fn stream(
    thread_id: &str,
    model: &str,
    prompt: &Prompt,
    effort: Option<codex_protocol::openai_models::ReasoningEffort>,
    service_tier: Option<String>,
) -> Result<ResponseStream> {
    let mut route = axhub_native::config::resolve(thread_id, model)
        .await
        .map_err(|e| CodexErr::InvalidRequest(e.to_string()))?;
    route = axhub_native::compaction::route(route);
    // The native composer owns this setting, including clearing a legacy override.
    route.model.reasoning_effort = effort.map(|value| value.to_string());
    let cwd = axhub_native::config::workspace(thread_id);
    // Guardian supplies its own policy and structured assessment instructions.
    // Never replace those with a model's conversational harness.
    let structured = prompt.output_schema.is_some();
    let guardian_review = prompt.output_schema.as_ref().is_some_and(axhub_native::protocols::guardian_review_schema);
    let mut instructions = if structured { prompt.base_instructions.text.clone() }
        else { axhub_native::kernels::prompt(&route, &prompt.base_instructions.text, &cwd) };
    if !structured && !route.model.image_generation && !route.model.video_generation {
        instructions.push_str("\n\n");
        instructions.push_str(&axhub_native::workflow::instructions(
            thread_id, axhub_native::config::analyze_confirm_develop_enabled(),
        ).await);
    }
    let mut tools = codex_tools::create_tools_json_for_responses_api(&prompt.tools)?;
    if !structured && !matches!(route.model.kernel, axhub_native::Kernel::Codex | axhub_native::Kernel::Custom) {
        let native = axhub_native::kernels::schemas(route.model.kernel);
        // The host has already filtered which namespace tools are available.
        tools.retain(axhub_native::protocols::preserve_namespaced_tool);
        tools.extend(native);
    }
    let input = prompt.input.iter().map(serde_json::to_value).collect::<std::result::Result<Vec<_>,_>>()?;
    let mut request = NativeRequest {route,instructions,input,tools,service_tier,output_schema:prompt.output_schema.clone()};
    axhub_native::compaction::portable_input(&mut request, &axhub_native::config::home())
        .map_err(|e| CodexErr::InvalidRequest(e.to_string()))?;
    let (tx_native,mut rx_native) = mpsc::channel(64);
    let (tx,rx_event) = mpsc::channel(64);
    let thread = thread_id.to_owned();
    let worker = tokio::spawn(async move {
        let kind = if request.route.model.video_generation {
            "activityVideo"
        } else if request.route.model.image_generation {
            "activityImage"
        } else {
            "activityRequest"
        };
        let provider = request.route.provider.name.clone();
        let model = request.route.model.name.clone();
        axhub_native::activity::track(
            &thread,
            kind,
            &provider,
            &model,
            axhub_native::protocols::stream_in_workspace(request, tx_native, cwd),
        )
        .await;
    });
    tokio::spawn(async move {
        // Native HTTP usage covers the history that was sent, including replayed
        // reasoning. Without this event the host estimates old reasoning again,
        // making compaction see more tokens than the context ring reports.
        if tx.send(Ok(ResponseEvent::ServerReasoningIncluded(true))).await.is_err() {
            return;
        }
        loop {
            let next = tokio::select! {
                _ = tx.closed() => break,
                item = rx_native.recv() => item,
            };
            let Some(next) = next else {break};
            let event = match next {
                Ok(NativeEvent::Created(id))=>Ok(ResponseEvent::Created{response_id:Some(id)}),
                Ok(NativeEvent::ItemAdded(item))=>serde_json::from_value::<ResponseItem>(item).map(ResponseEvent::OutputItemAdded).map_err(|error| ApiError::InvalidRequest { message: error.to_string() }),
                Ok(NativeEvent::Item(item))=>serde_json::from_value::<ResponseItem>(item).map(ResponseEvent::OutputItemDone).map_err(|error| ApiError::InvalidRequest { message: error.to_string() }),
                Ok(NativeEvent::Text(text))=>Ok(ResponseEvent::OutputTextDelta(text)),
                Ok(NativeEvent::Thinking(delta))=>Ok(ResponseEvent::ReasoningSummaryDelta{delta,summary_index:0}),
                Ok(NativeEvent::ToolDelta{id,call_id,delta})=>Ok(ResponseEvent::ToolCallInputDelta{item_id:id,call_id,delta}),
                Ok(NativeEvent::Completed{id,input_tokens,output_tokens,cached_tokens})=>Ok(ResponseEvent::Completed{
                    response_id:id,
                    token_usage:Some(TokenUsage{input_tokens,output_tokens,cached_input_tokens:cached_tokens,total_tokens:input_tokens.saturating_add(output_tokens),..Default::default()}),
                    usage_metadata:None,reasoning_removals:None,end_turn:None,
                }),
                Err(error)=>{
                    if guardian_review {
                        if let Some(http) = error.downcast_ref::<axhub_native::protocols::ProviderHttpError>() {
                            eprintln!("Guardian review transport failed: HTTP {}", http.status);
                        } else {
                            eprintln!("Guardian review transport failed");
                        }
                    }
                    if axhub_native::protocols::retryable_error(&error) {
                        Err(ApiError::Stream(error.to_string()))
                    } else {
                        Err(ApiError::InvalidRequest { message: error.to_string() })
                    }
                },
            };
            if tx.send(event).await.is_err(){break;}
        }
        worker.abort();
    });
    Ok(ResponseStream {routing_affinity:None,rx_event,interrupt:None,upstream_request_id:None})
}

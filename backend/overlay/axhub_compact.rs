use std::sync::Arc;

use crate::compact::{CompactedHistoryMetadata, build_compaction_replacement_history};
use crate::context::UserGoalUpdate;
use crate::context::world_state::WorldState;
use crate::session::session::Session;
use crate::session::step_context::StepContext;
use crate::session::turn_context::TurnContext;
use axhub_native::{NativeProtocol, NativeRequest};
use codex_history::ResponseItemEnvelope;
use codex_protocol::error::{CodexErr, Result};
use codex_protocol::items::{ContextCompactionItem, TurnItem};
use codex_protocol::models::ResponseItem;

/// Runs inside the existing compaction hook/error/analytics lifecycle.
/// Returning None uses the host summarizer for non-Responses routes or relays
/// which reject the Compact endpoint.
pub(crate) async fn try_compact(
    sess: &Arc<Session>,
    turn_context: &Arc<TurnContext>,
    replacement_step_context: &Arc<StepContext>,
    world_state: &Arc<WorldState>,
) -> Result<Option<String>> {
    let route = axhub_native::compaction::route(
        axhub_native::config::resolve(&sess.thread_id.to_string(), &turn_context.model_info().slug)
            .await
            .map_err(|e| CodexErr::InvalidRequest(e.to_string()))?);
    if route.provider.protocol != NativeProtocol::Responses {
        return Ok(None);
    }
    let history = sess.clone_history().await;
    let input_goal_ids = UserGoalUpdate::message_ids(history.raw_items());
    let input = history
        .for_prompt(
            &turn_context.model_info().input_modalities,
            sess.services.image_store.as_ref(),
        )
        .await
        .iter()
        .map(serde_json::to_value)
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let base = sess.get_prompt_base_instructions().await;
    let instructions = axhub_native::kernels::prompt(
        &route,
        &base.text,
        &axhub_native::config::workspace(&sess.thread_id.to_string()),
    );
    let request = NativeRequest {
        route,
        instructions,
        input,
        tools: Vec::new(),
        service_tier: None,
        output_schema: None,
    };
    let response = match axhub_native::compaction::compact(&request).await {
        Ok(response) => response,
        Err(error) if axhub_native::compaction::should_fallback(&error) => {
            tracing::warn!(%error, "Compact request rejected; falling back to conversation summarization");
            return Ok(None);
        }
        Err(error) => return Err(CodexErr::Stream(error.to_string())),
    };
    let mut compacted = Vec::with_capacity(response.output.len());
    let mut normalized_output = Vec::with_capacity(response.output.len());
    for value in response.output {
        let response_item: ResponseItem = serde_json::from_value(value)
            .map_err(|_| CodexErr::Stream("Invalid compacted output item".to_owned()))?;
        if matches!(
            response_item,
            ResponseItem::Other | ResponseItem::CompactionTrigger { .. }
        ) {
            return Err(CodexErr::Stream(
                "Unsupported compacted output item".to_owned(),
            ));
        }
        normalized_output.push(serde_json::to_value(&response_item)?);
        compacted.push(ResponseItemEnvelope::new(response_item));
    }
    // Write the portable transcript first. A failed write must never replace
    // the active conversation with unrecoverable encrypted-only context.
    axhub_native::portable_history::save(
        &axhub_native::config::home(),
        &request.route,
        &request.input,
        &normalized_output,
    )
    .map_err(|e| CodexErr::Stream(e.to_string()))?;
    let item = TurnItem::ContextCompaction(ContextCompactionItem::new());
    sess.emit_turn_item_started(turn_context, &item).await;
    let (new_history, baseline) = build_compaction_replacement_history(
        sess,
        replacement_step_context,
        world_state,
        compacted,
    )
    .await;
    let (window_number, window_ids) = sess.advance_auto_compact_window().await;
    let installed = sess
        .replace_compacted_history(
            new_history,
            replacement_step_context.to_turn_context_item(),
            baseline,
            Default::default(),
            CompactedHistoryMetadata {
                input_goal_ids,
                message: String::new(),
                window_number,
                window_ids,
                compaction_response_id: Some(response.id),
                compaction_model_hash: turn_context.model_info().comp_hash.clone(),
                reviewer_compaction_hash: None,
            },
        )
        .await;
    if !installed {
        return Err(CodexErr::Stream(
            "Compacted history was not installed".to_owned(),
        ));
    }
    sess.recompute_token_usage(&replacement_step_context.turn)
        .await;
    sess.emit_turn_item_completed(turn_context, item).await;
    Ok(Some(String::new()))
}

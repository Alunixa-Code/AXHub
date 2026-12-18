function replace(source, from, to) {
  if (source.includes(to)) return source;
  if (source.split(from).length !== 2) throw new Error(`Context budget anchor changed: ${from.slice(0, 100)}`);
  return source.replace(from, to);
}

export function patchContextWindowModel(source) {
  source = replace(source, '        let model_info = session_configuration\n', '        let mut model_info = session_configuration\n');
  source = replace(source, '        let multi_agent_version = match build_mode {', `        model_info = crate::axhub::context_model(&self.thread_id.to_string(), model_info);
        if std::env::var_os("AXHUB_MODE").is_some()
            && let Some(limits) = axhub_native::config::configured_context_limits(
                &self.thread_id.to_string(), &model_info.slug, model_info.resolved_context_window(),
            )
        {
            if let Some(percent) = limits.auto_compact_percent {
                per_turn_config.model_post_turn_compact_threshold_percent = percent;
            }
        }
        let multi_agent_version = match build_mode {`);
  source = replace(source, '        let model_info = Arc::new(model_info);',
    '        let model_info = Arc::new(crate::axhub::context_model("", model_info));');
  return replace(source, '        self.model_info().usable_context_window()',
    `        if std::env::var_os("AXHUB_MODE").is_some() {
            return crate::axhub::context_model(
                "", self.capture_current_model_info().as_ref().clone(),
            ).usable_context_window();
        }
        self.model_info().usable_context_window()`);
}

export function patchContextStepCapture(source) {
  return replace(source, '        let dynamic_tools = self.dynamic_tools().await;',
    `        if std::env::var_os("AXHUB_MODE").is_some() {
            let updated = crate::axhub::context_model(
                &self.thread_id.to_string(), settings.model_info.as_ref().clone(),
            );
            Arc::make_mut(&mut settings).model_info = Arc::new(updated);
        }
        let dynamic_tools = self.dynamic_tools().await;`);
}

export function patchCatalogContextLimit(source) {
  return replace(source, `    pub fn auto_compact_token_limit(&self) -> Option<i64> {
        let context_limit = self`,
    `    pub fn auto_compact_token_limit(&self) -> Option<i64> {
        if std::env::var_os("AXHUB_MODE").is_some() && self.auto_compact_token_limit.is_some() {
            return self.auto_compact_token_limit;
        }
        let context_limit = self`);
}

export function patchContextWindowBudget(source) {
  source = replace(source, `    context_window_token_status_with_config(
        sess,
        turn_context.config.as_ref(),
        turn_context.model_info().as_ref(),`,
    `    let model_info = if std::env::var_os("AXHUB_MODE").is_some() {
        turn_context.capture_current_model_info()
    } else {
        std::sync::Arc::clone(turn_context.model_info())
    };
    context_window_token_status_with_config(
        sess,
        turn_context.config.as_ref(),
        model_info.as_ref(),`);
  source = replace(source,
    '    let active_context_tokens = sess.get_total_token_usage().await;',
    `    let active_context_tokens = sess.get_total_token_usage().await;
    let axhub_limits = if std::env::var_os("AXHUB_MODE").is_some() {
        axhub_native::config::configured_context_limits(
            &sess.thread_id.to_string(), &model_info.slug, model_info.resolved_context_window(),
        )
    } else {
        None
    };
    let axhub_disabled = axhub_limits.is_some_and(|limits| limits.auto_compact_disabled());
    let axhub_override = axhub_limits.is_some_and(|limits| limits.auto_compact_percent.is_some());
    let auto_compact_limit = if axhub_override {
        axhub_limits.and_then(|limits| limits.auto_compact_token_limit())
    } else {
        model_info.auto_compact_token_limit()
    };
    let limit_scope = if axhub_override {
        AutoCompactTokenLimitScope::Total
    } else {
        config.model_auto_compact_token_limit_scope
    };`);
  source = replace(source, '        match config.model_auto_compact_token_limit_scope {', '        match limit_scope {');
  source = replace(source, '                model_info.auto_compact_token_limit(),', '                auto_compact_limit,');
  source = replace(source,
    `    let full_context_window_limit = model_info.resolved_context_window().map(|context_window| {
        context_window.saturating_mul(model_info.effective_context_window_percent) / 100
    });`,
    `    let full_context_window_limit = axhub_limits.and_then(|limits| limits.context_window)
        .or_else(|| model_info.resolved_context_window().map(|context_window| {
            context_window.saturating_mul(model_info.effective_context_window_percent) / 100
        }));`);
  source = replace(source,
    '        .map_or(0, crate::config::TokenBudgetConfig::fallback_buffer_tokens);',
    '        .filter(|_| !axhub_override)\n        .map_or(0, crate::config::TokenBudgetConfig::fallback_buffer_tokens);');
  source = replace(source,
    `    let token_limit_reached = buffered_auto_compact_limit
        .is_some_and(|limit| auto_compact_scope_tokens >= limit)
        || full_context_window_limit_reached;`,
    `    let token_limit_reached = if axhub_override {
        axhub_limits.is_some_and(|limits| limits.auto_compact_due(active_context_tokens))
    } else {
        !axhub_disabled && (buffered_auto_compact_limit
            .is_some_and(|limit| auto_compact_scope_tokens >= limit)
            || full_context_window_limit_reached)
    };`);
  source = replace(source,
    '    let post_turn_percent = config.model_post_turn_compact_threshold_percent;',
    `    let post_turn_percent = axhub_limits.and_then(|limits| limits.auto_compact_percent)
        .unwrap_or(config.model_post_turn_compact_threshold_percent);`);
  return replace(source,
    `    let turn_end_compaction_threshold_reached = post_turn_percent > 0
        && (token_limit_reached
            || full_context_window_limit.is_some_and(|limit| {
                i128::from(active_context_tokens) * 100
                    >= i128::from(limit) * i128::from(post_turn_percent)
            }));`,
    `    let turn_end_compaction_threshold_reached = if axhub_override {
        token_limit_reached
    } else {
        post_turn_percent > 0
            && (token_limit_reached
                || full_context_window_limit.is_some_and(|limit| {
                    i128::from(active_context_tokens) * 100
                        >= i128::from(limit) * i128::from(post_turn_percent)
                }))
    };`);
}

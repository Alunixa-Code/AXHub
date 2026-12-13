export function patchSharedHistory({ patch, once, writeChanged, root, base, fs, path }) {
  const dependency = s => once(s, '[dependencies]', '[dependencies]\naxhub-native = { path = "../axhub-native" }');
  patch('rollout/Cargo.toml', s => dependency(s).replace('[dependencies]', '[dependencies]\nsha2 = { workspace = true }\nsqlx = { workspace = true }'));
  patch('state/Cargo.toml', dependency);
  for (const name of ['axhub_shared_history', 'axhub_history_repair']) {
    writeChanged(path.join(base, 'rollout/src', `${name}.rs`), fs.readFileSync(path.join(root, 'backend/overlay', `${name}.rs`)));
  }
  patch('rollout/src/lib.rs', s => once(s, 'pub(crate) mod compression;', 'pub mod axhub_shared_history;\npub mod axhub_history_repair;\npub(crate) mod compression;'));
  patch('rollout/src/recorder.rs', s => {
    s = once(s, 'pub struct RolloutRecorder {\n', `pub struct RolloutRecorder {
    axhub_identity: Option<axhub_native::shared_history::SharedIdentity>,
    axhub_home: PathBuf,
    axhub_thread: String,
`);
    const recorderState = /^        let (?:mut )?state = match params \{$/m.exec(s)?.[0];
    if (!recorderState) throw new Error('Missing rollout recorder state');
    s = once(s, recorderState, `        let (axhub_thread, axhub_path) = match &params {
            RolloutRecorderParams::Create { conversation_id, .. } => (conversation_id.to_string(), None),
            RolloutRecorderParams::Resume { path } => {
                let meta = crate::read_session_meta_line(path).await?;
                (meta.meta.id.to_string(), Some(path.as_path()))
            }
        };
        let axhub_identity = if std::env::var_os("AXHUB_MODE").is_some() {
            Some(crate::axhub_shared_history::identity(config.codex_home(), &axhub_thread, axhub_path)?)
        } else { None };
${recorderState}`);
    s = once(s, 'model_provider: Some(config.model_provider_id().to_string()),', `model_provider: Some(axhub_identity.as_ref().map(|i| i.model_provider.clone())
                        .unwrap_or_else(|| config.model_provider_id().to_string())),`);
    s = once(s, '        Ok(Self {\n            tx,\n            writer_task,\n            rollout_path,\n', `        Ok(Self {
            axhub_identity,
            axhub_home: config.codex_home().to_path_buf(),
            axhub_thread,
            tx,
            writer_task,
            rollout_path,
`);
    return once(s, '    pub async fn record_canonical_items(&self, items: &[RolloutItem]) -> std::io::Result<()> {\n', `    pub async fn record_canonical_items(&self, items: &[RolloutItem]) -> std::io::Result<()> {
        let published;
        let items = if let Some(identity) = &self.axhub_identity {
            published = crate::axhub_shared_history::publish(&self.axhub_home, &self.axhub_thread, items, identity)?;
            published.as_slice()
        } else { items };
`);
  });
  // The state DB is also written from metadata patches, without passing the recorder.
  patch('state/src/runtime/threads.rs', s => {
    const guard = `        let axhub_metadata;
        let metadata = if std::env::var_os("AXHUB_MODE").is_some() {
            let mut shared = metadata.clone();
            let existing = self.get_thread(metadata.id).await?;
            let thread = metadata.id.to_string();
            let home = axhub_native::config::home();
            let saved = axhub_native::shared_history::read_state(&home, &thread)?;
            let history = if saved.get("shared").is_none() {
                axhub_native::shared_history::read_metadata(&metadata.rollout_path).unwrap_or_default()
            } else { Vec::new() };
            let identity = axhub_native::shared_history::identity(&home, &thread, &history)?;
            shared.model_provider = existing.as_ref()
                .map(|m| m.model_provider.clone()).filter(|p| !p.is_empty() && p != "axhub")
                .unwrap_or_else(|| identity.model_provider.clone());
            shared.model = Some(identity.model);
            shared.reasoning_effort = identity.reasoning_effort.as_deref()
                .map(|effort| serde_json::from_value(serde_json::json!(effort))).transpose()?;
            axhub_metadata = shared;
            &axhub_metadata
        } else { metadata };
`;
    s = once(s, '    ) -> anyhow::Result<bool> {\n        let updated_at = self.allocate_thread_updated_at(metadata.updated_at)?;', `    ) -> anyhow::Result<bool> {\n${guard}        let updated_at = self.allocate_thread_updated_at(metadata.updated_at)?;`);
    return once(s, `    ) -> anyhow::Result<()> {
        let recency_at = recency_at
            .map(|at| self.allocate_thread_recency_at(at))`, `    ) -> anyhow::Result<()> {
${guard}        let recency_at = recency_at
            .map(|at| self.allocate_thread_recency_at(at))`);
  });
  // Restore AXHub settings only for its own runtime, leaving the shared reader untouched.
  patch('thread-store/src/local/live_writer.rs', s => once(s,
    '    Ok(history)\n}', `    let history = if std::env::var_os("AXHUB_MODE").is_some() {
        Arc::new(codex_rollout::axhub_shared_history::restore(
            &store.config.codex_home, &params.thread_id.to_string(), &history,
        ).map_err(thread_store_io_error)?)
    } else { history };
    Ok(history)
}`));
  patch('thread-store/src/local/model_context.rs', s => once(s,
    '    let after = super::history_revision::read(path).await;', `    let items = if std::env::var_os("AXHUB_MODE").is_some() {
        codex_rollout::axhub_shared_history::restore(&store.config.codex_home, &thread_id.to_string(), &items)
            .map_err(|error| ThreadStoreError::Internal { message: error.to_string() })?
    } else { items };
    let after = super::history_revision::read(path).await;`));
}

export function patchSharedResume(source, once) {
  source = once(source, `    typesafe_overrides.model.is_some()
        || typesafe_overrides.model_provider.is_some()
        || request_overrides.is_some_and(|overrides| {
            overrides.contains_key("model") || overrides.contains_key("model_provider")
        })`, `    typesafe_overrides.model.is_some()
        || (std::env::var_os("AXHUB_MODE").is_none() && typesafe_overrides.model_provider.is_some())
        || request_overrides.is_some_and(|overrides| {
            overrides.contains_key("model") || (std::env::var_os("AXHUB_MODE").is_none()
                && overrides.contains_key("model_provider"))
        })`);
  source = once(source, 'fn merge_persisted_resume_metadata(\n', `fn axhub_private_resume_model(thread: &str) -> Option<String> {
    let config_path = axhub_native::config::config_path();
    let mut config: axhub_native::config::ConfigFile =
        toml::from_str(&std::fs::read_to_string(&config_path).ok()?).ok()?;
    if let Ok(bytes) = std::fs::read(config_path.with_file_name("axhub.threads.json"))
        && let Ok(value) = serde_json::from_slice::<serde_json::Value>(&bytes)
        && value["version"] == 1
        && let Ok(routes) = serde_json::from_value::<std::collections::BTreeMap<
            String, axhub_native::config::Selection,
        >>(value["threads"].clone())
    {
        config.axhub.sessions.extend(routes);
    }
    let saved = axhub_native::shared_history::read_state(&axhub_native::config::home(), thread).ok();
    let hint = if config.axhub.sessions.contains_key(thread) { "" } else {
        saved.as_ref().and_then(|state| state["runtime"]["model"].as_str()).unwrap_or("")
    };
    axhub_native::config::select(&config.axhub, thread, hint).ok().map(|route| route.model.id)
}

fn merge_persisted_resume_metadata(
`);
  source = once(source, `    let has_model_override =
        has_model_resume_override(request_overrides.as_ref(), typesafe_overrides);`, `    let has_model_override = if std::env::var_os("AXHUB_MODE").is_some() {
        typesafe_overrides.model.is_some() || request_overrides.as_ref()
            .is_some_and(|overrides| overrides.contains_key("model"))
    } else {
        has_model_resume_override(request_overrides.as_ref(), typesafe_overrides)
    };`);
  source = once(source, `    if let Some(reasoning_effort) = persisted_metadata.reasoning_effort.as_ref() {
        request_overrides.get_or_insert_with(HashMap::new).insert(`, `    if !request_overrides.as_ref().is_some_and(|overrides| overrides.contains_key("model_reasoning_effort"))
        && let Some(reasoning_effort) = persisted_metadata.reasoning_effort.as_ref()
    {
        request_overrides.get_or_insert_with(HashMap::new).insert(`);
  source = once(source, `        if typesafe_overrides.approval_policy.is_none()
            && let Some(value) = request_overrides
                .as_mut()
                .and_then(|overrides| overrides.remove("approval_policy"))
        {`, `        let axhub_explicit_service_tier = if std::env::var_os("AXHUB_MODE").is_some() {
            typesafe_overrides.service_tier.clone()
        } else {
            None
        };
        if typesafe_overrides.approval_policy.is_none()
            && let Some(value) = request_overrides
                .as_mut()
                .and_then(|overrides| overrides.remove("approval_policy"))
        {`);
  source = once(source, `        let persisted_metadata = state_db_ctx
            .get_thread(resumed_history.conversation_id)
            .await
            .ok()
            .flatten()?;
        merge_persisted_resume_metadata`, `        let mut persisted_metadata = state_db_ctx
            .get_thread(resumed_history.conversation_id)
            .await
            .ok()
            .flatten()?;
        if std::env::var_os("AXHUB_MODE").is_some() {
            if let Some(model) = axhub_private_resume_model(&resumed_history.conversation_id.to_string()) {
                persisted_metadata.model = Some(model);
            }
            if let Some(effort) = resumed_history.history.iter().rev().find_map(|item| match item {
                RolloutItem::TurnContext(context) => Some(context.effort.clone()),
                RolloutItem::EventMsg { event: EventMsg::ThreadSettingsApplied(event), .. }
                    if event.thread_id == Some(resumed_history.conversation_id) =>
                        Some(event.thread_settings.reasoning_effort.clone()),
                _ => None,
            }) {
                persisted_metadata.reasoning_effort = effort;
            }
        }
        merge_persisted_resume_metadata`);
  const resumeAnchor = `        let response_history = thread_history.clone();

        match self
            .thread_manager`;
  return once(source, resumeAnchor, `        if std::env::var_os("AXHUB_MODE").is_some()
            && let InitialHistory::Resumed(history) = &thread_history
            && let Ok(private) = axhub_native::shared_history::read_state(
                &axhub_native::config::home(), &history.conversation_id.to_string(),
            )
        {
            // Paginated resume snapshots come from the shared projection, whose settings
            // intentionally describe the official client. Restore only AXHub's routing choices.
            let runtime = &private["runtime"];
            if !has_explicit_model_resume_override
                && let Some(effort) = runtime.get("reasoning_effort").or_else(|| runtime.get("effort"))
                && let Ok(effort) = serde_json::from_value(effort.clone())
            {
                config.model_reasoning_effort = effort;
            }
            if restore_service_tier
                && let Some(tier) = runtime.get("service_tier")
                && let Ok(tier) = serde_json::from_value(tier.clone())
            {
                config.service_tier = tier;
            }
        }
        if let Some(service_tier) = axhub_explicit_service_tier {
            config.service_tier = service_tier;
        }
${resumeAnchor}`);
}

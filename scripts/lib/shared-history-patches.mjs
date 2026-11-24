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
    s = once(s, '        let state = match params {', `        let (axhub_thread, axhub_path) = match &params {
            RolloutRecorderParams::Create { conversation_id, .. } => (conversation_id.to_string(), None),
            RolloutRecorderParams::Resume { path } => {
                let meta = crate::read_session_meta_line(path).await?;
                (meta.meta.id.to_string(), Some(path.as_path()))
            }
        };
        let axhub_identity = if std::env::var_os("AXHUB_MODE").is_some() {
            Some(crate::axhub_shared_history::identity(config.codex_home(), &axhub_thread, axhub_path)?)
        } else { None };
        let state = match params {`);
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

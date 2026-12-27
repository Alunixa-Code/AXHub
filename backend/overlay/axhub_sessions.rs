//! Desktop root-to-root messaging uses the shared local store, never agent-tree adoption.
use super::*;
use crate::config::{ConfigBuilder, ConfigOverrides};
use crate::session::session::Session;
use codex_history::RolloutItem;
use codex_protocol::protocol::ThreadSettingsSnapshot;

impl LocalAgentControl {
    pub(crate) async fn axhub_desktop_thread(
        &self,
        caller: &Session,
        target: ThreadId,
    ) -> CodexResult<Option<Arc<CodexThread>>> {
        if std::env::var_os("AXHUB_MODE").is_none()
            || caller.thread_id.to_string() != self.session_id().to_string()
        {
            return Ok(None);
        }
        let state = self.runtime.upgrade()?;
        let Ok(caller_thread) = state.get_thread(caller.thread_id).await else {
            return Ok(None);
        };
        if caller_thread.session_source.is_non_root_agent() {
            return Ok(None);
        }
        if let Ok(thread) = state.get_thread(target).await {
            if !axhub_native::session_resume::independent_roots(
                &caller.thread_id.to_string(), &self.session_id().to_string(),
                &target.to_string(), &thread.session.session_id().to_string(),
            ) || thread.session_source.is_non_root_agent() || thread.session_source.is_internal() {
                return Ok(None);
            }
            let caller_config = caller.get_config().await;
            if thread.session.get_config().await.codex_home != caller_config.codex_home {
                return Err(CodexErr::ThreadNotFound(target));
            }
            return Ok(Some(thread));
        }
        let stored = state.read_stored_thread(ReadThreadParams {
            thread_id: target, include_archived: true, include_history: false,
        }).await?;
        if stored.parent_thread_id.is_some() || stored.attached_to_thread_id.is_some()
            || stored.source.is_non_root_agent() || stored.source.is_internal()
        {
            return Ok(None);
        }
        let owner = self.resolve_agent_session_id(target, None).await?;
        if !owner.is_some_and(|owner| axhub_native::session_resume::independent_roots(
            &caller.thread_id.to_string(), &self.session_id().to_string(),
            &target.to_string(), &owner.to_string(),
        )) {
            return Ok(None);
        }
        let history = crate::agent::history::load_agent_model_context(
            &state, target, stored.history_mode,
        ).await?;
        let json = history.items.iter().filter(|item| matches!(item,
            RolloutItem::EventMsg { event: EventMsg::ThreadSettingsApplied(_), .. }
        )).map(serde_json::to_value)
            .collect::<Result<Vec<_>, _>>().map_err(|err| CodexErr::Fatal(err.to_string()))?;
        let settings = axhub_native::session_resume::owned_settings(&target.to_string(), &json)
            .map(|value| serde_json::from_value::<ThreadSettingsSnapshot>(value.clone()))
            .transpose().map_err(|err| CodexErr::Fatal(format!("invalid saved thread settings: {err}")))?;
        let caller_config = caller.get_config().await;
        // Paginated history exposes the portable shared projection. The private
        // routing snapshot is authoritative, as it is for desktop thread/resume.
        let private = axhub_native::shared_history::read_state(
            caller_config.codex_home.as_path(), &target.to_string(),
        ).map_err(|err| CodexErr::Fatal(format!("invalid saved AXHub routing: {err}")))?;
        let runtime = &private["runtime"];
        let model_hint = runtime["model"].as_str()
            .or_else(|| settings.as_ref().map(|saved| saved.model.as_str()))
            .or(stored.model.as_deref()).unwrap_or("");
        let route = axhub_native::config::resolve(&target.to_string(), model_hint).await
            .map_err(|err| CodexErr::InvalidRequest(err.to_string()))?;
        let mut overrides = ConfigOverrides {
            model: Some(route.model.id),
            model_provider: Some("axhub".to_owned()),
            cwd: Some(stored.cwd.clone()),
            approval_policy: Some(stored.approval_mode),
            persisted_permission_profile: Some(stored.permission_profile.clone()),
            ..Default::default()
        };
        if let Some(saved) = &settings {
            overrides.cwd = Some(saved.cwd.to_path_buf());
            overrides.workspace_roots = saved.runtime_workspace_roots.clone();
            overrides.service_tier = Some(saved.service_tier.clone());
            overrides.approval_policy = Some(saved.approval_policy);
            overrides.approvals_reviewer = Some(saved.requested_approvals_reviewer.unwrap_or(saved.approvals_reviewer));
            overrides.persisted_permission_profile_id = saved.active_permission_profile.as_ref().map(|p| p.id.clone());
            // This is the addressed root's own snapshot, not the sender's grants.
            // Resolve it through ConfigBuilder so current managed constraints still apply.
            // The generic persisted-profile fallback discards concrete protected reads
            // such as .git and otherwise silently turns workspace-write into read-only.
            overrides.permission_profile = overrides.persisted_permission_profile_id.is_none()
                .then(|| saved.permission_profile.clone());
            overrides.persisted_permission_profile = None;
        }
        if let Some(tier) = runtime.get("service_tier") {
            overrides.service_tier = Some(serde_json::from_value(tier.clone())
                .map_err(|err| CodexErr::Fatal(format!("invalid saved service tier: {err}")))?);
        }
        let mut config = ConfigBuilder::default().codex_home(caller_config.codex_home.to_path_buf())
            .harness_overrides(overrides).build().await?;
        config.model_reasoning_effort = match runtime.get("reasoning_effort").or_else(|| runtime.get("effort")) {
            Some(effort) => serde_json::from_value(effort.clone())
                .map_err(|err| CodexErr::Fatal(format!("invalid saved reasoning effort: {err}")))?,
            None => settings.and_then(|s| s.reasoning_effort).or(stored.reasoning_effort),
        };
        // A new root keeps its own registry, policies, model and lifecycle. Never adopt it into A.
        let control = LocalAgentControl::new(
            Arc::downgrade(&state), crate::thread_manager::default_thread_id_generator(),
            config.rollout_budget.clone(),
        ).with_session_id(target.into(),
            config.effective_agent_max_threads(MultiAgentVersion::V2).unwrap_or(usize::MAX));
        let (agent, _) = Box::pin(control.resume_agent(config, target, stored.source)).await?;
        let thread = state.get_thread(agent.thread_id).await?;
        // resume_agent already notifies the desktop to attach its normal event listener.
        Ok(Some(thread))
    }
}

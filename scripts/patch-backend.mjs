import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { patchContextWindowBudget, patchContextWindowModel, patchContextStepCapture, patchCatalogContextLimit } from './lib/context-budget-patches.mjs';
import { patchSharedHistory, patchSharedResume } from './lib/shared-history-patches.mjs';
import { patchWindowsSandbox } from './lib/windows-sandbox-patches.mjs';

const root = path.resolve(import.meta.dirname, '..');
const upstream = path.join(root,'.references/codex');
const base = path.join(upstream,'codex-rs');
const lock = JSON.parse(fs.readFileSync(path.join(root,'upstream.lock.json'),'utf8'));
const actual = execFileSync('git',['-C',upstream,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
if(actual!==lock.codex.commit) throw new Error('Codex source revision does not match upstream.lock.json');
const changes=[];
const patchedSources=new Map();
function writeChanged(file, content) {
  const data=Buffer.isBuffer(content)?content:Buffer.from(content);
  if(!fs.existsSync(file)||!fs.readFileSync(file).equals(data)) {
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,data);
  }
}
function patch(file,transform) {
  const relative=`codex-rs/${file}`;
  const original=execFileSync('git',['-C',upstream,'show',`HEAD:${relative}`],{encoding:'utf8',maxBuffer:16*1024*1024});
  const updated=transform(patchedSources.get(file)??original);
  if(updated===original) throw new Error(`Patch produced no change: ${file}`);
  writeChanged(path.join(base,file),updated);
  patchedSources.set(file,updated);
  changes.push({file,sourceSha256:createHash('sha256').update(original).digest('hex'),patchedSha256:createHash('sha256').update(updated).digest('hex')});
}
function once(s,from,to) {
  if(s.split(from).length!==2) throw new Error(`Expected a unique source anchor: ${from.slice(0,100)}`);
  return s.replace(from,to);
}
function copyChanged(source, destination) {
  for(const entry of fs.readdirSync(source,{withFileTypes:true})) {
    if(entry.name==='target')continue;
    const from=path.join(source,entry.name),to=path.join(destination,entry.name);
    if(entry.isDirectory())copyChanged(from,to);
    else if(entry.isFile())writeChanged(to,fs.readFileSync(from));
  }
}
copyChanged(path.join(root,'backend/native'),path.join(base,'axhub-native'));
patchWindowsSandbox({patch, files: [
  'setup.rs', 'winutil.rs', 'installation_record.rs', 'runtime_ownership.rs',
  'setup_mutex.rs', 'provisioning_protocol.rs', 'service_identity.rs', 'service_diagnostics.rs',
  'setup_provisioning.rs', 'setup_provisioning/read_acl_mutex.rs',
  'setup_provisioning/firewall.rs', 'setup_provisioning/setup_runtime_bin.rs',
  'uninstall_windows.rs', 'uninstall_windows/principals.rs', 'uninstall_windows/firewall.rs',
  'cap.rs', 'desktop.rs', 'desktop_tests.rs', 'bin/command_runner/win.rs', 'bin/command_runner/win/cwd_junction.rs',
  'elevated_impl.rs', 'elevated/ipc_framed.rs', 'setup_error.rs', 'spawn_prep.rs', 'logging.rs',
  'no_reparse_dir_tests.rs', 'setup_provisioning/acl_tests.rs', 'unified_exec/tests.rs', 'helper_materialization.rs',
  'wfp.rs', 'wfp/filter_specs.rs',
]});
writeChanged(path.join(base,'core/src/agent/control/axhub_sessions.rs'),
  fs.readFileSync(path.join(root,'backend/overlay/axhub_sessions.rs')));
patch('core/src/agent/control.rs',s=>once(s,'mod api;','mod api;\nmod axhub_sessions;'));
patch('core/src/tools/handlers/multi_agents/send_input.rs',s=>{
  s=once(s,'        let receiver_agent = local_agent_control.get_agent_metadata(receiver_thread_id);',
    `        let desktop_thread = local_agent_control.axhub_desktop_thread(&session, receiver_thread_id)
            .await.map_err(|err| collab_agent_error(receiver_thread_id, err))?;
        let receiver_agent = local_agent_control.get_agent_metadata(receiver_thread_id);`);
  s=once(s,'        let residency_pin = if receiver_agent.is_some() {',
    '        let residency_pin = if desktop_thread.is_none() && receiver_agent.is_some() {');
  return once(s,`        let thread = local_agent_control
            .owned_live_thread(receiver_thread_id)
            .await
            .map_err(|err| collab_agent_error(receiver_thread_id, err))?;`,
    `        let thread = match desktop_thread {
            Some(thread) => thread,
            None => local_agent_control.owned_live_thread(receiver_thread_id).await
                .map_err(|err| collab_agent_error(receiver_thread_id, err))?,
        };`);
});
patch('core/src/tools/handlers/multi_agents/wait.rs',s=>once(s,
  `            let thread = local_agent_control
                .owned_live_thread(*receiver_thread_id)
                .await;`,
  `            let thread = match local_agent_control.axhub_desktop_thread(&session, *receiver_thread_id).await {
                Ok(Some(thread)) => Ok(thread),
                Ok(None) => local_agent_control.owned_live_thread(*receiver_thread_id).await,
                Err(err) => Err(err),
            };`));
// Third-party mode has no ChatGPT account. Preserve explicitly managed config servers.
patch('cloud-config/src/bundle_loader.rs',s=>{
  for(const name of ['managed_config_bundle_loader_for_storage','managed_config_bundle_loader_for_auth',
    'chatgpt_config_bundle_loader_for_storage','chatgpt_config_bundle_loader_for_storage_without_cache','chatgpt_config_bundle_loader']){
    const start=s.indexOf(`fn ${name}(`);
    if(start<0) throw Error(`Missing cloud loader ${name}`);
    const body=s.indexOf(' {',s.indexOf(') ->',start))+2;
    if(body<start) throw Error('Missing cloud loader body');
    const value=name==='chatgpt_config_bundle_loader'?'CloudConfigBundleLoader::default()':'Ok(CloudConfigBundleLoader::default())';
    const condition=name.startsWith('managed_')?' && requirements.config_server.is_none()':'';
    s=s.slice(0,body)+`\n    if std::env::var_os("AXHUB_MODE").is_some()${condition} { return ${value}; }\n`+s.slice(body);
  }
  return s;
});
patch('login/src/auth/storage.rs',s=>once(s,'    let commit_home = codex_home.clone();',
  '    let mode = if std::env::var_os("AXHUB_MODE").is_some() { AuthCredentialsStoreMode::Ephemeral } else { mode };\n    let commit_home = codex_home.clone();'));
patch('core/src/guardian/reviewer_config.rs', s => once(s,
  '    let turn = context.turn();\n    let (review_model, model_info) = resolve_catalog_review_model(',
  `    let turn = context.turn();
    if std::env::var_os("AXHUB_MODE").is_some() {
        return (codex_guardian_reviewer::ReviewModel {
            model: context.model_info.slug.clone(), reasoning_effort: context.reasoning_effort.clone(),
            default_review_model_id: context.model_info.slug.clone(), catalog_contains_auto_review: true,
            model_overridden: false, model_override: None,
        }, Arc::clone(&context.model_info));
    }
    let (review_model, model_info) = resolve_catalog_review_model(`));
patch('core/src/guardian/review_session_setup.rs', s => once(s,
  '        let session = Arc::clone(&thread.session);',
  `        let session = Arc::clone(&thread.session);
        if std::env::var_os("AXHUB_MODE").is_some() {
            axhub_native::config::inherit_runtime_route(
                &self.parent.thread_id().to_string(), &session.thread_id.to_string(),
            );
        }`));
patch('core/src/guardian/review_session.rs', s => once(s,
  'fn had_prior_review_context(prompt_mode: &GuardianPromptMode) -> bool {',
  `impl Drop for GuardianReviewSession {
    fn drop(&mut self) {
        if std::env::var_os("AXHUB_MODE").is_some() {
            axhub_native::config::forget_runtime_route(&self.session.thread_id.to_string());
        }
    }
}

fn had_prior_review_context(prompt_mode: &GuardianPromptMode) -> bool {`));
patchSharedHistory({patch,once,writeChanged,root,base,fs,path});
patch('Cargo.toml',s=>{
  s=once(s,'[workspace]','[workspace]\nexclude = ["axhub-native"]');
  return once(s,'v8 = { git = "https://github.com/openai-oss-forks/rusty_v8.git", rev = "90a65f887a0c0f048f3784afbcb320b373c8a2e0" }','v8 = { path = "../axhub-v8" }');
});
for(const [source,dest] of [['axhub.rs','core/src/axhub.rs'],['axhub_compact.rs','core/src/axhub_compact.rs'],['axhub_tools.rs','core/src/tools/handlers/axhub_tools.rs']]) {
  writeChanged(path.join(base,dest),fs.readFileSync(path.join(root,'backend/overlay',source)));
}
patch('core/Cargo.toml',s=>once(s,'[dependencies]','[dependencies]\naxhub-native = { path = "../axhub-native" }'));
patch('core/src/lib.rs',s=>once(s,'mod client;','mod client;\nmod axhub;\nmod axhub_compact;\npub use axhub::{stream_auxiliary,inherit_auxiliary_route};'));
patch('core/src/client.rs',s=>{
  s=once(s,'        if raw_memories.is_empty() {',`        if std::env::var_os("AXHUB_MODE").is_some() {
            return crate::axhub::summarize_memories(&self.state.thread_id.to_string(), &model_info.slug, raw_memories).await;
        }
        if raw_memories.is_empty() {`);
  return once(s,'        let wire_api = self.client.state.provider.info().wire_api;',`        if std::env::var_os("AXHUB_MODE").is_some() {
            let thread_id = self.client.state.thread_id.to_string();
            let stream = crate::axhub::stream(
                &thread_id, &model_info.slug, prompt,
                sampling.reasoning_effort, sampling.service_tier,
            );
            let task = crate::axhub::request_task(&self.client.state.session_source, responses_metadata);
            let stream = if axhub_native::auxiliary::current().is_empty() {
                axhub_native::auxiliary::scope(task, stream).await?
            } else { stream.await? };
            return Ok(OpenedModelResponse {
                stream,
                wait_for_output: false,
                telemetry: session_telemetry.clone(),
                trace: inference_trace.start_attempt(),
                client: Arc::clone(&self.client.state),
                interceptors: Vec::new(),
                continuation: None,
            });
        }
        let wire_api = self.client.state.provider.info().wire_api;`);
});
patch('core/src/session/session.rs',s=>once(s,'        if let Some(prediction) =',`        if std::env::var_os("AXHUB_MODE").is_some()
            && let Some(parent) = session_configuration.parent_thread_id
                .or(session_configuration.forked_from_thread_id)
                .or_else(|| session_configuration.session_source.parent_thread_id())
        {
            axhub_native::config::inherit_runtime_route(&parent.to_string(), &thread_id.to_string());
        }
        if let Some(prediction) =`));
patch('memories/write/src/runtime.rs',s=>once(s,
  '        let agent = SpawnedConsolidationAgent { thread_id, thread };',
  `        if std::env::var_os("AXHUB_MODE").is_some() {
            codex_core::inherit_auxiliary_route(&self.thread_id.to_string(), &thread_id.to_string());
        }
        let agent = SpawnedConsolidationAgent { thread_id, thread };`));
patch('ext/guardian-v3/src/housekeeper_transport.rs',s=>once(s,
  '        let mut setup = resolve_request(',
  `        if std::env::var_os("AXHUB_MODE").is_some() {
            return Ok(PendingResponse {
                stream: codex_core::stream_auxiliary(&parent.startup_metadata().thread_id.to_string(), "guardian", request).await?,
            });
        }
        let mut setup = resolve_request(`));
patch('ext/guardian-v2/src/async_scorer/sampler/connection_pool.rs',s=>{
  s=once(s,'enum Connection {','enum Connection {\n    Axhub,');
  s=once(s,'    pub(super) fn replenish(self: &Arc<Self>) -> Option<JoinHandle<()>> {',
    '    pub(super) fn replenish(self: &Arc<Self>) -> Option<JoinHandle<()>> {\n        if std::env::var_os("AXHUB_MODE").is_some() { return None; }');
  s=once(s,'        let admitted = Instant::now();',`        if std::env::var_os("AXHUB_MODE").is_some() {
            return Ok(ConnectionLease {
                thread_id: self.config.thread_id.clone(), request_kind: RequestMode::GuardianClassifier,
                auth_owner: None, connection: Connection::Axhub, pool: Arc::clone(self), _permit: permit,
            });
        }
        let admitted = Instant::now();`);
  s=once(s,'                Connection::Http(_) => "http",','                Connection::Http(_) => "http",\n                Connection::Axhub => "axhub",');
  return once(s,'        match &self.connection {',`        if std::env::var_os("AXHUB_MODE").is_some() {
            return codex_core::stream_auxiliary(&self.pool.config.thread_id, "guardian", request.clone()).await;
        }
        match &self.connection {
            Connection::Axhub => Err(ApiError::InvalidRequest { message: "AXHub routing is no longer active".into() }),`);
});
patch('core/src/context/audio_transcript_provider.rs',s=>once(s,
  "pub struct AudioTranscriptContext<'a> {",
  "pub struct AudioTranscriptContext<'a> {\n    pub thread_id: String,"));
patch('core/src/session/audio_transcript_capture.rs',s=>{
  s=once(s,'    provider: &AudioTranscriptProvider,\n    turn: &TurnContext,',
    '    provider: &AudioTranscriptProvider,\n    thread_id: &str,\n    turn: &TurnContext,');
  s=once(s,'            config: &turn.config,','            thread_id: thread_id.to_owned(),\n            config: &turn.config,');
  s=once(s,'prepare(&provider, turn, &envelope.item, &cancellation)',
    'prepare(&provider, &self.thread_id.to_string(), turn, &envelope.item, &cancellation)');
  return once(s,'prepare(provider, turn, &envelope.item, cancellation)',
    'prepare(provider, &self.thread_id.to_string(), turn, &envelope.item, cancellation)');
});
patch('app-server/src/extensions/audio_transcripts.rs',s=>once(s,
  "async fn prepare(context: AudioTranscriptContext<'_>) -> Option<AudioTranscriber> {",
  `async fn prepare(context: AudioTranscriptContext<'_>) -> Option<AudioTranscriber> {
    if std::env::var_os("AXHUB_MODE").is_some() {
        let thread = context.thread_id;
        let model = context.config.model.clone().unwrap_or_default();
        return Some(Box::new(move |recordings, transcripts| Box::pin(async move {
            for (PreparedAudio { mime, bytes }, slot) in recordings.into_iter().zip(transcripts) {
                *slot = axhub_native::transcription::transcribe(&thread, &model, mime, &bytes).await.ok().map(Arc::from);
            }
        })));
    }`));
patch('core/src/session/mod.rs',s=>patchContextStepCapture(once(s,'    let service_tier = configured_service_tier?;',
  '    let service_tier = configured_service_tier?;\n    if std::env::var_os("AXHUB_MODE").is_some() && matches!(service_tier.as_str(), "priority" | "ultrafast" | "default") {\n        return Some(service_tier);\n    }')));
patch('protocol/src/openai_models.rs', patchCatalogContextLimit);
// The isolated host provider is a placeholder. Dispatch compaction from the
// real per-conversation AXHub route, not the placeholder's capabilities.
patch('core/src/tasks/compact.rs',s=>{
  s=once(s,'if ctx.config.features.enabled(Feature::TokenBudget) {','if std::env::var_os("AXHUB_MODE").is_none() && ctx.config.features.enabled(Feature::TokenBudget) {');
  return once(s,'let result = match ctx.provider.capabilities().remote_compaction {',`let capability = if std::env::var_os("AXHUB_MODE").is_some() {
            RemoteCompactionSupport::Unsupported
        } else {
            ctx.provider.capabilities().remote_compaction
        };
        let result = match capability {`);
});
patch('core/src/session/turn.rs',s=>{
  s=once(s,
    `    let Some(previous_turn_settings) = sess.previous_turn_settings().await else {`,
    `    if std::env::var_os("AXHUB_MODE").is_some()
        && axhub_native::config::configured_context_limits(
            &sess.thread_id.to_string(), &turn_context.model_info().slug,
            turn_context.model_info().resolved_context_window(),
        ).is_some_and(|limits| limits.auto_compact_percent.is_some())
        && !super::context_window::context_window_token_status(sess, turn_context).await.token_limit_reached
    {
        return Ok(());
    }
    let Some(previous_turn_settings) = sess.previous_turn_settings().await else {`);
  s=once(s,
    `        let previous_model_limit_reached =
            match turn_context.config.model_auto_compact_token_limit_scope {`,
    `        let previous_model_limit_reached = if std::env::var_os("AXHUB_MODE").is_some() {
            super::context_window::context_window_token_status(sess, turn_context).await.token_limit_reached
        } else {
            match turn_context.config.model_auto_compact_token_limit_scope {`);
  s=once(s,
    `            };
        if !previous_model_limit_reached`,
    `            }
        };
        if !previous_model_limit_reached`);
  s=once(s,'auto_compaction_enabled && !turn_context.config.features.enabled(Feature::TokenBudget);',`auto_compaction_enabled && (std::env::var_os("AXHUB_MODE").is_some()
            || !turn_context.config.features.enabled(Feature::TokenBudget));`);
  s=once(s,'if turn_context.config.features.enabled(Feature::TokenBudget) {','if std::env::var_os("AXHUB_MODE").is_none() && turn_context.config.features.enabled(Feature::TokenBudget) {');
  s=once(s,'                        && config.model_post_turn_compact_threshold_percent > 0',
    '                        && (std::env::var_os("AXHUB_MODE").is_some() || config.model_post_turn_compact_threshold_percent > 0)');
  return once(s,'    match turn_context.provider.capabilities().remote_compaction {',`    let capability = if std::env::var_os("AXHUB_MODE").is_some() {
        RemoteCompactionSupport::Unsupported
    } else {
        turn_context.provider.capabilities().remote_compaction
    };
    match capability {`);
});
patch('core/src/session/context_window.rs', patchContextWindowBudget);
patch('core/src/session/turn_context.rs', patchContextWindowModel);
patch('core/src/session/async_compaction.rs',s=>once(s,
  '    features.enabled(Feature::AsyncCompaction)',
  '    std::env::var_os("AXHUB_MODE").is_none() && features.enabled(Feature::AsyncCompaction)',
));
patch('core/src/compact.rs',s=>{
  s=once(s,'    let result = run_compact_task_inner_impl(',
    '    let result = axhub_native::compaction::scope(run_compact_task_inner_impl(');
  s=once(s,'        compaction_metadata,\n    )\n    .await;',
    '        compaction_metadata,\n    ))\n    .await;');
  return once(s,
  '    let compaction_item = TurnItem::ContextCompaction(ContextCompactionItem::new());',
  `    if std::env::var_os("AXHUB_MODE").is_some()
        && let Some(summary) = crate::axhub_compact::try_compact(
            &sess, &turn_context, &replacement_step_context, &world_state,
        ).await?
    {
        return Ok(summary);
    }
    let compaction_item = TurnItem::ContextCompaction(ContextCompactionItem::new());`,
);
});
patch('core/src/tools/handlers/mod.rs',s=>'pub(crate) mod axhub_tools;\n'+s);
patch('core/src/tools/spec_plan.rs',s=>once(s,'    add_core_tool_sources(&context, &mut registry);\n\n    let registered_mcp_tools',`    add_core_tool_sources(&context, &mut registry);
    if std::env::var_os("AXHUB_MODE").is_some() {
        let thread_id = session.thread_id.to_string();
        #[allow(deprecated)]
        axhub_native::config::remember_workspace(&thread_id, turn_context.cwd.to_path_buf());
        let kernel = axhub_native::config::configured_kernel(&thread_id, &model_info.slug);
        let visible = axhub_native::kernels::schemas(kernel);
        for schema in axhub_native::kernels::all_schemas() {
            let exposed = visible.iter().any(|v| v["name"] == schema["name"]);
            registry.add(crate::tools::handlers::axhub_tools::AxhubTool::new(schema, exposed));
        }
    }

    let registered_mcp_tools`));
// Independent filenames throughout both the public config layer and core edits.
for(const file of ['config/src/lib.rs','core/src/config/mod.rs']) {
  patch(file,s=>{
    s=once(s,'pub const CONFIG_TOML_FILE: &str = "config.toml";','pub const CONFIG_TOML_FILE: &str = "axhub.config.toml";');
    if(file==='core/src/config/mod.rs')s=once(s,
      '        let service_tier = service_tier.and_then(|service_tier| {',
      '        let service_tier = service_tier.and_then(|service_tier| {\n            if std::env::var_os("AXHUB_MODE").is_some() && matches!(service_tier.as_str(), "fast" | "priority" | "ultrafast" | "default") {\n                return Some(if service_tier == "fast" { "priority".to_string() } else { service_tier });\n            }');
    return s;
  });
}
// Keep project AGENTS.md support, but isolate both per-user instruction variants.
patch('codex-home/src/instructions/mod.rs',s=>{
  s=once(s,'"AGENTS.md"','"axhub.instructions.md"');
  return once(s,'"AGENTS.override.md"','"axhub.instructions.override.md"');
});
patch('config/src/config_toml.rs',s=>once(s,'pub struct ConfigToml {','pub struct ConfigToml {\n    /// AXHub model/provider/session bindings; provider secrets live in the desktop vault.\n    #[serde(default, skip_serializing_if = "Option::is_none")]\n    pub axhub: Option<JsonValue>,'));
// Resume and edit/fork share this config manager. Historical provider names
// belong to the original client; AXHub always resolves the actual route per turn.
patch('app-server/src/config_manager.rs',s=>{
  const anchor=`        let requested_provider = typesafe_overrides.model_provider.clone().or_else(|| {`;
  s=once(s,anchor,`        if std::env::var_os("AXHUB_MODE").is_some() {
            let mut request_overrides = request_overrides.unwrap_or_default();
            request_overrides.remove("model_provider");
            typesafe_overrides.model_provider = Some("axhub".to_string());
            return self.load_for_cwd(Some(request_overrides), typesafe_overrides, cwd).await;
        }
${anchor}`);
  const forCwd=`    ) -> std::io::Result<Config> {
        self.load_with_cli_overrides(
            &self.current_cli_overrides(),
            request_overrides,
            typesafe_overrides,
            cwd,
        )`;
  return once(s,forCwd,`    ) -> std::io::Result<Config> {
        let (request_overrides, typesafe_overrides) = if std::env::var_os("AXHUB_MODE").is_some() {
            let mut request = request_overrides.unwrap_or_default();
            request.remove("model_provider");
            let mut typed = typesafe_overrides;
            typed.model_provider = Some("axhub".to_string());
            (Some(request), typed)
        } else {
            (request_overrides, typesafe_overrides)
        };
        self.load_with_cli_overrides(
            &self.current_cli_overrides(),
            request_overrides,
            typesafe_overrides,
            cwd,
        )`);
});
patch('app-server/src/model_catalog.rs',s=>once(s,
  '        if state.needs_reload {',
  `        if state.needs_reload || std::env::var_os("AXHUB_MODE").is_some() {`,
));
patch('app-server/src/request_processors/catalog_processor.rs',s=>once(s,
  `        let (config, models_manager) = match params.model_provider.as_deref() {`,
  `        let requested_provider = if std::env::var_os("AXHUB_MODE").is_some() {
            None
        } else {
            params.model_provider.as_deref()
        };
        let (config, models_manager) = match requested_provider {`,
));
patch('app-server/src/request_processors/thread_processor.rs',s=>{
  s=patchSharedResume(s,once);
  s=once(s,
    '        let model_provider_filter = match model_providers {\n',
    '        let model_provider_filter = match model_providers {\n            None if std::env::var_os("AXHUB_MODE").is_some() => None,\n',
  );
  s=once(s,
    '        if !matches!(config_snapshot.history_mode, ThreadHistoryMode::Paginated) {',
    '        if std::env::var_os("AXHUB_MODE").is_none()\n            && !matches!(config_snapshot.history_mode, ThreadHistoryMode::Paginated) {',
  );
  return once(s,
    `        let (turns_backwards_cursor, items_backwards_cursor) =
            Self::paginated_resume_backwards_cursors(self.thread_store.as_ref(), thread_id).await?;
        Ok(ThreadRevertResponse {`,
    `        let (turns_backwards_cursor, items_backwards_cursor) =
            if matches!(thread.history_mode, ApiThreadHistoryMode::Paginated) {
                Self::paginated_resume_backwards_cursors(self.thread_store.as_ref(), thread_id).await?
            } else {
                (None, None)
            };
        Ok(ThreadRevertResponse {`,
  );
});
// Canonicalize just the edited legacy thread before using paginated-only revert.
writeChanged(path.join(base,'thread-store/src/local/axhub_revert_migration.rs'),
  fs.readFileSync(path.join(root,'backend/overlay/axhub_revert_migration.rs')));
patch('thread-store/src/local/rollout_migration.rs',
  s=>`${s}\ninclude!("axhub_revert_migration.rs");\n`);
patch('thread-store/src/local/revert_thread.rs',s=>once(s,
  '    let _lifecycle_guard = store.live_writer_locks.lock_lifecycle(thread_id).await;',
  `    if std::env::var_os("AXHUB_MODE").is_some() {
        store.prepare_axhub_revert_history(thread_id).await?;
    }
    let _lifecycle_guard = store.live_writer_locks.lock_lifecycle(thread_id).await;`,
));
// Build the complete upstream CLI, including its native app-server subcommand.
// Restore the previously generated standalone entry point, if present.
writeChanged(path.join(base,'app-server/src/main.rs'),execFileSync('git',['-C',upstream,'show','HEAD:codex-rs/app-server/src/main.rs'],{encoding:'utf8'}));
patch('app-server/Cargo.toml',s=>once(s,'[dependencies]','[dependencies]\naxhub-native = { path = "../axhub-native" }'));
patch('app-server/src/message_processor.rs',s=>once(s,
  '        let thread_state_manager = ThreadStateManager::new();',
  `        if std::env::var_os("AXHUB_MODE").is_some() {
            let axhub_goal_db = state_db.clone();
            axhub_native::workflow::install_goal_reader(move |thread_id| {
                let db = axhub_goal_db.clone();
                Box::pin(async move {
                    match db {
                        Some(db) => Ok(db.thread_goals().get_thread_goal(thread_id.try_into()?).await?.is_some()),
                        None => Ok(false),
                    }
                })
            });
        }
        let thread_state_manager = ThreadStateManager::new();`));
patch('cli/Cargo.toml',s=>once(s,'[dependencies]','[dependencies]\naxhub-native = { path = "../axhub-native" }'));
patch('cli/src/main.rs',s=>once(
  s,
  'fn main() -> anyhow::Result<()> {',
  `fn main() -> anyhow::Result<()> {
    axhub_native::config::take_control_from_environment()?;
    if std::env::var_os("AXHUB_MODE").is_some()
        && std::env::args().nth(1).as_deref() == Some("--axhub-auxiliary-json")
    {
        return tokio::runtime::Builder::new_current_thread().enable_all().build()?
            .block_on(axhub_native::auxiliary::run_cli());
    }
    if std::env::var_os("AXHUB_MODE").is_some()
        && std::env::args().nth(1).as_deref() == Some("--axhub-repair-shared-history")
    {
        let home = axhub_native::config::home();
        let report = tokio::runtime::Builder::new_current_thread().enable_all().build()?
            .block_on(codex_rollout::axhub_history_repair::repair(&home))?;
        println!("{}", serde_json::to_string(&report)?);
        return Ok(());
    }`,
));
patch('app-server/src/main.rs',s=>once(
  s,
  'fn main() -> anyhow::Result<()> {',
  `fn main() -> anyhow::Result<()> {
    axhub_native::config::take_control_from_environment()?;`,
));
fs.mkdirSync(path.join(root,'.build'),{recursive:true});
fs.writeFileSync(path.join(root,'.build/backend-patches.json'),JSON.stringify({upstream:actual,changes},null,2));
console.log(`Applied ${changes.length} source patches against ${actual}`);

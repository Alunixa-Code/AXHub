use crate::function_tool::FunctionCallError;
use crate::tools::context::{ToolInvocation,ToolPayload};
use crate::tools::registry::{CoreToolRuntime,ToolExecutor};
use codex_tools::{ToolName,ToolSpec,ToolExposure,ResponsesApiTool,JsonToolOutput};
use serde_json::Value;

pub(crate) struct AxhubTool {
    name: String,
    schema: Value,
    exposed: bool,
}

impl AxhubTool {
    pub(crate) fn new(schema:Value,exposed:bool)->Self {
        Self{name:schema["name"].as_str().unwrap_or("").to_owned(),schema,exposed}
    }
}

impl ToolExecutor<ToolInvocation> for AxhubTool {
    fn tool_name(&self)->ToolName {ToolName::plain(&self.name)}
    fn exposure(&self)->ToolExposure {if self.exposed {ToolExposure::Direct}else{ToolExposure::Hidden}}
    fn spec(&self)->ToolSpec {
        ToolSpec::Function(ResponsesApiTool{
            name:self.name.clone(),
            description:self.schema["description"].as_str().unwrap_or("").to_owned(),
            parameters:serde_json::from_value(self.schema["parameters"].clone()).expect("validated AXHub schema"),
            strict:false,defer_loading:None,output_schema:None,
        })
    }
    fn handle<'a>(&'a self,mut invocation:ToolInvocation)->codex_tools::ToolExecutorFuture<'a> where ToolInvocation:'a {
        Box::pin(async move {
            let ToolPayload::Function{arguments}=&invocation.payload else {
                return Err(FunctionCallError::RespondToModel("Expected function arguments".into()));
            };
            let args:Value=serde_json::from_str(arguments).map_err(|e|FunctionCallError::RespondToModel(e.to_string()))?;
            let guardian=codex_guardian_reviewer::routes_approval_policy_to_guardian(
                invocation.turn.config.permissions.approval_policy.value(),
                invocation.turn.config.approvals_reviewer,
            );
            // Shell aliases retain the host's exact sandbox, hooks, cancellation and Guardian lifecycle.
            if matches!(self.name.as_str(), "Bash" | "shell" | "run_command") {
                if guardian { crate::tools::review_native_tool_call(&invocation).await?; }
                let command=args["command"].as_str().ok_or_else(||FunctionCallError::RespondToModel("Missing command".into()))?;
                invocation.payload=ToolPayload::Function{arguments:serde_json::json!({
                    "cmd":command,"tty":false,"login":false,"yield_time_ms":1000,
                    "timeout_ms":args["timeout"].as_u64().unwrap_or(120000).clamp(1,600000),
                }).to_string()};
                let handler=crate::tools::handlers::unified_exec::ExecCommandHandler::one_shot(
                    crate::tools::handlers::unified_exec::ExecCommandHandlerOptions{
                        allow_tty:false,exec_permission_approvals_enabled:false,include_environment_id:false,
                        include_windows_shell_guidance:cfg!(windows),
                    });
                return handler.handle(invocation).await;
            }
            let profile = invocation.turn.permission_profile();
            // Approval alone does not grant network or filesystem access.
            if self.name == "imagegen" && guardian
                && matches!(&profile, codex_protocol::models::PermissionProfile::Managed { .. })
            {
                if !profile.network_sandbox_policy().is_enabled() {
                    return Err(FunctionCallError::RespondToModel(
                        "Managed image generation requires an active profile that permits direct network access".into()));
                }
                let proxy_url = invocation.turn.network.as_ref()
                    .map(|network| format!("http://{}", network.http_addr()));
                if invocation.turn.config.permissions.network.as_ref().is_some_and(|network| network.enabled())
                    && proxy_url.is_none()
                {
                    return Err(FunctionCallError::RespondToModel(
                        "Managed image generation cannot apply the configured network policy".into()));
                }
                crate::tools::review_native_tool_call(&invocation).await?;
                #[allow(deprecated)]
                let cwd=invocation.turn.cwd.as_path();
                let filesystem = profile.file_system_sandbox_policy();
                let may_write = |path: &std::path::Path| {
                    filesystem.can_write_local_path_with_cwd(dunce::simplified(path), cwd)
                };
                let result=tokio::select! {
                    _=invocation.cancellation_token.cancelled()=>return Err(FunctionCallError::RespondToModel("Tool execution cancelled".into())),
                    result=axhub_native::tools::managed_imagegen_with_proxy(&args,cwd,&may_write,proxy_url.as_deref())=>result,
                };
                return match result {
                    Ok(value)=>Ok(Box::new(JsonToolOutput::new(value)) as Box<dyn codex_tools::ToolOutput>),
                    Err(error)=>Err(FunctionCallError::RespondToModel(error.to_string())),
                };
            }
            // Do not execute other unsandboxed tools under a managed or external profile.
            // The Codex kernel retains its full native sandbox-aware tool runtime.
            if !matches!(profile,codex_protocol::models::PermissionProfile::Disabled) {
                return Err(FunctionCallError::RespondToModel("This native harness requires the selected full-access execution profile; use Codex tools for sandboxed work".into()));
            }
            if guardian {
                crate::tools::review_native_tool_call(&invocation).await?;
            } else if !matches!(invocation.turn.config.permissions.approval_policy.value(),codex_protocol::protocol::AskForApproval::Never) {
                return Err(FunctionCallError::RespondToModel("This native harness cannot display Codex's command-approval dialog. Set the conversation's approval policy to Never explicitly, or switch to the Codex kernel to keep native approvals.".into()));
            }
            #[allow(deprecated)]
            let cwd=invocation.turn.cwd.as_path();
            let result=tokio::select! {
                _=invocation.cancellation_token.cancelled()=>return Err(FunctionCallError::RespondToModel("Tool execution cancelled".into())),
                result=axhub_native::tools::execute(&self.name,&args,cwd)=>result,
            };
            match result {
                Ok(value)=>Ok(Box::new(JsonToolOutput::new(value)) as Box<dyn codex_tools::ToolOutput>),
                Err(error)=>Err(FunctionCallError::RespondToModel(error.to_string())),
            }
        })
    }
}
impl CoreToolRuntime for AxhubTool {}

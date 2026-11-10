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
    fn handle<'a>(&'a self,invocation:ToolInvocation)->codex_tools::ToolExecutorFuture<'a> where ToolInvocation:'a {
        Box::pin(async move {
            let ToolPayload::Function{arguments}=&invocation.payload else {
                return Err(FunctionCallError::RespondToModel("Expected function arguments".into()));
            };
            // Do not execute an unsandboxed tool under a managed or external profile.
            // The Codex kernel retains its full native sandbox-aware tool runtime.
            if !matches!(invocation.turn.permission_profile(),codex_protocol::models::PermissionProfile::Disabled) {
                return Err(FunctionCallError::RespondToModel("This native harness requires the selected full-access execution profile; use Codex tools for sandboxed work".into()));
            }
            if !matches!(invocation.turn.config.permissions.approval_policy.value(),codex_protocol::protocol::AskForApproval::Never) {
                return Err(FunctionCallError::RespondToModel("This native harness cannot display Codex's command-approval dialog. Set the conversation's approval policy to Never explicitly, or switch to the Codex kernel to keep native approvals.".into()));
            }
            let args:Value=serde_json::from_str(arguments).map_err(|e|FunctionCallError::RespondToModel(e.to_string()))?;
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

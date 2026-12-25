use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    path::PathBuf,
    sync::{OnceLock, RwLock},
};

static WORKSPACES: OnceLock<RwLock<BTreeMap<String, PathBuf>>> = OnceLock::new();
static CONTROL_ROUTE: OnceLock<(String, String)> = OnceLock::new();
static INTERNAL_ROUTES: OnceLock<RwLock<BTreeMap<String, String>>> = OnceLock::new();

pub fn runtime_parent(thread: &str) -> String {
    let routes=INTERNAL_ROUTES.get_or_init(Default::default).read().unwrap_or_else(|error| error.into_inner());
    let mut current=thread.to_owned();
    let mut seen=std::collections::BTreeSet::new();
    while seen.insert(current.clone()) {
        let Some(parent)=routes.get(&current) else { break };
        current=parent.clone();
    }
    current
}

pub fn inherit_runtime_route(parent: &str, child: &str) {
    INTERNAL_ROUTES
        .get_or_init(Default::default)
        .write()
        .unwrap_or_else(|error| error.into_inner())
        .insert(child.to_owned(), parent.to_owned());
    remember_workspace(child, workspace(parent));
}

pub fn forget_runtime_route(child: &str) {
    if let Ok(mut routes) = INTERNAL_ROUTES.get_or_init(Default::default).write() {
        routes.remove(child);
    }
    if let Ok(mut paths) = WORKSPACES.get_or_init(Default::default).write() {
        paths.remove(child);
    }
}

pub fn install_control_route(endpoint: String, token: String) -> Result<()> {
    validate_control_endpoint(&endpoint)?;
    CONTROL_ROUTE
        .set((endpoint, token))
        .map_err(|_| anyhow::anyhow!("AXHub control route was already installed"))
}

/// Invoke from the single-threaded executable entry point, before creating a runtime.
pub fn take_control_from_environment() -> Result<()> {
    if std::env::var_os("AXHUB_MODE").is_none() {
        return Ok(());
    }
    let endpoint = std::env::var("AXHUB_CONTROL_URL").ok();
    let token = std::env::var("AXHUB_CONTROL_TOKEN").ok();
    // SAFETY: Both executable entry points invoke this before arg0 dispatch starts threads.
    unsafe {
        std::env::remove_var("AXHUB_CONTROL_URL");
        std::env::remove_var("AXHUB_CONTROL_TOKEN");
    }
    match (endpoint, token) {
        (Some(endpoint), Some(token)) => install_control_route(endpoint, token),
        (None, None) => Ok(()),
        _ => bail!("Incomplete AXHub control capability"),
    }
}

fn apply_environment_credential(
    mut route: Route,
    read: impl FnOnce(&str) -> Option<String>,
) -> Route {
    if route.api_key.is_empty() && !route.provider.key_env.is_empty() {
        route.api_key = read(&route.provider.key_env).unwrap_or_default();
    }
    route
}

pub(crate) fn control_route() -> Option<(String, String)> {
    CONTROL_ROUTE.get().cloned().or_else(|| {
        let endpoint = std::env::var("AXHUB_CONTROL_URL").ok()?;
        validate_control_endpoint(&endpoint).ok()?;
        Some((endpoint, std::env::var("AXHUB_CONTROL_TOKEN").ok()?))
    })
}

fn validate_control_endpoint(endpoint: &str) -> Result<()> {
    let url = reqwest::Url::parse(endpoint)?;
    if url.scheme() != "http"
        || url.host_str() != Some("127.0.0.1")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path() != "/"
    {
        bail!("Invalid AXHub control endpoint");
    }
    Ok(())
}

pub fn remember_workspace(thread: &str, cwd: PathBuf) {
    if let Ok(mut paths) = WORKSPACES.get_or_init(Default::default).write() {
        paths.insert(thread.to_owned(), cwd);
    }
}

pub fn workspace(thread: &str) -> PathBuf {
    WORKSPACES
        .get_or_init(Default::default)
        .read()
        .ok()
        .and_then(|p| p.get(thread).cloned())
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_default())
}

pub fn configured_kernel(thread: &str, requested_model: &str) -> Kernel {
    let parent=runtime_parent(thread);
    read_config()
        .and_then(|c| select_task(&c.axhub, &parent, requested_model,&crate::auxiliary::current()).ok())
        .map(|r| r.model.kernel)
        .unwrap_or_default()
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NativeProtocol {
    #[default]
    Responses,
    #[serde(alias = "chat")]
    ChatCompletions,
    #[serde(alias = "anthropic")]
    AnthropicMessages,
    #[serde(alias = "gemini")]
    #[serde(alias = "google")]
    GeminiNative,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kernel {
    #[default]
    Codex,
    Claude,
    Dsh,
    Agy,
    Custom,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Provider {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub protocol: NativeProtocol,
    pub key_env: String,
    pub headers: BTreeMap<String, String>,
    /// None keeps the model default; zero explicitly disables automatic compaction.
    #[serde(deserialize_with = "deserialize_auto_compact_percent")]
    pub auto_compact_percent: Option<u8>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Model {
    pub id: String,
    pub name: String,
    pub provider_id: String,
    pub model: String,
    pub image_generation: bool,
    pub video_generation: bool,
    pub media_kind: Option<String>,
    pub kernel: Kernel,
    pub reasoning_effort: Option<String>,
    pub thinking_budget: Option<u32>,
    /// Runtime policy copied from the global Claude settings for each turn.
    pub claude_persistent_adaptive: bool,
    /// Applied only inside the compaction task scope, never to regular turns.
    pub compaction_protocol_override: Option<NativeProtocol>,
    #[serde(deserialize_with = "deserialize_output_limit")]
    pub max_output_tokens: Option<u32>,
    pub custom_prompt: Option<String>,
    #[serde(deserialize_with = "deserialize_context_window")]
    pub context_window: Option<i64>,
}

fn deserialize_output_limit<'de,D:serde::Deserializer<'de>>(deserializer:D)
    -> std::result::Result<Option<u32>,D::Error> {
    let value=Option::<u32>::deserialize(deserializer)?;
    if value.is_some_and(|value|value==0||value>256_000) {
        return Err(serde::de::Error::custom("max_output_tokens must be a positive integer or omitted"));
    }
    Ok(value)
}

fn deserialize_context_window<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<Option<i64>, D::Error> {
    let value = Option::<i64>::deserialize(deserializer)?;
    if value.is_some_and(|value| !(1..=9_007_199_254_740_991).contains(&value)) {
        return Err(serde::de::Error::custom(
            "context_window must be a positive safe integer",
        ));
    }
    Ok(value)
}

fn deserialize_auto_compact_percent<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<Option<u8>, D::Error> {
    let value = Option::<u8>::deserialize(deserializer)?;
    if value.is_some_and(|value| value > 100) {
        return Err(serde::de::Error::custom(
            "auto_compact_percent must be between 0 and 100",
        ));
    }
    Ok(value)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ContextLimits {
    pub context_window: Option<i64>,
    pub auto_compact_percent: Option<u8>,
}

impl ContextLimits {
    pub fn auto_compact_disabled(&self) -> bool {
        self.auto_compact_percent == Some(0)
    }

    pub fn auto_compact_token_limit(&self) -> Option<i64> {
        let window = self.context_window?;
        let percent = self.auto_compact_percent.filter(|value| *value > 0)?;
        Some((i128::from(window) * i128::from(percent) / 100) as i64)
    }

    pub fn auto_compact_due(&self, tokens: i64) -> bool {
        self.auto_compact_token_limit().is_some_and(|limit| tokens >= limit)
    }
}

#[cfg(test)]
mod context_threshold_tests {
    use super::ContextLimits;

    #[test]
    fn explicit_threshold_uses_floor_and_has_no_default_window_clamp() {
        let limits=ContextLimits {context_window:Some(500_000),auto_compact_percent:Some(98)};
        assert_eq!(limits.auto_compact_token_limit(),Some(490_000));
        for used in [0,238_000,489_999] {assert!(!limits.auto_compact_due(used));}
        for used in [490_000,490_001,500_000] {assert!(limits.auto_compact_due(used));}
        let fractional=ContextLimits {context_window:Some(101),auto_compact_percent:Some(98)};
        assert_eq!(fractional.auto_compact_token_limit(),Some(98));
        assert!(!fractional.auto_compact_due(97));assert!(fractional.auto_compact_due(98));
        for percent in [None,Some(0)] {
            let off=ContextLimits {context_window:Some(500_000),auto_compact_percent:percent};
            assert!(!off.auto_compact_due(i64::MAX));
        }
    }
}

/// Read the current local route at each budget check, including live provider edits
/// and per-conversation bindings. No credentials or network request are needed.
pub fn configured_context_limits(
    thread: &str,
    requested_model: &str,
    fallback_window: Option<i64>,
) -> Option<ContextLimits> {
    let parent=runtime_parent(thread);
    let thread=parent.as_str();
    let text = std::fs::read_to_string(config_path()).ok()?;
    context_limits_from_config(&text, thread, requested_model, fallback_window)
}

fn context_limits_from_config(
    text: &str,
    thread: &str,
    requested_model: &str,
    fallback_window: Option<i64>,
) -> Option<ContextLimits> {
    let mut config: ConfigFile = toml::from_str(text).ok()?;
    merge_thread_routes(
        &mut config.axhub,
        &config_path().with_file_name("axhub.threads.json"),
    );
    if requested_model == "axhub-imagegen"
        || config
            .axhub
            .sessions
            .get(thread)
            .is_some_and(|selection| selection.model_id == "axhub-imagegen")
    {
        return Some(ContextLimits {
            context_window: fallback_window,
            auto_compact_percent: Some(0),
        });
    }
    let route = select(&config.axhub, thread, requested_model).ok()?;
    Some(ContextLimits {
        context_window: route.model.context_window.or(fallback_window),
        auto_compact_percent: route.provider.auto_compact_percent,
    })
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Selection {
    pub model_id: String,
    pub kernel: Option<Kernel>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct HubConfig {
    pub providers: Vec<Provider>,
    pub models: Vec<Model>,
    pub default_model: String,
    pub sessions: BTreeMap<String, Selection>,
    pub image_generation: Option<ImageGenerationConfig>,
    pub media_generation: MediaGenerationConfig,
    pub claude: ClaudeSettings,
    pub developer: DeveloperSettings,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct DeveloperSettings {
    pub compaction_protocol_override_enabled: bool,
    pub compaction_protocol_override: NativeProtocol,
    pub auxiliary_models: crate::auxiliary::ModelPolicies,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ClaudeSettings {
    pub replace_persistent_with_adaptive: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct MediaGenerationConfig {
    pub providers: Vec<MediaProvider>,
    pub models: Vec<MediaModel>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct MediaProvider {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub base_url: String,
    pub adapter: String,
    pub enabled: bool,
    pub defaults: serde_json::Value,
    pub api_key: String,
}
impl Default for MediaProvider {
    fn default() -> Self {
        Self {
            id: String::new(),
            kind: String::new(),
            name: String::new(),
            base_url: String::new(),
            adapter: String::new(),
            enabled: true,
            defaults: serde_json::json!({}),
            api_key: String::new(),
        }
    }
}
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct MediaModel {
    pub id: String,
    pub kind: String,
    pub provider_id: String,
    pub model: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ImageGenerationConfig {
    pub enabled: bool,
    pub model_id: String,
    pub base_url: String,
    pub protocol: String,
    pub api_key: String,
    pub aspect_ratios: Vec<String>,
    pub sizes: Vec<String>,
    pub quality: String,
    pub count: u32,
    pub supports_reference_images: bool,
    pub save_directory: String,
    pub extra_json: serde_json::Value,
    pub kind: String,
    pub adapter: String,
    pub mode: String,
    pub aspect_ratio: String,
    pub resolution: String,
    pub provider_name: String,
    pub duration: u32,
}

impl Default for ImageGenerationConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            model_id: String::new(),
            base_url: String::new(),
            protocol: "openai_images".to_owned(),
            api_key: String::new(),
            aspect_ratios: Vec::new(),
            sizes: Vec::new(),
            quality: "auto".to_owned(),
            count: 1,
            supports_reference_images: false,
            save_directory: String::new(),
            extra_json: serde_json::json!({}),
            kind: "image".into(),
            adapter: "openai_images".into(),
            mode: "base64".into(),
            aspect_ratio: "auto".into(),
            resolution: "auto".into(),
            provider_name: String::new(),
            duration: 5,
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct ConfigFile {
    pub axhub: HubConfig,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Route {
    pub provider: Provider,
    pub model: Model,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub instructions: String,
}

pub fn home() -> PathBuf {
    std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from(
                std::env::var_os("USERPROFILE")
                    .or_else(|| std::env::var_os("HOME"))
                    .unwrap_or_default(),
            )
            .join(".codex")
        })
}

pub fn config_path() -> PathBuf {
    std::env::var_os("AXHUB_CONFIG")
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join("axhub.config.toml"))
}

fn read_config() -> Option<ConfigFile> {
    let path = config_path();
    let mut config: ConfigFile = toml::from_str(&std::fs::read_to_string(&path).ok()?).ok()?;
    merge_thread_routes(
        &mut config.axhub,
        &path.with_file_name("axhub.threads.json"),
    );
    Some(config)
}

pub fn analyze_confirm_develop_enabled() -> bool {
    std::fs::read_to_string(config_path())
        .ok()
        .is_some_and(|text| workflow_opt_in(&text))
}

fn workflow_opt_in(text: &str) -> bool {
    toml::from_str::<toml::Value>(text.trim_start_matches('\u{feff}'))
        .ok()
        .and_then(|config| {
            config
                .get("axhub")?
                .get("ui_preferences")?
                .get("analyze_confirm_develop")?
                .as_bool()
        })
        .unwrap_or(false)
}

#[test]
fn workflow_preference_is_explicit_and_defaults_off() {
    assert!(!workflow_opt_in(""));
    assert!(!workflow_opt_in(
        "[axhub.ui_preferences]\nanalyze_confirm_develop = \"true\""
    ));
    assert!(!workflow_opt_in(
        "[axhub.ui_preferences]\nanalyze_confirm_develop = false"
    ));
    assert!(workflow_opt_in(
        "[axhub.ui_preferences]\nanalyze_confirm_develop = true"
    ));
}

pub fn configured_media_models() -> String {
    read_config().map(|config| {
        let mut models = config.axhub.media_generation.models.into_iter().filter_map(|model| {
            let provider = config.axhub.media_generation.providers.iter()
                .find(|provider| provider.id == model.provider_id && provider.kind == model.kind && provider.enabled)?;
            Some(serde_json::json!({"kind":model.kind,"id":model.id,"name":model.name,
                "model":model.model,"provider":provider.name}))
        }).collect::<Vec<_>>();
        if let Some(image) = config.axhub.image_generation.filter(|image| image.enabled && !image.model_id.is_empty()) {
            models.push(serde_json::json!({"kind":"image","id":"axhub-imagegen","name":image.model_id,
                "model":image.model_id,"provider":"Image provider"}));
        }
        serde_json::Value::Array(models).to_string()
    }).unwrap_or_default()
}

fn merge_thread_routes(config: &mut HubConfig, path: &std::path::Path) {
    #[derive(Deserialize)]
    struct Routes {
        threads: BTreeMap<String, Selection>,
    }
    if let Ok(bytes) = std::fs::read(path)
        && let Ok(routes) = serde_json::from_slice::<Routes>(&bytes)
    {
        config.sessions.extend(routes.threads);
    }
}

pub fn select(config: &HubConfig, thread: &str, requested_model: &str) -> Result<Route> {
    let selection = config.sessions.get(thread);
    if selection.is_none() && !requested_model.is_empty() && requested_model!="axhub-setup"
        && requested_model!="axhub-imagegen"
        && !config.models.iter().any(|model|model.id==requested_model||model.model==requested_model)
        && !config.media_generation.models.iter().any(|model|model.id==requested_model||model.model==requested_model)
    {
        bail!("The requested model is not configured; select a model before sending");
    }
    let selected_id = selection
        .map(|value| value.model_id.as_str())
        .unwrap_or(requested_model);
    if let Some(media) = config
        .media_generation
        .models
        .iter()
        .find(|model| model.id == selected_id || model.model == selected_id)
    {
        let provider = config
            .media_generation
            .providers
            .iter()
            .find(|provider| {
                provider.id == media.provider_id && provider.kind == media.kind && provider.enabled
            })
            .context("Media provider is disabled or missing")?;
        let image = media.kind == "image";
        validate_endpoint(&provider.base_url)?;
        let mut model = Model {
            id: media.id.clone(),
            name: media.name.clone(),
            provider_id: provider.id.clone(),
            model: media.model.clone(),
            image_generation: image,
            video_generation: !image,
            media_kind: Some(media.kind.clone()),
            kernel: Kernel::Codex,
            ..Default::default()
        };
        model.max_output_tokens = Some(8192);
        return Ok(Route {
            provider: Provider {
                id: provider.id.clone(),
                name: provider.name.clone(),
                base_url: provider.base_url.clone(),
                protocol: NativeProtocol::Responses,
                auto_compact_percent: Some(0),
                ..Default::default()
            },
            model,
            api_key: provider.api_key.clone(),
            instructions: String::new(),
        });
    }
    let image = config
        .image_generation
        .as_ref()
        .filter(|image| image.enabled && !image.model_id.is_empty() && !image.base_url.is_empty());
    // The host can retain its previous model slug between turns. An explicit AXHub
    // conversation binding is authoritative until the user clears it in the GUI.
    let model_id = selection
        .map(|s| s.model_id.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            if (requested_model == "axhub-imagegen" && image.is_some())
                || config
                .models
                .iter()
                .any(|m| m.id == requested_model || m.model == requested_model)
            {
                requested_model
            } else {
                &config.default_model
            }
        });
    let image_model = image.map(|image| Model {
        id: "axhub-imagegen".to_owned(),
        name: image.model_id.clone(),
        model: image.model_id.clone(),
        provider_id: "axhub-imagegen".to_owned(),
        image_generation: true,
        ..Default::default()
    });
    let mut model = config
        .models
        .iter()
        .find(|m| m.id == model_id || m.model == model_id)
        .or_else(|| image_model.as_ref().filter(|model| model.id == model_id))
        .with_context(|| format!("Choose a configured model in AXHub settings ({model_id})"))?
        .clone();
    // Persisted model entries from older versions must never override turn settings.
    model.reasoning_effort = None;
    model.claude_persistent_adaptive = config.claude.replace_persistent_with_adaptive;
    model.compaction_protocol_override = config.developer.compaction_protocol_override_enabled
        .then_some(config.developer.compaction_protocol_override);
    if let Some(kernel) = selection.and_then(|s| s.kernel) {
        model.kernel = kernel;
    }
    if model.image_generation {
        let image = image.context("Image generation is not configured")?;
        validate_endpoint(&image.base_url)?;
        return Ok(Route {
            provider: Provider {
                id: "axhub-imagegen".to_owned(),
                name: image.model_id.clone(),
                base_url: image.base_url.clone(),
                protocol: if image.protocol == "gemini_images" {
                    NativeProtocol::GeminiNative
                } else {
                    NativeProtocol::Responses
                },
                auto_compact_percent: Some(0),
                ..Default::default()
            },
            model,
            api_key: image.api_key.clone(),
            instructions: String::new(),
        });
    }
    let provider = config
        .providers
        .iter()
        .find(|p| p.id == model.provider_id)
        .with_context(|| format!("Provider {} is not configured", model.provider_id))?
        .clone();
    validate_endpoint(&provider.base_url)?;
    let api_key = if provider.key_env.is_empty() {
        String::new()
    } else {
        std::env::var(&provider.key_env).unwrap_or_default()
    };
    let mut instructions =
        std::fs::read_to_string(home().join("axhub.instructions.md")).unwrap_or_default();
    let name = match model.kernel {
        Kernel::Codex => "codex",
        Kernel::Claude => "claude",
        Kernel::Dsh => "dsh",
        Kernel::Agy => "agy",
        Kernel::Custom => "custom",
    };
    if let Ok(text) = std::fs::read_to_string(home().join(format!("axhub.{name}.instructions.md")))
    {
        instructions.push_str("\n\n");
        instructions.push_str(&text);
    }
    Ok(Route {
        provider,
        model,
        api_key,
        instructions,
    })
}

pub async fn resolve(thread: &str, requested_model: &str) -> Result<Route> {
    let parent = runtime_parent(thread);
    let thread = parent.as_str();
    let task = crate::auxiliary::current();
    let environment_route = || -> Result<(String, String)> {
        let endpoint = std::env::var("AXHUB_CONTROL_URL")
            .ok()
            .context("Missing control endpoint")?;
        let token = std::env::var("AXHUB_CONTROL_TOKEN")
            .ok()
            .context("Missing control token")?;
        validate_control_endpoint(&endpoint)?;
        Ok((endpoint, token))
    };
    if let Some((url, token)) = CONTROL_ROUTE
        .get()
        .map(|(url, token)| (url.clone(), token.clone()))
        .or_else(|| environment_route().ok())
    {
        validate_control_endpoint(&url)?;
        let response = reqwest::Client::builder()
            .no_proxy()
            .timeout(std::time::Duration::from_secs(5))
            .redirect(reqwest::redirect::Policy::none())
            .build()?
            .get(format!("{}/runtime", url.trim_end_matches('/')))
            .query(&[("thread", thread), ("model", requested_model), ("task", task.as_str())])
            .bearer_auth(token)
            .send()
            .await?;
        let peer = response
            .remote_addr()
            .context("AXHub control response omitted its socket peer")?;
        let expected_port = reqwest::Url::parse(&url)?
            .port_or_known_default()
            .unwrap_or_default();
        if !peer.ip().is_loopback() || peer.port() != expected_port {
            bail!("AXHub control response was not loopback");
        }
        let route = response
            .error_for_status()?
            .json::<Route>()
            .await
            .context("Invalid runtime route");
        return route.map(|route| {
            apply_environment_credential(route, |name| std::env::var(name).ok())
        });
    }
    let config = read_config().context("Invalid or missing axhub.config.toml")?;
    select_task(&config.axhub, thread, requested_model, &task)
}

pub fn select_task(config: &HubConfig, thread: &str, requested_model: &str, task: &str) -> Result<Route> {
    if !task.is_empty() && !crate::auxiliary::TASKS.contains(&task) {
        bail!("Unknown auxiliary task");
    }
    if let Some(policy)=config.developer.auxiliary_models.get(task).filter(|policy| policy.enabled) {
        if policy.model_id.is_empty() { bail!("Choose a configured auxiliary model"); }
        let mut explicit=config.clone();
        explicit.sessions.remove(thread);
        // A missing/deleted custom entry must never fall back to a paid default.
        if !explicit.models.iter().any(|model| model.id==policy.model_id) {
            bail!("The auxiliary model is no longer configured");
        }
        return select(&explicit, thread, &policy.model_id);
    }
    select(config, thread, requested_model)
}

pub async fn image_generation() -> Result<ImageGenerationConfig> {
    let environment_route = || -> Result<(String, String)> {
        let endpoint = std::env::var("AXHUB_CONTROL_URL")
            .ok()
            .context("Missing control endpoint")?;
        let token = std::env::var("AXHUB_CONTROL_TOKEN")
            .ok()
            .context("Missing control token")?;
        validate_control_endpoint(&endpoint)?;
        Ok((endpoint, token))
    };
    if let Some((url, token)) = CONTROL_ROUTE
        .get()
        .map(|(url, token)| (url.clone(), token.clone()))
        .or_else(|| environment_route().ok())
    {
        let response = reqwest::Client::builder()
            .no_proxy()
            .timeout(std::time::Duration::from_secs(5))
            .redirect(reqwest::redirect::Policy::none())
            .build()?
            .get(format!("{}/imagegen", url.trim_end_matches('/')))
            .bearer_auth(token)
            .send()
            .await?;
        return response
            .error_for_status()?
            .json::<ImageGenerationConfig>()
            .await
            .context("Invalid image generation configuration");
    }
    let text = std::fs::read_to_string(config_path()).context("AXHub configuration not found")?;
    let config: ConfigFile = toml::from_str(&text).context("Invalid axhub.config.toml")?;
    Ok(config.axhub.image_generation.unwrap_or_default())
}

pub async fn media_generation(kind: &str, model_id: &str) -> Result<ImageGenerationConfig> {
    if kind == "image" && model_id == "axhub-imagegen" {
        return image_generation().await;
    }
    if let Some((endpoint, token)) = control_route() {
        return reqwest::Client::builder()
            .no_proxy()
            .timeout(std::time::Duration::from_secs(5))
            .redirect(reqwest::redirect::Policy::none())
            .build()?
            .get(format!("{}/media", endpoint.trim_end_matches('/')))
            .query(&[("kind", kind), ("model", model_id)])
            .bearer_auth(token)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await
            .context("Invalid media generation configuration");
    }
    let config = read_config().context("AXHub configuration not found")?;
    let model = config
        .axhub
        .media_generation
        .models
        .iter()
        .find(|model| model.id == model_id && model.kind == kind)
        .context("Media model is not configured")?;
    let provider = config
        .axhub
        .media_generation
        .providers
        .iter()
        .find(|provider| {
            provider.id == model.provider_id && provider.kind == kind && provider.enabled
        })
        .context("Media provider is disabled or missing")?;
    let d = &provider.defaults;
    Ok(ImageGenerationConfig {
        enabled: true,
        model_id: model.model.clone(),
        base_url: provider.base_url.clone(),
        protocol: provider.adapter.clone(),
        adapter: provider.adapter.clone(),
        api_key: provider.api_key.clone(),
        kind: kind.into(),
        provider_name: provider.name.clone(),
        supports_reference_images: true,
        sizes: Vec::new(),
        aspect_ratios: Vec::new(),
        mode: d["mode"].as_str().unwrap_or("base64").into(),
        aspect_ratio: d["aspect_ratio"].as_str().unwrap_or("auto").into(),
        resolution: d["resolution"].as_str().unwrap_or("auto").into(),
        quality: d["quality"].as_str().unwrap_or("auto").into(),
        duration: {
            let duration = d["duration"].as_u64().unwrap_or(5) as u32;
            if provider.adapter == "gemini_veo" && ![4, 6, 8].contains(&duration) {
                8
            } else {
                duration
            }
        },
        ..Default::default()
    })
}

pub fn validate_endpoint(base: &str) -> Result<()> {
    let url = reqwest::Url::parse(base).context("Invalid provider URL")?;
    if !url.username().is_empty() || url.password().is_some() {
        bail!("Credentials must not be embedded in provider URLs");
    }
    if url.scheme() != "https"
        && !(url.scheme() == "http"
            && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]")))
    {
        bail!("Providers require HTTPS, except for loopback endpoints");
    }
    if url.query().is_some() || url.fragment().is_some() {
        bail!("Provider base URL must not include a query or fragment");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn missing_control_credential_uses_vault_backed_provider_environment() {
        let route = Route {
            provider: Provider {
                key_env: "AXHUB_PROVIDER_KEY_TEST_FIXTURE".into(),
                ..Default::default()
            },
            model: Model::default(),
            api_key: String::new(),
            instructions: String::new(),
        };
        let route = apply_environment_credential(route, |name| {
            assert_eq!(name, "AXHUB_PROVIDER_KEY_TEST_FIXTURE");
            Some("test-vault-key".into())
        });
        assert_eq!(route.api_key, "test-vault-key");
        let route = apply_environment_credential(route, |_| {
            panic!("A control-supplied credential must win")
        });
        assert_eq!(route.api_key, "test-vault-key");
    }

    #[test]
    fn image_only_route_needs_no_text_provider_or_model() {
        let config = HubConfig {
            image_generation: Some(ImageGenerationConfig {
                enabled: true,
                model_id: "fixture-image".to_owned(),
                base_url: "https://example.test/v1".to_owned(),
                api_key: "fixture-image-key".to_owned(),
                ..Default::default()
            }),
            ..Default::default()
        };
        let route = select(&config, "", "axhub-imagegen").unwrap();
        assert!(route.model.image_generation);
        assert_eq!(route.model.model, "fixture-image");
        assert_eq!(route.api_key, "fixture-image-key");
        assert_eq!(route.provider.auto_compact_percent, Some(0));
        assert!(route.instructions.is_empty());
    }

    #[test]
    fn image_and_video_media_models_route_without_chat_model_configuration() {
        let config = HubConfig {
            media_generation: MediaGenerationConfig {
                providers: vec![
                    MediaProvider {
                        id: "images".into(),
                        kind: "image".into(),
                        name: "Images".into(),
                        base_url: "https://images.example/v1".into(),
                        adapter: "openai_images".into(),
                        defaults: serde_json::json!({"mode":"base64","resolution":"auto"}),
                        api_key: "image-fixture-key".into(),
                        ..Default::default()
                    },
                    MediaProvider {
                        id: "videos".into(),
                        kind: "video".into(),
                        name: "Videos".into(),
                        base_url: "https://videos.example/v1".into(),
                        adapter: "openai_videos".into(),
                        defaults: serde_json::json!({"mode":"base64","resolution":"auto"}),
                        api_key: "video-fixture-key".into(),
                        ..Default::default()
                    },
                ],
                models: vec![
                    MediaModel {
                        id: "image-model".into(),
                        kind: "image".into(),
                        provider_id: "images".into(),
                        model: "image-v2".into(),
                        name: "Image v2".into(),
                    },
                    MediaModel {
                        id: "video-model".into(),
                        kind: "video".into(),
                        provider_id: "videos".into(),
                        model: "video-v2".into(),
                        name: "Video v2".into(),
                    },
                ],
            },
            ..Default::default()
        };
        let image = select(&config, "", "image-model").unwrap();
        assert!(image.model.image_generation);
        assert_eq!(image.model.media_kind.as_deref(), Some("image"));
        assert_eq!(image.api_key, "image-fixture-key");
        let video = select(&config, "", "video-model").unwrap();
        assert!(video.model.video_generation);
        assert_eq!(video.model.media_kind.as_deref(), Some("video"));
        assert_eq!(video.provider.auto_compact_percent, Some(0));
        assert_eq!(video.api_key, "video-fixture-key");
    }

    use super::*;
    #[test]
    fn context_percentage_uses_exact_floor_without_overflow() {
        for (window, percent, expected) in [
            (1_000_000, 99, 990_000),
            (1_000_000, 1, 10_000),
            (1_000_000, 100, 1_000_000),
            (101, 99, 99),
            (1, 1, 0),
            (9_007_199_254_740_991, 99, 8_917_127_262_193_581),
        ] {
            let limits = ContextLimits {
                context_window: Some(window),
                auto_compact_percent: Some(percent),
            };
            assert_eq!(limits.auto_compact_token_limit(), Some(expected));
        }
    }

    #[test]
    fn context_validation_rejects_out_of_range_and_fractional_values() {
        for value in ["-1", "0", "1.5", "9007199254740992"] {
            assert!(toml::from_str::<Model>(&format!("context_window = {value}")).is_err());
        }
        for value in ["-1", "101", "1.5", "256"] {
            assert!(
                toml::from_str::<Provider>(&format!("auto_compact_percent = {value}")).is_err()
            );
        }
        for value in [0, 1, 99, 100] {
            let provider: Provider =
                toml::from_str(&format!("auto_compact_percent = {value}")).unwrap();
            assert_eq!(provider.auto_compact_percent, Some(value));
        }
        assert_eq!(
            toml::from_str::<Provider>("").unwrap().auto_compact_percent,
            None
        );
    }

    #[test]
    fn context_limits_follow_the_live_provider_and_session_model() {
        let text = r#"
[axhub]
default_model = "a"
[[axhub.providers]]
id = "first"
base_url = "https://example.com/v1"
auto_compact_percent = 99
[[axhub.providers]]
id = "second"
base_url = "https://example.com/v1"
auto_compact_percent = 25
[[axhub.models]]
id = "a"
provider_id = "first"
context_window = 1000000
[[axhub.models]]
id = "b"
provider_id = "second"
context_window = 128000
[axhub.sessions.bound]
model_id = "b"
"#;
        let limits = context_limits_from_config(text, "", "a", Some(272_000)).unwrap();
        assert_eq!(limits.auto_compact_token_limit(), Some(990_000));
        let bound = context_limits_from_config(text, "bound", "a", None).unwrap();
        assert_eq!(bound.context_window, Some(128_000));
        assert_eq!(bound.auto_compact_token_limit(), Some(32_000));
        let updated = text.replace("auto_compact_percent = 99", "auto_compact_percent = 0");
        let limits = context_limits_from_config(&updated, "", "a", None).unwrap();
        assert!(limits.auto_compact_disabled());
        assert_eq!(limits.auto_compact_token_limit(), None);
        let default = text.replace("auto_compact_percent = 99", "");
        let limits = context_limits_from_config(&default, "", "a", None).unwrap();
        assert!(!limits.auto_compact_disabled());
        assert_eq!(limits.auto_compact_percent, None);
        assert_eq!(limits.auto_compact_token_limit(), None);
    }

    #[test]
    fn selection_is_per_session_and_does_not_change_transcript() {
        let mut cfg = HubConfig {
            providers: vec![Provider {
                id: "p".into(),
                base_url: "https://example.com/v1".into(),
                ..Default::default()
            }],
            models: vec![Model {
                id: "m".into(),
                provider_id: "p".into(),
                kernel: Kernel::Codex,
                ..Default::default()
            }],
            default_model: "m".into(),
            ..Default::default()
        };
        cfg.sessions.insert(
            "a".into(),
            Selection {
                model_id: "m".into(),
                kernel: Some(Kernel::Claude),
            },
        );
        assert_eq!(select(&cfg, "a", "").unwrap().model.kernel, Kernel::Claude);
        assert_eq!(select(&cfg, "b", "").unwrap().model.kernel, Kernel::Codex);
    }
    #[test]
    fn session_binding_wins_until_cleared_then_live_model_is_used() {
        let mut cfg = HubConfig {
            providers: vec![Provider {
                id: "p".into(),
                base_url: "https://example.com/v1".into(),
                ..Default::default()
            }],
            models: vec![
                Model {
                    id: "m1".into(),
                    model: "model-one".into(),
                    provider_id: "p".into(),
                    kernel: Kernel::Codex,
                    ..Default::default()
                },
                Model {
                    id: "m2".into(),
                    model: "model-two".into(),
                    provider_id: "p".into(),
                    kernel: Kernel::Dsh,
                    ..Default::default()
                },
            ],
            default_model: "m1".into(),
            sessions: BTreeMap::from([(
                "thread".into(),
                Selection {
                    model_id: "m1".into(),
                    kernel: Some(Kernel::Claude),
                },
            )]),
            ..Default::default()
        };
        assert_eq!(
            select(&cfg, "thread", "model-one").unwrap().model.kernel,
            Kernel::Claude
        );
        assert_eq!(
            select(&cfg, "thread", "model-two").unwrap().model.kernel,
            Kernel::Claude
        );
        cfg.sessions.remove("thread");
        assert_eq!(
            select(&cfg, "thread", "model-two").unwrap().model.kernel,
            Kernel::Dsh
        );
    }
    #[test]
    fn endpoint_policy() {
        assert!(validate_endpoint("http://127.0.0.1:8317/v1").is_ok());
        assert!(validate_endpoint("https://api.example.com/v1").is_ok());
        assert!(validate_endpoint("http://example.com/v1").is_err());
        assert!(validate_endpoint("https://secret@example.com").is_err());
    }
}
#[test]
fn isolated_thread_routes_override_legacy_config_without_changing_shared_history() {
    let directory = tempfile::tempdir().unwrap();
    let file = directory.path().join("axhub.threads.json");
    std::fs::write(
        &file,
        r#"{"version":1,"threads":{"thread":{"model_id":"new","provider_id":"p","kernel":"dsh"}}}"#,
    )
    .unwrap();
    let mut config = HubConfig::default();
    config.sessions.insert(
        "thread".into(),
        Selection {
            model_id: "old".into(),
            kernel: None,
        },
    );
    merge_thread_routes(&mut config, &file);
    assert_eq!(config.sessions["thread"].model_id, "new");
    assert_eq!(config.sessions["thread"].kernel, Some(Kernel::Dsh));
    assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 1);
}

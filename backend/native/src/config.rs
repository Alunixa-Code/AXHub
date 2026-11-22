use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    path::PathBuf,
    sync::{OnceLock, RwLock},
};

static WORKSPACES: OnceLock<RwLock<BTreeMap<String, PathBuf>>> = OnceLock::new();
static CONTROL_ROUTE: OnceLock<(String, String)> = OnceLock::new();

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
    std::fs::read_to_string(config_path())
        .ok()
        .and_then(|text| toml::from_str::<ConfigFile>(&text).ok())
        .and_then(|c| select(&c.axhub, thread, requested_model).ok())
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
    GeminiNative,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kernel {
    #[default]
    Codex,
    Claude,
    Dsh,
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
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Model {
    pub id: String,
    pub name: String,
    pub provider_id: String,
    pub model: String,
    pub kernel: Kernel,
    pub reasoning_effort: Option<String>,
    pub thinking_budget: Option<u32>,
    pub max_output_tokens: Option<u32>,
    pub custom_prompt: Option<String>,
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
}

impl Default for ImageGenerationConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            model_id: String::new(),
            base_url: String::new(),
            protocol: "openai_images".to_owned(),
            api_key: String::new(),
            aspect_ratios: vec![
                "1:1".to_owned(),
                "16:9".to_owned(),
                "9:16".to_owned(),
                "4:3".to_owned(),
                "3:4".to_owned(),
                "21:9".to_owned(),
            ],
            sizes: vec!["1024x1024".to_owned(), "2K".to_owned(), "4K".to_owned()],
            quality: "auto".to_owned(),
            count: 1,
            supports_reference_images: false,
            save_directory: String::new(),
            extra_json: serde_json::json!({}),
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
    #[serde(default)]
    pub image_generation: ImageGenerationConfig,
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

pub fn select(config: &HubConfig, thread: &str, requested_model: &str) -> Result<Route> {
    let selection = config.sessions.get(thread);
    // The host can retain its previous model slug between turns. An explicit AXHub
    // conversation binding is authoritative until the user clears it in the GUI.
    let model_id = selection
        .map(|s| s.model_id.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            if config
                .models
                .iter()
                .any(|m| m.id == requested_model || m.model == requested_model)
            {
                requested_model
            } else {
                &config.default_model
            }
        });
    let mut model = config
        .models
        .iter()
        .find(|m| m.id == model_id || m.model == model_id)
        .with_context(|| format!("Choose a configured model in AXHub settings ({model_id})"))?
        .clone();
    // Persisted model entries from older versions must never override turn settings.
    model.reasoning_effort = None;
    if let Some(kernel) = selection.and_then(|s| s.kernel) {
        model.kernel = kernel;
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
        image_generation: config.image_generation.clone().unwrap_or_default(),
    })
}

pub async fn resolve(thread: &str, requested_model: &str) -> Result<Route> {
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
            .query(&[("thread", thread), ("model", requested_model)])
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
        return response
            .error_for_status()?
            .json::<Route>()
            .await
            .context("Invalid runtime route");
    }
    let text = std::fs::read_to_string(config_path()).context("AXHub configuration not found")?;
    let config: ConfigFile = toml::from_str(&text).context("Invalid axhub.config.toml")?;
    select(&config.axhub, thread, requested_model)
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
    use super::*;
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

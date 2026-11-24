//! Shared-history publication boundary. Runtime provider/model choices remain private.
use std::path::Path;
use axhub_native::shared_history::{self, SharedIdentity};
use crate::RolloutItem;

pub fn identity(home: &Path, thread: &str, path: Option<&Path>) -> std::io::Result<SharedIdentity> {
    if let Ok(state) = shared_history::read_state(home, thread)
        && let Some(value) = state.get("shared")
        && let Ok(identity) = serde_json::from_value::<SharedIdentity>(value.clone())
        && identity.model_provider != "axhub" && !identity.model_provider.is_empty()
    {
        return Ok(identity);
    }
    let history = path.filter(|p| p.is_file())
        .map(shared_history::read_metadata).transpose()
        .map_err(std::io::Error::other)?.unwrap_or_default();
    shared_history::identity(home, thread, &history).map_err(std::io::Error::other)
}

pub fn publish(
    home: &Path, thread: &str, items: &[RolloutItem], identity: &SharedIdentity,
) -> std::io::Result<Vec<RolloutItem>> {
    if std::env::var_os("AXHUB_MODE").is_none() {
        return Ok(items.to_vec());
    }
    let values = items.iter().map(serde_json::to_value)
        .collect::<Result<Vec<_>, _>>().map_err(std::io::Error::other)?;
    shared_history::publish(home, thread, &values, identity)
        .map_err(std::io::Error::other)?.into_iter()
        .map(|value| serde_json::from_value(value).map_err(std::io::Error::other)).collect()
}

pub fn restore(home: &Path, thread: &str, items: &[RolloutItem]) -> std::io::Result<Vec<RolloutItem>> {
    if std::env::var_os("AXHUB_MODE").is_none() {
        return Ok(items.to_vec());
    }
    items.iter().map(|item| {
        let value = serde_json::to_value(item).map_err(std::io::Error::other)?;
        let value = shared_history::restore(home, thread, &value).map_err(std::io::Error::other)?;
        serde_json::from_value(value).map_err(std::io::Error::other)
    }).collect()
}

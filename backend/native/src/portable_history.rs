//! Lossless, local-only recovery for protocol-specific encrypted context.
//! These files contain transcript items, never runtime routes or auth headers.
use crate::{NativeProtocol, Route};
use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
};

const MAX_CHECKPOINT_BYTES: u64 = 128 * 1024 * 1024;

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Checkpoint {
    version: u32,
    origin: String,
    input: Vec<Value>,
    output: Vec<Value>,
}

pub fn is_compaction(item: &Value) -> bool {
    item["type"] == "compaction"
}

fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn origin(route: &Route) -> String {
    // Credential identity participates only in an irreversible digest. Neither
    // it nor user-supplied header values are serialized in a checkpoint.
    digest(
        &serde_json::to_vec(&(
            &route.provider.id,
            route.provider.base_url.trim_end_matches('/'),
            &route.model.model,
            &route.api_key,
            &route.provider.headers,
        ))
        .expect("serializable route identity"),
    )
}

fn cipher(item: &Value) -> Result<&str> {
    item["encrypted_content"]
        .as_str()
        .filter(|s| !s.is_empty())
        .context("Compacted context has no encrypted checkpoint")
}

fn checkpoint_path(home: &Path, item: &Value) -> Result<PathBuf> {
    // The server cannot choose a filesystem path.
    Ok(home
        .join("axhub")
        .join("compactions")
        .join(format!("{}.json", digest(cipher(item)?.as_bytes()))))
}

fn comparable(item: &Value) -> Value {
    let mut item = item.clone();
    if let Some(object) = item.as_object_mut() {
        object.remove("id");
        object.remove("internal_chat_message_metadata_passthrough");
    }
    item
}

fn load(path: &Path, marker: &Value) -> Result<Option<Checkpoint>> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => bail!("Cannot read the local compaction recovery checkpoint"),
    };
    if !metadata.is_file() || metadata.len() > MAX_CHECKPOINT_BYTES {
        bail!("Invalid local compaction recovery checkpoint");
    }
    let checkpoint: Checkpoint = serde_json::from_reader(
        fs::File::open(path).context("Cannot open the compaction recovery checkpoint")?,
    )
    .context("Invalid local compaction recovery data")?;
    if checkpoint.version != 1
        || checkpoint.origin.len() != 64
        || checkpoint.input.iter().any(is_compaction)
        || checkpoint
            .output
            .iter()
            .filter(|i| is_compaction(i))
            .count()
            != 1
        || !checkpoint
            .output
            .iter()
            .any(|i| is_compaction(i) && cipher(i).ok() == cipher(marker).ok())
    {
        bail!("Local compaction recovery checkpoint does not match its context");
    }
    Ok(Some(checkpoint))
}

/// Resolve every opaque window before handing history to another provider.
/// Missing imported checkpoints may continue through Responses unchanged, but
/// are never silently dropped by a different protocol.
pub fn for_route(home: &Path, route: &Route, input: &[Value]) -> Result<Vec<Value>> {
    restore(home, route, input, false)
}

fn restore(
    home: &Path,
    route: &Route,
    input: &[Value],
    force_portable: bool,
) -> Result<Vec<Value>> {
    let mut history = input.to_vec();
    let mut cursor = 0;
    while cursor < history.len() {
        if !is_compaction(&history[cursor]) {
            cursor += 1;
            continue;
        }
        let checkpoint = load(&checkpoint_path(home, &history[cursor])?, &history[cursor])?;
        let can_replay = !force_portable && route.provider.protocol == NativeProtocol::Responses;
        let Some(checkpoint) = checkpoint else {
            if can_replay {
                cursor += 1;
                continue;
            }
            bail!(
                "This encrypted context has no AXHub recovery checkpoint; continue with its original Responses provider or restore its uncompressed history"
            );
        };
        if can_replay && checkpoint.origin == origin(route) {
            cursor += 1;
            continue;
        }
        let marker = checkpoint.output.iter().position(is_compaction).unwrap();
        let mut matched = BTreeSet::from([cursor]);
        let mut before = cursor;
        // Matching relative to the unique cipher (not the first equal message)
        // preserves repeated user text and does not consume later turns.
        for expected in checkpoint.output[..marker].iter().rev() {
            let position = history[..before]
                .iter()
                .rposition(|item| comparable(item) == comparable(expected))
                .context("Compacted history was changed; recovery would be incomplete")?;
            matched.insert(position);
            before = position;
        }
        let mut after = cursor + 1;
        for expected in &checkpoint.output[marker + 1..] {
            let offset = history[after..]
                .iter()
                .position(|item| comparable(item) == comparable(expected))
                .context("Compacted history was changed; recovery would be incomplete")?;
            after += offset;
            matched.insert(after);
            after += 1;
        }
        // Keep newly assembled canonical context, then the original window,
        // then every later turn. Remove exactly the returned output items.
        let mut replacement: Vec<Value> = history[..after]
            .iter()
            .enumerate()
            .filter(|(i, _)| !matched.contains(i))
            .map(|(_, item)| item.clone())
            .collect();
        replacement.extend(checkpoint.input);
        cursor = replacement.len();
        replacement.extend_from_slice(&history[after..]);
        history = replacement;
    }
    Ok(history)
}

/// Persist the recovery file before installing the compacted active history.
/// Atomic no-clobber publication rejects providers reusing a cipher for two
/// different windows; interrupted writes cannot expose partial JSON.
pub fn save(home: &Path, route: &Route, input: &[Value], output: &[Value]) -> Result<()> {
    let markers = output
        .iter()
        .filter(|i| is_compaction(i))
        .collect::<Vec<_>>();
    if markers.len() != 1 {
        bail!("Cannot checkpoint an ambiguous compacted window");
    }
    let path = checkpoint_path(home, markers[0])?;
    let checkpoint = Checkpoint {
        version: 1,
        origin: origin(route),
        input: restore(home, route, input, true)?,
        output: output.to_vec(),
    };
    let data = serde_json::to_vec(&checkpoint)?;
    if data.len() as u64 > MAX_CHECKPOINT_BYTES {
        bail!("Local compaction recovery checkpoint exceeds the size limit");
    }
    if let Some(existing) = load(&path, markers[0])? {
        if existing != checkpoint {
            bail!("Provider reused a compaction checkpoint for different context");
        }
        return Ok(());
    }
    let directory = path.parent().context("Missing checkpoint directory")?;
    fs::create_dir_all(directory).context("Cannot create compaction recovery storage")?;
    let temporary = directory.join(format!(".{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| -> Result<()> {
        let mut options = OpenOptions::new();
        options.create_new(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options
            .open(&temporary)
            .context("Cannot create the compaction recovery checkpoint")?;
        file.write_all(&data)
            .context("Cannot write the compaction recovery checkpoint")?;
        file.sync_all()
            .context("Cannot flush the compaction recovery checkpoint")?;
        drop(file);
        match fs::hard_link(&temporary, &path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                if load(&path, markers[0])? == Some(checkpoint) {
                    Ok(())
                } else {
                    bail!("Concurrent compaction checkpoint conflicts with this context")
                }
            }
            Err(_) => bail!("Cannot atomically publish the compaction recovery checkpoint"),
        }
    })();
    let _ = fs::remove_file(&temporary);
    result
}

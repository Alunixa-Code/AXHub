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
    integrity: String,
}

#[derive(Serialize)]
struct CheckpointContents<'a> {
    version: u32,
    origin: &'a str,
    input: &'a [Value],
    output: &'a [Value],
}

fn checkpoint_integrity(checkpoint: &Checkpoint) -> String {
    digest(
        &serde_json::to_vec(&CheckpointContents {
            version: checkpoint.version,
            origin: &checkpoint.origin,
            input: &checkpoint.input,
            output: &checkpoint.output,
        })
        .expect("serializable recovery checkpoint"),
    )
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

fn same_item(left: &Value, right: &Value) -> bool {
    let (Some(left), Some(right)) = (left.as_object(), right.as_object()) else {
        return left == right;
    };
    let retained = |key: &&String| {
        !matches!(
            key.as_str(),
            "id" | "internal_chat_message_metadata_passthrough"
        )
    };
    left.keys().filter(retained).count() == right.keys().filter(retained).count()
        && left
            .iter()
            .filter(|(key, _)| retained(key))
            .all(|(key, value)| right.get(key) == Some(value))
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
        || checkpoint_integrity(&checkpoint) != checkpoint.integrity
        || checkpoint.input.iter().any(is_compaction)
        || checkpoint
            .output
            .iter()
            .filter(|i| is_compaction(i))
            .count()
            == 0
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
    restore(home, route, input, false, false)
}

/// Expand only locally owned checkpoints for official clients. Imported native
/// OpenAI checkpoints retain their original ciphertext and ownership.
pub fn for_shared_history(home: &Path, input: &[Value]) -> Result<Vec<Value>> {
    restore(
        home,
        &Route {
            provider: Default::default(),
            model: Default::default(),
            api_key: String::new(),
            instructions: String::new(),
        },
        input,
        true,
        true,
    )
}

fn restore(
    home: &Path,
    route: &Route,
    input: &[Value],
    force_portable: bool,
    allow_imported: bool,
) -> Result<Vec<Value>> {
    let mut history = input.to_vec();
    let mut cursor = history.len();
    while cursor > 0 {
        cursor -= 1;
        if !is_compaction(&history[cursor]) {
            continue;
        }
        let checkpoint = load(&checkpoint_path(home, &history[cursor])?, &history[cursor])?;
        let can_replay = !force_portable && route.provider.protocol == NativeProtocol::Responses;
        let Some(checkpoint) = checkpoint else {
            if can_replay || allow_imported {
                continue;
            }
            bail!(
                "This encrypted context has no AXHub recovery checkpoint; continue with its original Responses provider or restore its uncompressed history"
            );
        };
        if can_replay && checkpoint.origin == origin(route) {
            continue;
        }
        let marker = checkpoint
            .output
            .iter()
            .position(|item| is_compaction(item) && same_item(item, &history[cursor]))
            .context("Compaction recovery marker does not match its output window")?;
        let mut matched = BTreeSet::from([cursor]);
        let mut before = cursor;
        // Matching relative to the unique cipher (not the first equal message)
        // preserves repeated user text and does not consume later turns.
        for expected in checkpoint.output[..marker].iter().rev() {
            let position = history[..before]
                .iter()
                .rposition(|item| same_item(item, expected))
                .context("Compacted history was changed; recovery would be incomplete")?;
            matched.insert(position);
            before = position;
        }
        let mut after = cursor + 1;
        for expected in &checkpoint.output[marker + 1..] {
            let offset = history[after..]
                .iter()
                .position(|item| same_item(item, expected))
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
        replacement.extend_from_slice(&history[after..]);
        history = replacement;
        // A later window may retain older opaque items. Expand that complete
        // window first, before an older checkpoint can consume part of it.
        cursor = history.len();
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
    if markers.is_empty() {
        bail!("Cannot checkpoint an empty compacted window");
    }
    let mut seen = BTreeSet::new();
    for marker in &markers {
        if !seen.insert(cipher(marker)?) {
            bail!("Provider returned duplicate encrypted checkpoints");
        }
    }
    let mut checkpoint = Checkpoint {
        version: 1,
        origin: origin(route),
        input: restore(home, route, input, true, false)?,
        output: output.to_vec(),
        integrity: String::new(),
    };
    checkpoint.integrity = checkpoint_integrity(&checkpoint);
    let data = serde_json::to_vec(&checkpoint)?;
    if data.len() as u64 > MAX_CHECKPOINT_BYTES {
        bail!("Local compaction recovery checkpoint exceeds the size limit");
    }
    let mut pending = Vec::new();
    for marker in markers {
        let path = checkpoint_path(home, marker)?;
        if let Some(existing) = load(&path, marker)?
            && existing != checkpoint
        {
            // The API may preserve an existing encrypted item while appending
            // a new one. Its immutable old recovery file remains valid; the
            // new item's file represents the entire replacement window.
            if existing.origin == checkpoint.origin
                && input
                    .iter()
                    .any(|item| is_compaction(item) && cipher(item).ok() == cipher(marker).ok())
            {
                continue;
            }
            bail!("Provider reused a compaction checkpoint for different context");
        }
        pending.push((path, marker));
    }
    if pending.is_empty() {
        bail!("Provider did not return a checkpoint for the complete new context");
    }
    for (path, marker) in pending {
        publish(&path, marker, &checkpoint, &data)?;
    }
    Ok(())
}

fn publish(path: &Path, marker: &Value, checkpoint: &Checkpoint, data: &[u8]) -> Result<()> {
    if let Some(existing) = load(path, marker)? {
        if existing != *checkpoint {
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
        file.write_all(data)
            .context("Cannot write the compaction recovery checkpoint")?;
        file.sync_all()
            .context("Cannot flush the compaction recovery checkpoint")?;
        drop(file);
        match fs::hard_link(&temporary, path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                if load(path, marker)?.as_ref() == Some(checkpoint) {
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

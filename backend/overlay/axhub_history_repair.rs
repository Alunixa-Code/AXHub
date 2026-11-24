//! Explicit, journaled repair of legacy AXHub metadata. Never edits conversation text.
use anyhow::{Context, Result, bail};
use axhub_native::shared_history::{self as shared, SharedIdentity};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{Connection, Row};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File, OpenOptions},
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
};

#[derive(Default, Serialize)]
pub struct RepairReport {
    pub files_scanned: usize,
    pub files_repaired: usize,
    pub database_rows_repaired: u64,
    pub busy: usize,
    pub parse_errors: usize,
}

struct Record {
    start: u64,
    end: u64,
    raw: Vec<u8>,
    original: Value,
    shared: Value,
}
struct Rollout {
    path: PathBuf,
    thread: String,
    rollout: String,
    identity: SharedIdentity,
    records: Vec<Record>,
    contaminated: bool,
}
#[derive(Clone, Serialize, Deserialize)]
struct JournalEntry {
    path: PathBuf,
    backup: PathBuf,
    replacement: PathBuf,
    before: String,
    after: String,
}
#[derive(Clone, Serialize, Deserialize)]
struct Journal {
    entries: Vec<JournalEntry>,
    threads: BTreeMap<String, SharedIdentity>,
    #[serde(default)]
    projections_repaired: bool,
}

fn digest_file(path: &Path) -> Result<String> {
    let mut hash = Sha256::new();
    let mut file = File::open(path)?;
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 { break; }
        hash.update(&buffer[..count]);
    }
    Ok(format!("{:x}", hash.finalize()))
}

fn reader(path: &Path) -> Result<Box<dyn Read>> {
    let file = File::open(path)?;
    if path.extension().is_some_and(|extension| extension == "zst") {
        Ok(Box::new(zstd::stream::read::Decoder::new(file)?))
    } else { Ok(Box::new(file)) }
}

fn collect(directory: &Path, files: &mut Vec<PathBuf>) -> Result<()> {
    if !directory.is_dir() { return Ok(()); }
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        if kind.is_symlink() { continue; }
        if kind.is_dir() { collect(&entry.path(), files)?; }
        else if kind.is_file() && (entry.path().extension().is_some_and(|e| e == "jsonl")
            || entry.file_name().to_string_lossy().ends_with(".jsonl.zst"))
        { files.push(entry.path()); }
    }
    Ok(())
}

fn inspect(home: &Path, path: PathBuf, report: &mut RepairReport) -> Result<Option<Rollout>> {
    let mut input = BufReader::new(reader(&path)?);
    let mut line = Vec::new();
    let mut offset = 0;
    let mut records = Vec::new();
    let mut metadata = Vec::new();
    let mut thread = String::new();
    let mut contaminated = false;
    loop {
        line.clear();
        let count = input.read_until(b'\n', &mut line)?;
        if count == 0 { break; }
        let start = offset; offset += count as u64;
        let text = String::from_utf8_lossy(&line);
        if !(text.contains("\"session_meta\"") || text.contains("\"turn_context\"")
            || text.contains("\"thread_settings_applied\"") || text.contains("\"session_configured\"")
            || text.contains("\"end_byte_offset\"") || text.contains("axhub-native:")
            || text.contains("\"compacted\""))
        { continue; }
        let value: Value = match serde_json::from_slice(&line) {
            Ok(value) => value,
            Err(_) => { report.parse_errors += 1; continue; }
        };
        if value["type"] == "session_meta" && thread.is_empty() {
            thread = value["payload"]["id"].as_str().unwrap_or_default().to_owned();
        }
        contaminated |= shared::polluted(&value);
        if shared::metadata(&value).is_some() { metadata.push(value.clone()); }
        records.push(Record { start, end: offset, raw: line.clone(), original: value.clone(), shared: value });
    }
    if thread.is_empty() { return Ok(None); }
    // Fork history may contain source headers; only canonical metadata owns this identity.
    let identity = if contaminated {
        shared::identity(home, &thread, &metadata)?
    } else { shared::identity_from_items(home, &metadata) };
    let rollout = shared::rollout_id(&path).unwrap_or_else(|| thread.clone());
    Ok(Some(Rollout { path, thread, rollout, identity, records, contaminated }))
}

type Offsets = BTreeMap<String, Vec<(u64, i64)>>;
fn rebase(value: &mut Value, maps: &Offsets) {
    if let Some(object) = value.as_object_mut() {
        if let (Some(thread), Some(end)) = (
            object.get("thread_id").and_then(Value::as_str),
            object.get("end_byte_offset").and_then(Value::as_u64),
        ) && let Some(changes) = maps.get(thread)
            && let Some((_, delta)) = changes.iter().rev().find(|(old, _)| *old <= end)
        {
            object.insert("end_byte_offset".to_owned(), json!((end as i64 + delta) as u64));
        }
        for nested in object.values_mut() { rebase(nested, maps); }
    } else if let Some(array) = value.as_array_mut() {
        for nested in array { rebase(nested, maps); }
    }
}

fn line_bytes(record: &Record, maps: &Offsets) -> Result<Vec<u8>> {
    let mut value = record.shared.clone();
    rebase(&mut value, maps);
    if value == record.original { return Ok(record.raw.clone()); }
    let mut bytes = serde_json::to_vec(&value)?;
    // Preserve as many decoded byte boundaries as possible for referenced history.
    if bytes.len() + 1 < record.raw.len() { bytes.resize(record.raw.len() - 1, b' '); }
    bytes.push(b'\n');
    Ok(bytes)
}

fn offsets(rollouts: &[Rollout], maps: &Offsets) -> Result<Offsets> {
    let mut output = BTreeMap::new();
    for rollout in rollouts {
        let mut delta = 0i64;
        let mut changes = Vec::new();
        for record in &rollout.records {
            let bytes = line_bytes(record, maps)?;
            delta += bytes.len() as i64 - record.raw.len() as i64;
            if delta != changes.last().map_or(0, |(_, value)| *value) { changes.push((record.end, delta)); }
        }
        if !changes.is_empty() { output.insert(rollout.rollout.clone(), changes); }
    }
    Ok(output)
}

fn write_replacement(rollout: &Rollout, target: &Path, maps: &Offsets) -> Result<()> {
    let file = OpenOptions::new().write(true).create_new(true).open(target)?;
    let compressed = rollout.path.extension().is_some_and(|e| e == "zst");
    if compressed {
        let mut encoder = zstd::stream::write::Encoder::new(file, 3)?;
        write_contents(rollout, &mut encoder, maps)?;
        encoder.finish()?.sync_all()?;
    } else {
        let mut file = file;
        write_contents(rollout, &mut file, maps)?;
        file.sync_all()?;
    }
    Ok(())
}

fn write_contents(rollout: &Rollout, out: &mut dyn Write, maps: &Offsets) -> Result<()> {
    let mut input = reader(&rollout.path)?;
    let mut consumed = 0;
    for record in &rollout.records {
        let mut prefix = (&mut input).take(record.start - consumed);
        std::io::copy(&mut prefix, &mut *out)?;
        let mut original = vec![0; record.raw.len()];
        input.read_exact(&mut original)?;
        if original != record.raw { bail!("History changed during repair preparation"); }
        out.write_all(&line_bytes(record, maps)?)?;
        consumed = record.end;
    }
    std::io::copy(&mut input, &mut *out)?;
    out.flush()?;
    Ok(())
}

fn acquire(home: &Path, threads: impl Iterator<Item = String>) -> Result<Option<Vec<File>>> {
    let directory = home.join("thread-writer-locks");
    fs::create_dir_all(&directory)?;
    let open = |name: String| OpenOptions::new().read(true).write(true).create(true).truncate(false).open(directory.join(name));
    let coordination = open(".coordination.lock".to_owned())?;
    match coordination.try_lock() {
        Ok(()) => {}
        Err(fs::TryLockError::WouldBlock) => return Ok(None),
        Err(fs::TryLockError::Error(error)) => return Err(error.into()),
    }
    let mut locks = vec![coordination];
    for thread in threads.collect::<BTreeSet<_>>() {
        shared::state_path(home, &thread)?;
        let file = open(format!("{thread}.lock"))?;
        match file.try_lock() {
            Ok(()) => locks.push(file),
            Err(fs::TryLockError::WouldBlock) => return Ok(None),
            Err(fs::TryLockError::Error(error)) => return Err(error.into()),
        }
    }
    Ok(Some(locks))
}

async fn repair_databases(home: &Path, identities: &BTreeMap<String, SharedIdentity>, locks_held: bool) -> Result<u64> {
    let mut changed = 0;
    for entry in fs::read_dir(home)? {
        let file = entry?.path();
        let name = file.file_name().unwrap_or_default().to_string_lossy();
        if !name.starts_with("state_") || !name.ends_with(".sqlite") { continue; }
        let options = sqlx::sqlite::SqliteConnectOptions::new().filename(&file)
            .create_if_missing(false).busy_timeout(std::time::Duration::from_secs(2));
        let mut db = sqlx::SqliteConnection::connect_with(&options).await?;
        let table: i64 = sqlx::query_scalar("SELECT count(*) FROM sqlite_master WHERE type='table' AND name='threads'").fetch_one(&mut db).await?;
        if table == 0 { continue; }
        let rows = sqlx::query("SELECT id, model_provider FROM threads WHERE model_provider='axhub'").fetch_all(&mut db).await?;
        for row in rows {
            let thread: String = row.try_get("id")?;
            let _locks = if locks_held && identities.contains_key(&thread) { None } else {
                match acquire(home, std::iter::once(thread.clone()))? {
                    Some(locks) => Some(locks),
                    None => continue,
                }
            };
            let identity = match identities.get(&thread) {
                Some(value) => value.clone(),
                None => shared::identity(home, &thread, &[])?,
            };
            let columns = sqlx::query("PRAGMA table_info(threads)").fetch_all(&mut db).await?;
            let has_model = columns.iter().any(|row| row.get::<String, _>("name") == "model");
            let has_effort = columns.iter().any(|row| row.get::<String, _>("name") == "reasoning_effort");
            let mut query = sqlx::QueryBuilder::<sqlx::Sqlite>::new("UPDATE threads SET model_provider=");
            query.push_bind(&identity.model_provider);
            if has_model { query.push(", model=").push_bind(&identity.model); }
            if has_effort { query.push(", reasoning_effort=").push_bind(&identity.reasoning_effort); }
            query.push(" WHERE id=").push_bind(&thread).push(" AND model_provider='axhub'");
            changed += query.build().execute(&mut db).await?.rows_affected();
        }
        db.close().await?;
    }
    Ok(changed)
}

async fn invalidate_projections(home: &Path, journal: &Journal) -> Result<()> {
    // Projections contain decoded byte offsets and serialized settings; rebuild only affected rows.
    let projection = home.join("thread_history_1.sqlite");
    if projection.is_file() && !journal.entries.is_empty() {
        let mut projection_ids: BTreeSet<String> = journal.threads.keys().cloned().collect();
        for entry in &journal.entries {
            if let Some(rollout) = shared::rollout_id(&entry.path) {
                projection_ids.insert(rollout);
            }
        }
        let options = sqlx::sqlite::SqliteConnectOptions::new().filename(&projection).create_if_missing(false)
            .busy_timeout(std::time::Duration::from_secs(2));
        let mut db = sqlx::SqliteConnection::connect_with(&options).await?;
        let tables: Vec<String> = sqlx::query_scalar("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'thread_%'")
            .fetch_all(&mut db).await?;
        let mut transaction = db.begin().await?;
        for table in tables {
            let query = match table.as_str() {
                "thread_turns" => "DELETE FROM thread_turns WHERE thread_id=?",
                "thread_items" => "DELETE FROM thread_items WHERE thread_id=?",
                "thread_realtime_items" => "DELETE FROM thread_realtime_items WHERE thread_id=?",
                "thread_history_projection_state" => "DELETE FROM thread_history_projection_state WHERE thread_id=?",
                _ => continue,
            };
            for id in &projection_ids {
                sqlx::query(query).bind(id).execute(&mut *transaction).await?;
            }
        }
        transaction.commit().await?;
        db.close().await?;
    }
    Ok(())
}

async fn repair_completed_projections(home: &Path, directory: &Path, report: &mut RepairReport) -> Result<()> {
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if !entry.file_type()?.is_file() || !name.starts_with("completed-") || !name.ends_with(".json") { continue; }
        let mut journal: Journal = serde_json::from_slice(&fs::read(entry.path())?)?;
        if journal.projections_repaired { continue; }
        let Some(_locks) = acquire(home, journal.threads.keys().cloned())? else {
            report.busy += journal.threads.len(); continue;
        };
        invalidate_projections(home, &journal).await?;
        journal.projections_repaired = true;
        shared::atomic_private(&entry.path(), &serde_json::to_vec(&journal)?)?;
    }
    Ok(())
}

async fn apply(home: &Path, directory: &Path, journal: &Journal, report: &mut RepairReport) -> Result<()> {
    let Some(_locks) = acquire(home, journal.threads.keys().cloned())? else {
        report.busy += journal.threads.len(); return Ok(());
    };
    // A prepared journal can be rolled forward after interruption, but never over live changes.
    for item in &journal.entries {
        let hash = digest_file(&item.path)?;
        if hash != item.before && hash != item.after {
            bail!("History changed after repair preparation; preserved backup and journal");
        }
    }
    for item in &journal.entries {
        if digest_file(&item.path)? == item.after { continue; }
        let bytes = fs::read(&item.replacement)?;
        shared::atomic_private(&item.path, &bytes)?;
        report.files_repaired += 1;
    }
    report.database_rows_repaired += repair_databases(home, &journal.threads, true).await?;
    invalidate_projections(home, journal).await?;
    let mut completed = journal.clone();
    completed.projections_repaired = true;
    shared::atomic_private(&directory.join("journal.json"), &serde_json::to_vec(&completed)?)?;
    fs::rename(directory.join("journal.json"), directory.join(format!("completed-{}.json", uuid::Uuid::new_v4())))?;
    Ok(())
}

pub async fn repair(home: &Path) -> Result<RepairReport> {
    fs::create_dir_all(home)?;
    let directory = home.join("axhub").join("history-repair");
    fs::create_dir_all(&directory)?;
    let lock = OpenOptions::new().read(true).write(true).create(true).truncate(false).open(directory.join("repair.lock"))?;
    if lock.try_lock().is_err() { return Ok(RepairReport { busy: 1, ..Default::default() }); }
    let mut report = RepairReport::default();
    let journal_file = directory.join("journal.json");
    if journal_file.is_file() {
        let journal: Journal = serde_json::from_slice(&fs::read(&journal_file)?)?;
        let hashes = journal.entries.iter().map(|entry| digest_file(&entry.path)).collect::<Result<Vec<_>>>()?;
        let stale = journal.entries.iter().zip(&hashes).any(|(entry, hash)| *hash != entry.before && *hash != entry.after);
        let partially_applied = journal.entries.iter().zip(&hashes).any(|(entry, hash)| *hash == entry.after);
        if stale && !partially_applied {
            fs::rename(&journal_file, directory.join(format!("superseded-{}.json", uuid::Uuid::new_v4())))?;
        } else {
            apply(home, &directory, &journal, &mut report).await?;
            if report.busy != 0 { return Ok(report); }
        }
    }
    repair_completed_projections(home, &directory, &mut report).await?;
    let mut files = Vec::new();
    collect(&home.join("sessions"), &mut files)?;
    collect(&home.join("archived_sessions"), &mut files)?;
    let mut rollouts = Vec::new();
    for path in files {
        report.files_scanned += 1;
        if let Some(rollout) = inspect(home, path, &mut report)? { rollouts.push(rollout); }
    }
    let mut identities = BTreeMap::new();
    for rollout in &mut rollouts {
        if !rollout.contaminated { continue; }
        identities.insert(rollout.thread.clone(), rollout.identity.clone());
        let mut owned = false;
        for record in &mut rollout.records {
            owned |= shared::polluted(&record.original);
            // Only metadata after AXHub took ownership changes; ordinary message bytes stay intact.
            if shared::polluted(&record.original) || (owned && (
                record.original["type"] == "turn_context"
                || record.original["type"] == "compacted" || record.original["type"] == "response_item"))
            {
                let parsed = crate::parse_rollout_line_bytes(&record.raw)
                    .context("Affected history item failed the official rollout decoder")?;
                let runtime = serde_json::to_value(parsed.item)?;
                shared::publish(home, &rollout.thread, &[runtime], &rollout.identity)?;
                // Keep unknown extension fields on disk; typed snapshots are only private lookup keys.
                shared::sanitize(home, &mut record.shared, &rollout.identity)?;
            }
        }
    }
    let mut maps = Offsets::new();
    let mut stable = false;
    for _ in 0..32 {
        let next = offsets(&rollouts, &maps)?;
        if next == maps { stable = true; break; }
        maps = next;
    }
    if !stable { bail!("History reference offsets did not converge; no shared files changed"); }
    let mut entries = Vec::new();
    for rollout in &rollouts {
        if !rollout.records.iter().any(|record| line_bytes(record, &maps).is_ok_and(|bytes| bytes != record.raw)) { continue; }
        identities.entry(rollout.thread.clone()).or_insert_with(|| rollout.identity.clone());
        let key = uuid::Uuid::new_v4().to_string();
        let backup = directory.join(format!("{key}.backup"));
        let replacement = directory.join(format!("{key}.replacement"));
        let before = digest_file(&rollout.path)?;
        fs::copy(&rollout.path, &backup)?;
        write_replacement(rollout, &replacement, &maps)?;
        if digest_file(&rollout.path)? != before || digest_file(&backup)? != before { bail!("History changed while preparing repair"); }
        entries.push(JournalEntry { path: rollout.path.clone(), backup, replacement: replacement.clone(), before, after: digest_file(&replacement)? });
    }
    if entries.is_empty() {
        report.database_rows_repaired += repair_databases(home, &identities, false).await?;
    } else {
        let journal = Journal { entries, threads: identities, projections_repaired: false };
        shared::atomic_private(&journal_file, &serde_json::to_vec(&journal)?)?;
        let busy_before = report.busy;
        apply(home, &directory, &journal, &mut report).await?;
        if report.busy > busy_before {
            // Nothing from this fresh plan was published. Keep its backups but rescan on retry.
            fs::rename(&journal_file, directory.join(format!("deferred-{}.json", uuid::Uuid::new_v4())))?;
        }
    }
    Ok(report)
}

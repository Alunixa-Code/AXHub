use crate::config::{self, ImageGenerationConfig};
use anyhow::{Context, Result, bail};
use base64::Engine;
use regex::RegexBuilder;
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::Duration,
};

static EDIT_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
const MAX_READ: u64 = 8 * 1024 * 1024;
const MAX_IMAGE_BYTES: u64 = 32 * 1024 * 1024;
const MAX_VIDEO_BYTES: usize = 64 * 1024 * 1024;
fn media_poll_interval() -> Duration {
    if cfg!(test) {
        Duration::from_millis(1)
    } else {
        Duration::from_secs(4)
    }
}

fn string<'a>(args: &'a Value, key: &str) -> Result<&'a str> {
    args.get(key)
        .and_then(Value::as_str)
        .with_context(|| format!("Missing string field: {key}"))
}

fn path(cwd: &Path, args: &Value, key: &str) -> Result<PathBuf> {
    let raw = string(args, key)?;
    if raw.contains('\0') {
        bail!("Invalid path");
    }
    let p = PathBuf::from(raw);
    Ok(if p.is_absolute() { p } else { cwd.join(p) })
}

fn workspace_path(cwd: &Path, raw: &str) -> Result<PathBuf> {
    if raw.contains('\0') {
        bail!("Invalid path");
    }
    let root = cwd
        .canonicalize()
        .context("Workspace directory is unavailable")?;
    let requested = PathBuf::from(raw);
    let candidate = if requested.is_absolute() {
        requested
    } else {
        root.join(requested)
    };
    let resolved = candidate
        .canonicalize()
        .context("Workspace path does not exist")?;
    if !resolved.starts_with(&root) {
        bail!("Path must remain inside the workspace");
    }
    Ok(resolved)
}

fn source_text(value: &Value) -> Result<String> {
    match value {
        Value::String(source) => Ok(source.clone()),
        Value::Array(lines) => {
            let mut source = String::new();
            for line in lines {
                source.push_str(
                    line.as_str()
                        .context("Notebook cell source must contain strings")?,
                );
            }
            Ok(source)
        }
        _ => bail!("Notebook cell source must be a string or string array"),
    }
}

fn replace_notebook_source(previous: &Value, source: &str) -> Value {
    if previous.is_array() {
        json!(source.split_inclusive('\n').collect::<Vec<_>>())
    } else {
        json!(source)
    }
}

fn notebook_cells(notebook: &Value) -> Result<&Vec<Value>> {
    if notebook["nbformat"].as_u64() != Some(4) {
        bail!("Only Jupyter notebook format 4 is supported");
    }
    notebook
        .get("cells")
        .and_then(Value::as_array)
        .context("Notebook must contain a cells array")
}

fn cell_selector(cells: &[Value], args: &Value, required: bool) -> Result<Option<usize>> {
    let id = args["cell_id"].as_str().unwrap_or_default();
    let index = args["cell_index"].as_u64();
    if !id.is_empty() && index.is_some() {
        bail!("Provide cell_id or cell_index, not both");
    }
    let found = if !id.is_empty() {
        let matches: Vec<_> = cells
            .iter()
            .enumerate()
            .filter(|(_, cell)| cell["id"].as_str() == Some(id))
            .map(|(index, _)| index)
            .collect();
        match matches.as_slice() {
            [] => None,
            [index] => Some(*index),
            _ => bail!("Notebook contains duplicate cell IDs"),
        }
    } else if let Some(index) = index {
        let index = usize::try_from(index).context("Notebook cell index is too large")?;
        if index < cells.len() {
            Some(index)
        } else {
            None
        }
    } else {
        None
    };
    if (required || !id.is_empty() || index.is_some()) && found.is_none() {
        bail!("Provide a valid cell_id or cell_index");
    }
    Ok(found)
}

fn sync_execute_extra(name: &str, args: &Value, cwd: &Path) -> Result<Value> {
    match name {
        "LS" => {
            let raw_path = args["path"].as_str().unwrap_or(".");
            let root = workspace_path(cwd, raw_path)?;
            if !root.is_dir() {
                bail!("LS path must be a directory");
            }
            let recursive = args["recursive"].as_bool().unwrap_or(false);
            let max_depth = args["max_depth"].as_u64().unwrap_or(8).clamp(1, 32) as usize;
            let limit = args["limit"].as_u64().unwrap_or(5000).clamp(1, 10000) as usize;
            let ignores = args["ignore"]
                .as_array()
                .cloned()
                .unwrap_or_default()
                .iter()
                .map(|pattern| {
                    let pattern = pattern
                        .as_str()
                        .context("ignore patterns must be strings")?;
                    if pattern.len() > 256 || pattern.contains('\0') {
                        bail!("Invalid ignore pattern");
                    }
                    glob::Pattern::new(pattern).context("Invalid ignore glob pattern")
                })
                .collect::<Result<Vec<_>>>()?;
            let cwd_root = cwd
                .canonicalize()
                .context("Workspace directory is unavailable")?;
            let relative_root = root.strip_prefix(&cwd_root).unwrap_or(Path::new(""));
            let defaults = [".git", "node_modules", "target", ".venv"];
            let is_ignored = |relative: &Path, basename: &str| {
                defaults.contains(&basename)
                    || ignores
                        .iter()
                        .any(|pattern| pattern.matches(basename) || pattern.matches_path(relative))
            };
            let mut entries = Vec::new();
            let mut queue = vec![(root.clone(), relative_root.to_path_buf(), 0usize)];
            let mut truncated = false;
            while let Some((directory, relative, depth)) = queue.pop() {
                let mut children = std::fs::read_dir(&directory)
                    .with_context(|| format!("Could not list {}", directory.display()))?
                    .collect::<std::io::Result<Vec<_>>>()?;
                children.sort_by_key(|entry| entry.file_name());
                let mut subdirectories = Vec::new();
                for child in children {
                    let file_type = child.file_type()?;
                    if file_type.is_symlink() {
                        continue;
                    }
                    let basename = child.file_name().to_string_lossy().into_owned();
                    let child_relative = relative.join(&basename);
                    if is_ignored(&child_relative, &basename) {
                        continue;
                    }
                    if entries.len() >= limit {
                        truncated = true;
                        break;
                    }
                    let metadata = child.metadata()?;
                    let is_directory = file_type.is_dir();
                    entries.push(json!({
                        "path":child_relative.to_string_lossy().replace('\\',"/"),
                        "type":if is_directory{"directory"}else{"file"},
                        "size":if is_directory{None}else{Some(metadata.len())},
                    }));
                    if recursive && is_directory && depth < max_depth {
                        subdirectories.push((child.path(), child_relative, depth + 1));
                    }
                }
                if truncated {
                    break;
                }
                for child in subdirectories.into_iter().rev() {
                    queue.push(child);
                }
            }
            Ok(json!({"path":root,"entries":entries,"truncated":truncated}))
        }
        "NotebookRead" => {
            let file = workspace_path(cwd, string(args, "notebook_path")?)?;
            if file.extension().and_then(|extension| extension.to_str()) != Some("ipynb") {
                bail!("NotebookRead expects a .ipynb file");
            }
            let source = read_text(&file)?;
            let notebook: Value = serde_json::from_str(&source).context("Invalid notebook JSON")?;
            let cells = notebook_cells(&notebook)?;
            let selector = cell_selector(cells, args, false)?;
            let range = selector
                .map(|index| index..index + 1)
                .unwrap_or(0..cells.len().min(500));
            let truncated = selector.is_none() && cells.len() > 500;
            let result = range
                .map(|index| {
                    let cell = &cells[index];
                    Ok(json!({
                        "index":index,
                        "cell_id":cell["id"],
                        "cell_type":cell["cell_type"],
                        "source":source_text(&cell["source"])?
                    }))
                })
                .collect::<Result<Vec<_>>>()?;
            Ok(
                json!({"notebook_path":file,"nbformat":notebook["nbformat"],"cells":result,"truncated":truncated}),
            )
        }
        "NotebookEdit" => {
            let _guard = EDIT_LOCK
                .get_or_init(|| Mutex::new(()))
                .lock()
                .map_err(|_| anyhow::anyhow!("Edit lock poisoned"))?;
            let file = workspace_path(cwd, string(args, "notebook_path")?)?;
            if file.extension().and_then(|extension| extension.to_str()) != Some("ipynb") {
                bail!("NotebookEdit expects a .ipynb file");
            }
            let mode = args["edit_mode"].as_str().context("Missing edit_mode")?;
            if !matches!(mode, "replace" | "insert" | "delete") {
                bail!("edit_mode must be replace, insert, or delete");
            }
            let original = read_text(&file)?;
            let mut notebook: Value =
                serde_json::from_str(&original).context("Invalid notebook JSON")?;
            if notebook["nbformat"].as_u64() != Some(4) {
                bail!("Only Jupyter notebook format 4 is supported");
            }
            let cells = notebook
                .get_mut("cells")
                .and_then(Value::as_array_mut)
                .context("Notebook must contain a cells array")?;
            let cell_type = args["cell_type"].as_str().unwrap_or("code");
            if !matches!(cell_type, "code" | "markdown" | "raw") {
                bail!("cell_type must be code, markdown, or raw");
            }
            let result: Result<Value> = match mode {
                "replace" => {
                    let index = cell_selector(cells, args, true)?.unwrap();
                    let source = string(args, "new_source")?;
                    if source.len() as u64 > MAX_READ {
                        bail!("Notebook cell source exceeds the 8 MiB text limit");
                    }
                    let cell = &mut cells[index];
                    let previous_source = cell
                        .get("source")
                        .context("Notebook cell has no source field")?
                        .clone();
                    cell["source"] = replace_notebook_source(&previous_source, source);
                    if args.get("cell_type").is_some() && cell["cell_type"] != cell_type {
                        cell["cell_type"] = json!(cell_type);
                        let object = cell
                            .as_object_mut()
                            .context("Notebook cell must be an object")?;
                        if cell_type == "code" {
                            object.insert("execution_count".into(), Value::Null);
                            object.insert("outputs".into(), json!([]));
                        } else {
                            object.remove("execution_count");
                            object.remove("outputs");
                        }
                    } else if cell["cell_type"] == "code" {
                        let object = cell
                            .as_object_mut()
                            .context("Notebook cell must be an object")?;
                        object.insert("execution_count".into(), Value::Null);
                        object.insert("outputs".into(), json!([]));
                    }
                    let id = cell["id"].as_str().unwrap_or_default().to_owned();
                    Ok(
                        json!({"notebook_path":file,"edit_mode":mode,"cell_id":id,"cells":cells.len()}),
                    )
                }
                "insert" => {
                    let source = string(args, "new_source")?;
                    if source.len() as u64 > MAX_READ {
                        bail!("Notebook cell source exceeds the 8 MiB text limit");
                    }
                    let index = args["cell_index"]
                        .as_u64()
                        .map(usize::try_from)
                        .transpose()
                        .context("Notebook cell index is too large")?
                        .unwrap_or(cells.len());
                    if index > cells.len() {
                        bail!("Insertion cell_index must be from 0 to the cell count");
                    }
                    if !args["cell_id"].is_null() {
                        bail!("Insert uses cell_index, not cell_id");
                    }
                    let id = uuid::Uuid::new_v4().simple().to_string();
                    let source_lines = source.split_inclusive('\n').collect::<Vec<_>>();
                    let mut cell = json!({
                        "cell_type":cell_type,
                        "id":id,
                        "metadata":{},
                        "source":source_lines,
                    });
                    if cell_type == "code" {
                        cell["execution_count"] = Value::Null;
                        cell["outputs"] = json!([]);
                    }
                    cells.insert(index, cell);
                    Ok(
                        json!({"notebook_path":file,"edit_mode":mode,"cell_id":id,"cell_index":index,"cells":cells.len()}),
                    )
                }
                "delete" => {
                    if args.get("new_source").is_some() || args.get("cell_type").is_some() {
                        bail!("Delete does not accept new_source or cell_type");
                    }
                    let index = cell_selector(cells, args, true)?.unwrap();
                    let id = cells[index]["id"].as_str().unwrap_or_default().to_owned();
                    cells.remove(index);
                    Ok(
                        json!({"notebook_path":file,"edit_mode":mode,"cell_id":id,"cell_index":index,"cells":cells.len()}),
                    )
                }
                _ => unreachable!("edit_mode was validated"),
            };
            let result = result?;
            if read_text(&file)? != original {
                bail!("Notebook changed concurrently; edit not applied");
            }
            let serialized = serde_json::to_string_pretty(&notebook)? + "\n";
            if serialized.len() as u64 > MAX_READ {
                bail!("Edited notebook exceeds the 8 MiB text limit");
            }
            atomic_write(&file, &serialized)?;
            Ok(result)
        }
        _ => bail!("Unknown native tool: {name}"),
    }
}

pub fn replace_exact(content: &str, old: &str, new: &str, all: bool) -> Result<String> {
    if old.is_empty() {
        bail!("old_string must not be empty");
    }
    let count = content.matches(old).count();
    if count == 0 {
        bail!("old_string was not found; read the file before editing");
    }
    if count != 1 && !all {
        bail!("old_string matches {count} places; supply unique context or replace_all");
    }
    Ok(if all {
        content.replace(old, new)
    } else {
        content.replacen(old, new, 1)
    })
}

fn normalized_lines(text: &str) -> String {
    text.lines().map(str::trim).collect::<Vec<_>>().join("\n")
}

pub fn replace_tolerant(content: &str, old: &str, new: &str, all: bool) -> Result<String> {
    if content.contains(old) {
        return replace_exact(content, old, new, all);
    }
    if old.trim().is_empty() {
        bail!("old_string must not be blank");
    }
    let lines: Vec<&str> = content.split_inclusive('\n').collect();
    let old_lines = old.lines().count();
    if old_lines == 0 || old_lines > lines.len() {
        bail!("No matching block");
    }
    let target = normalized_lines(old);
    let matches: Vec<usize> = (0..=lines.len() - old_lines)
        .filter(|&i| normalized_lines(&lines[i..i + old_lines].concat()) == target)
        .collect();
    if matches.is_empty() {
        bail!("No matching block; read the file again");
    }
    if matches.len() != 1 && !all {
        bail!("Whitespace-normalized match is ambiguous");
    }
    let mut result = content.to_owned();
    for index in matches.iter().rev() {
        let start = lines[..*index].iter().map(|s| s.len()).sum::<usize>();
        let length = lines[*index..*index + old_lines]
            .iter()
            .map(|s| s.len())
            .sum::<usize>();
        let ending = if lines[*index + old_lines - 1].ends_with('\n') && !new.ends_with('\n') {
            if lines[*index + old_lines - 1].ends_with("\r\n") {
                "\r\n"
            } else {
                "\n"
            }
        } else {
            ""
        };
        result.replace_range(start..start + length, &format!("{new}{ending}"));
    }
    Ok(result)
}

fn atomic_write(file: &Path, content: &str) -> Result<()> {
    let parent = file.parent().context("File has no parent directory")?;
    std::fs::create_dir_all(parent)?;
    let temp = parent.join(format!(".axhub-{}.tmp", uuid::Uuid::new_v4()));
    std::fs::write(&temp, content)?;
    if let Ok(meta) = std::fs::metadata(file) {
        std::fs::set_permissions(&temp, meta.permissions())?;
    }
    #[cfg(windows)]
    {
        // std::fs::rename replaces an existing file on Windows using MoveFileExW.
        if let Err(e) = std::fs::rename(&temp, file) {
            let _ = std::fs::remove_file(&temp);
            return Err(e.into());
        }
    }
    #[cfg(not(windows))]
    std::fs::rename(&temp, file)?;
    Ok(())
}

fn read_text(file: &Path) -> Result<String> {
    if std::fs::metadata(file)?.len() > MAX_READ {
        bail!("File exceeds 8 MiB text limit");
    }
    std::fs::read_to_string(file).context("Expected a UTF-8 text file")
}

fn image_mime(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        _ => "image/png",
    }
}

fn image_output_directory(config: &ImageGenerationConfig, cwd: &Path) -> PathBuf {
    if config.save_directory.trim().is_empty() {
        return config::home().join("axhub-images");
    }
    let value = config.save_directory.trim();
    let expanded = if let Some(rest) = value.strip_prefix("~/") {
        config::home().join(rest)
    } else if Path::new(value).is_absolute() {
        PathBuf::from(value)
    } else {
        cwd.join(value)
    };
    expanded
}

fn allowed_reference(path: &Path) -> Result<()> {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(extension.as_str(), "png" | "jpg" | "jpeg" | "webp" | "gif") {
        bail!("Reference images must be PNG, JPEG, WebP or GIF files");
    }
    let size = std::fs::metadata(path)?.len();
    if size == 0 || size > MAX_IMAGE_BYTES {
        bail!("Reference image must be between 1 byte and 32 MiB");
    }
    Ok(())
}

fn image_reference(raw: &str, cwd: &Path) -> Result<(Vec<u8>, String, String)> {
    if let Some(data) = raw.strip_prefix("data:") {
        let (mime, encoded) = data
            .split_once(";base64,")
            .context("Invalid reference image data URL")?;
        if !matches!(
            mime,
            "image/png" | "image/jpeg" | "image/webp" | "image/gif"
        ) || encoded.len() > (MAX_IMAGE_BYTES as usize * 4 / 3 + 4)
        {
            bail!("Invalid reference image type or size");
        }
        let bytes = base64::engine::general_purpose::STANDARD.decode(encoded)?;
        if bytes.is_empty() || bytes.len() as u64 > MAX_IMAGE_BYTES {
            bail!("Reference image must be between 1 byte and 32 MiB");
        }
        let extension = match mime {
            "image/jpeg" => "jpg",
            "image/webp" => "webp",
            "image/gif" => "gif",
            _ => "png",
        };
        return Ok((bytes, mime.to_owned(), format!("reference.{extension}")));
    }
    let path = PathBuf::from(raw);
    let path = if path.is_absolute() {
        path
    } else {
        cwd.join(path)
    };
    allowed_reference(&path)?;
    Ok((
        std::fs::read(&path)?,
        image_mime(&path).to_owned(),
        path.file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("reference.png")
            .to_owned(),
    ))
}

async fn fetch_image_bytes(client: &reqwest::Client, value: &str) -> Result<(Vec<u8>, String)> {
    let url = reqwest::Url::parse(value).context("Image URL is invalid")?;
    if !matches!(url.scheme(), "https" | "http") {
        bail!("Generated image URL must use HTTP or HTTPS");
    }
    let response = client.get(url).send().await?.error_for_status()?;
    let mime = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .unwrap_or("image/png")
        .to_owned();
    let bytes = response.bytes().await?;
    if bytes.is_empty() || bytes.len() as u64 > MAX_IMAGE_BYTES {
        bail!("Generated image exceeds the 32 MiB limit");
    }
    Ok((bytes.to_vec(), mime))
}

fn response_images(value: &Value) -> Vec<(Vec<u8>, String)> {
    let mut results = Vec::new();
    let entries = value["data"].as_array().cloned().unwrap_or_default();
    for item in entries {
        if let Some(raw) = item["b64_json"]
            .as_str()
            .and_then(|data| base64::engine::general_purpose::STANDARD.decode(data).ok())
        {
            results.push((raw, "image/png".to_owned()));
        } else if let Some(url) = item["url"].as_str() {
            results.push((Vec::new(), url.to_owned()));
        }
    }
    if results.is_empty() {
        for part in value["candidates"][0]["content"]["parts"]
            .as_array()
            .into_iter()
            .flatten()
        {
            let inline = part.get("inlineData").or_else(|| part.get("inline_data"));
            if let Some(data) = inline.and_then(|item| item["data"].as_str()) {
                if let Ok(raw) = base64::engine::general_purpose::STANDARD.decode(data) {
                    results.push((
                        raw,
                        inline
                            .and_then(|item| item["mimeType"].as_str())
                            .unwrap_or("image/png")
                            .to_owned(),
                    ));
                }
            }
        }
    }
    results
}

fn pixel_dimensions(value: &str) -> Option<(u32, u32)> {
    let (width, height) = value.split_once(['x', 'X', '×'])?;
    let parse = |part: &str| {
        let part = part.trim();
        if part.is_empty() || !part.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
        part.parse::<u32>().ok().filter(|value| *value > 0)
    };
    Some((parse(width)?, parse(height)?))
}

fn image_size(args: &Value, config: &ImageGenerationConfig) -> Result<Option<String>> {
    let requested = args["size"]
        .as_str()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| {
            args["resolution"]
                .as_str()
                .filter(|value| !value.trim().is_empty())
        });
    let Some(value) = requested
        .or_else(|| (config.resolution != "auto").then_some(config.resolution.as_str()))
        .or_else(|| config.sizes.first().map(String::as_str))
    else {
        return Ok(None);
    };
    let value = value.trim();
    if value == "auto" {
        return Ok(None);
    }
    if let Some((width, height)) = pixel_dimensions(value) {
        return Ok(Some(format!("{width}x{height}")));
    }
    if ["1K", "2K", "4K"].contains(&value) || config.sizes.iter().any(|preset| preset == value) {
        return Ok(Some(value.to_owned()));
    }
    bail!(
        "Invalid image size: {value}. Use positive WIDTHxHEIGHT dimensions or a configured resolution preset"
    )
}

fn media_job_id(value: &Value) -> Result<&str> {
    let id = value.as_str().filter(|id| {
        !id.is_empty()
            && id.len() <= 160
            && id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
    });
    id.context("Media provider returned an invalid job ID")
}

fn valid_operation_name(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 512
        && value.split('/').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.'))
        })
}

fn model_action_url(base: &str, model: &str, action: &str) -> Result<String> {
    let mut url = reqwest::Url::parse(base)?;
    let mut segments = url
        .path_segments_mut()
        .map_err(|_| anyhow::anyhow!("Invalid video provider URL"))?;
    segments.push("models").push(model);
    drop(segments);
    let path = format!("{}:{action}", url.path());
    url.set_path(&path);
    Ok(url.into())
}

async fn register_generated_video(path: &Path, mime: &str) -> Result<Option<String>> {
    let Some((endpoint, token)) = config::control_route() else {
        return Ok(None);
    };
    let root = reqwest::Url::parse(&endpoint)?;
    let expected_port = root.port_or_known_default().unwrap_or_default();
    let url = reqwest::Url::parse(&format!("{}/media-register", endpoint.trim_end_matches('/')))?;
    let response = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(2))
        .redirect(reqwest::redirect::Policy::none())
        .build()?
        .post(url)
        .bearer_auth(token)
        .json(&json!({"path":path,"mime_type":mime}))
        .send()
        .await?;
    let peer = response
        .remote_addr()
        .context("Local media service omitted the socket peer")?;
    if !peer.ip().is_loopback() || peer.port() != expected_port {
        bail!("Generated media registration did not use the AXHub loopback service");
    }
    let result: Value = response.error_for_status()?.json().await?;
    let url = result["url"]
        .as_str()
        .context("Local media service omitted the playback URL")?;
    let parsed = reqwest::Url::parse(url)?;
    if parsed.scheme() != "http"
        || parsed.host_str() != Some("127.0.0.1")
        || parsed.port_or_known_default() != Some(expected_port)
        || !parsed.path().starts_with("/axhub-media/")
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        bail!("Local media service returned an invalid playback URL");
    }
    Ok(Some(url.to_owned()))
}

async fn download_gcs_video(
    client: &reqwest::Client,
    uri: &str,
    key: &str,
    storage_origin: &str,
    fallback_mime: &str,
) -> Result<(Vec<u8>, String)> {
    let source = reqwest::Url::parse(uri).context("Veo returned an invalid Cloud Storage URI")?;
    if source.scheme() != "gs"
        || source.host_str().is_none()
        || source.query().is_some()
        || source.fragment().is_some()
        || !source.username().is_empty()
        || source.password().is_some()
    {
        bail!("Veo returned an invalid Cloud Storage URI");
    }
    let origin = reqwest::Url::parse(storage_origin)?;
    config::validate_endpoint(storage_origin)?;
    let bucket = source
        .host_str()
        .context("Cloud Storage URI omitted its bucket")?;
    let object = source.path().trim_start_matches('/');
    if object.is_empty() || object.split('/').any(|segment| segment.is_empty()) {
        bail!("Veo returned an invalid Cloud Storage object path");
    }
    let mut url = origin;
    {
        let mut segments = url
            .path_segments_mut()
            .map_err(|_| anyhow::anyhow!("Invalid Cloud Storage endpoint"))?;
        segments.pop_if_empty().push(bucket);
        for segment in object.split('/') {
            segments.push(segment);
        }
    }
    let mut request = client.get(url);
    if !key.is_empty() {
        request = request.bearer_auth(key);
    }
    let response = request.send().await?.error_for_status()?;
    if response
        .content_length()
        .is_some_and(|length| length > MAX_VIDEO_BYTES as u64)
    {
        bail!("Generated video exceeds the 64 MiB limit");
    }
    let mime = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .filter(|value| value.starts_with("video/"))
        .unwrap_or(fallback_mime)
        .to_owned();
    let bytes = response.bytes().await?;
    if bytes.len() > MAX_VIDEO_BYTES {
        bail!("Generated video exceeds the 64 MiB limit");
    }
    Ok((bytes.to_vec(), mime))
}

async fn poll_media_job(
    client: &reqwest::Client,
    url: &str,
    key: &str,
    first: Value,
) -> Result<Value> {
    let mut state = first;
    let poll = async {
        loop {
            match state["status"].as_str() {
                Some("completed" | "succeeded") => return Ok(state),
                Some("failed" | "canceled" | "cancelled" | "expired") => {
                    bail!("Upstream media generation failed")
                }
                Some("pending" | "queued" | "running" | "in_progress" | "processing") | None => {}
                _ => bail!("Upstream media job returned an unrecognized status"),
            }
            tokio::time::sleep(media_poll_interval()).await;
            let mut request = client.get(url);
            if !key.is_empty() {
                request = request.bearer_auth(key);
            }
            state = request.send().await?.error_for_status()?.json().await?;
        }
    };
    crate::activity::report("polling").await;
    tokio::time::timeout(Duration::from_secs(900), poll)
        .await
        .context("Media job timed out while polling")?
}

fn gemini_image_config(size: Option<&str>, ratio: Option<&str>) -> Value {
    let dimensions = size.and_then(pixel_dimensions);
    let tier = if let Some((width, height)) = dimensions {
        match width.max(height) {
            0..=1024 => "1K",
            1025..=2048 => "2K",
            _ => "4K",
        }
    } else {
        match size {
            Some("2K") => "2K",
            Some("4K") => "4K",
            _ => "1K",
        }
    };
    let inferred = dimensions.map(|(width, height)| {
        // Gemini has no arbitrary pixel-size field. Use its nearest valid ratio.
        [
            (1, 1, "1:1"),
            (2, 3, "2:3"),
            (3, 2, "3:2"),
            (3, 4, "3:4"),
            (4, 3, "4:3"),
            (9, 16, "9:16"),
            (16, 9, "16:9"),
            (21, 9, "21:9"),
        ]
            .into_iter()
            .min_by(|(aw, ah, _), (bw, bh, _)| {
                let distance = |w: i32, h: i32| {
                ((f64::from(width) / f64::from(height)) / (f64::from(w) / f64::from(h)))
                    .ln()
                    .abs()
                };
                distance(*aw, *ah).total_cmp(&distance(*bw, *bh))
        })
        .unwrap()
        .2
    });
    json!({"imageSize":tier,"aspectRatio":ratio.or(inferred).unwrap_or("1:1")})
}

async fn imagegen_execute(
    args: &Value,
    cwd: &Path,
    config: ImageGenerationConfig,
) -> Result<Value> {
    if config.kind == "video" {
        return video_generate(args, cwd, config, None).await;
    }
    imagegen_with_policy(args, cwd, config, None, None).await
}

async fn selected_media(args: &Value, kind: &str) -> Result<ImageGenerationConfig> {
    let model = args["model"]
        .as_str()
        .map(str::trim)
        .filter(|model| !model.is_empty())
        .with_context(|| {
            format!("Ask the user to choose a configured {kind} model before generation")
        })?;
    config::media_generation(kind, model).await
}

pub async fn execute_media_tool(
    name: &str,
    args: &Value,
    cwd: &Path,
    thread: &str,
) -> Result<Value> {
    let kind = match name {
        "imagegen" => "image",
        "video_gen" => "video",
        _ => bail!("Unknown media tool"),
    };
    let config = selected_media(args, kind).await?;
    let provider = config.provider_name.clone();
    let model = config.model_id.clone();
    crate::activity::track(
        thread,
        if kind == "video" {
            "activityVideo"
        } else {
            "activityImage"
        },
        &provider,
        &model,
        imagegen_execute(args, cwd, config),
    )
    .await
}

pub async fn managed_media_tool(
    name: &str,
    args: &Value,
    cwd: &Path,
    thread: &str,
    may_read: &(dyn Fn(&Path) -> bool + Sync),
    may_write: &(dyn Fn(&Path) -> bool + Sync),
    proxy: Option<&str>,
) -> Result<Value> {
    let kind = if name == "video_gen" {
        "video"
    } else {
        "image"
    };
    let config = selected_media(args, kind).await?;
    let mut references=args["reference_images"].as_array().into_iter().flatten()
        .map(|reference|reference.as_str().context("reference image must be a path or data URL"))
        .collect::<Result<Vec<_>>>()?;
    for key in ["first_frame","last_frame"] {
        if let Some(frame)=args[key].as_str() { references.push(frame); }
    }
    for raw in references {
            if raw.starts_with("data:") {
                image_reference(raw,cwd)?;
            } else {
                let source=PathBuf::from(raw);
                let source=if source.is_absolute(){source}else{cwd.join(source)};
                let canonical=tokio::fs::canonicalize(source).await
                    .context("Reference image is unavailable in the current file permissions")?;
                if !may_read(&canonical){bail!("Reference image is outside the active read permissions");}
                allowed_reference(&canonical)?;
            }
    }
    let provider = config.provider_name.clone();
    let model = config.model_id.clone();
    crate::activity::track(
        thread,
        if kind == "video" {
            "activityVideo"
        } else {
            "activityImage"
        },
        &provider,
        &model,
        async {
            if kind == "video" {
                video_generate(args, cwd, config, Some((may_write, proxy))).await
            } else {
                imagegen_with_policy(args, cwd, config, Some(may_write), proxy).await
            }
        },
    )
    .await
}

pub async fn managed_imagegen(
    args: &Value,
    cwd: &Path,
    may_write: &(dyn Fn(&Path) -> bool + Sync),
) -> Result<Value> {
    managed_imagegen_with_proxy(args, cwd, may_write, None).await
}

pub async fn managed_imagegen_with_proxy(
    args: &Value,
    cwd: &Path,
    may_write: &(dyn Fn(&Path) -> bool + Sync),
    proxy_url: Option<&str>,
) -> Result<Value> {
    imagegen_with_policy(
        args,
        cwd,
        config::image_generation().await?,
        Some(may_write),
        proxy_url,
    )
    .await
}

async fn imagegen_with_policy(
    args: &Value,
    cwd: &Path,
    config: ImageGenerationConfig,
    may_write: Option<&(dyn Fn(&Path) -> bool + Sync)>,
    proxy_url: Option<&str>,
) -> Result<Value> {
    if !config.enabled {
        bail!("Image generation is disabled in AXHub settings");
    }
    let prompt = string(args, "prompt")?.trim();
    if prompt.is_empty() {
        bail!("imagegen prompt must not be empty");
    }
    if prompt.len()>16000 { bail!("Image prompt exceeds the 16000 character limit"); }
    let model = if config.model_id.trim().is_empty() {
        bail!("Configure an image generation model ID first")
    } else {
        config.model_id.trim().to_owned()
    };
    let base = config.base_url.trim().trim_end_matches('/').to_owned();
    if base.is_empty() {
        bail!("Configure an image generation Base URL first");
    }
    config::validate_endpoint(&base)?;
    let size = image_size(args, &config)?;
    let explicit_pixels = ["size", "resolution"]
        .iter()
        .any(|key| args[*key].as_str().and_then(pixel_dimensions).is_some());
    let requested_ratio = args["aspect_ratio"]
        .as_str()
        .unwrap_or(&config.aspect_ratio);
    let aspect_ratio = if matches!(requested_ratio, "" | "auto") {
        if explicit_pixels || args.get("aspect_ratio").is_some() {
            None
    } else {
            config.aspect_ratios.first().cloned()
        }
    } else {
        if !["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9"].contains(&requested_ratio)
            && !config
                .aspect_ratios
                .iter()
                .any(|value| value == requested_ratio)
        {
            bail!("Unsupported aspect ratio: {requested_ratio}");
        }
        Some(requested_ratio.to_owned())
    };
    let quality = args["quality"]
        .as_str()
        .unwrap_or(&config.quality)
        .to_owned();
    let count = args["n"]
        .as_u64()
        .unwrap_or(config.count as u64)
        .clamp(1, 8) as u32;
    let references = args["reference_images"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    if references.len()>8 { bail!("At most 8 image references may be provided"); }
    let mut output_directory = image_output_directory(&config, cwd);
    if let Some(may_write) = may_write {
        config::validate_endpoint(&base)?;
        output_directory = tokio::fs::canonicalize(&output_directory)
            .await
            .context("Select an existing writable output directory for managed image generation")?;
        if !may_write(&output_directory) {
            bail!("Image output directory is outside the active write permissions");
        }
    }
    if !references.is_empty() && !config.supports_reference_images {
        bail!("The configured image model does not accept reference images");
    }
    let mut client = reqwest::Client::builder()
        .timeout(Duration::from_secs(180))
        .redirect(reqwest::redirect::Policy::none());
    if let Some(proxy_url) = proxy_url {
        // A managed proxy is the policy enforcement point, including for loopback.
        client = client.no_proxy().proxy(reqwest::Proxy::all(proxy_url)?);
    }
    let client = client.build()?;
    let protocol = config.protocol.as_str();
    let mut response = if protocol == "gemini_images" {
        let mut parts = vec![json!({"text":prompt})];
        for reference in references {
            let raw = reference
                .as_str()
                .context("reference_images must contain paths")?;
            let (bytes, mime, _) = image_reference(raw, cwd)?;
            let data = base64::engine::general_purpose::STANDARD.encode(bytes);
            parts.push(json!({"inlineData":{"mimeType":mime,"data":data}}));
        }
        let mut body = json!({
            "contents":[{"role":"user","parts":parts}],
            "generationConfig":{"responseModalities":["TEXT","IMAGE"],
                "imageConfig":gemini_image_config(size.as_deref(), aspect_ratio.as_deref())}
        });
        if size.is_none() {
            body["generationConfig"]["imageConfig"]
                .as_object_mut()
                .unwrap()
                .remove("imageSize");
        }
        if size.is_none() && aspect_ratio.is_none() {
            body["generationConfig"]
                .as_object_mut()
                .unwrap()
                .remove("imageConfig");
        }
        let url = format!("{base}/models/{model}:generateContent");
        let mut request = client.post(url).header("accept", "application/json");
        if !config.api_key.is_empty() {
            request = request.header("x-goog-api-key", &config.api_key);
        }
        request
            .json(&body)
            .send()
            .await?
            .error_for_status()?
            .json::<Value>()
            .await?
    } else if protocol == "generic_async_images" {
        let mut inputs = Vec::new();
        let mut refs:Vec<&str>=references.iter().map(|reference|
            reference.as_str().context("Expected a reference image")).collect::<Result<Vec<_>>>()?;
        if let Some(frame)=args["first_frame"].as_str(){refs.push(frame);}
        if let Some(frame)=args["last_frame"].as_str(){refs.push(frame);}
        for reference in refs {
            let (data, mime, _) = image_reference(
                reference,
                cwd,
            )?;
            inputs.push(format!(
                "data:{mime};base64,{}",
                base64::engine::general_purpose::STANDARD.encode(data)
            ));
        }
        let body = json!({"model":model,"prompt":prompt,"n":count,"size":size,"aspect_ratio":aspect_ratio,
            "resolution":args["resolution"].as_str().unwrap_or(&config.resolution),"quality":quality,
            "mode":"async","reference_images":inputs});
        let mut request = client
            .post(format!("{base}/images/generations"))
            .json(&body);
        if !config.api_key.is_empty() {
            request = request.bearer_auth(&config.api_key);
        }
        request.send().await?.error_for_status()?.json().await?
    } else {
        let mut body = config.extra_json.clone();
        if !body.is_object() {
            body = json!({});
        }
        let object = body.as_object_mut().unwrap();
        object.insert("model".to_owned(), json!(model));
        object.insert("prompt".to_owned(), json!(prompt));
        object.insert("n".to_owned(), json!(count));
        if let Some(value) = size.as_ref() {
            object.insert("size".to_owned(), json!(value));
        }
        if let Some(value) = aspect_ratio {
            object.insert("aspect_ratio".to_owned(), json!(value));
        }
        if quality != "auto" {
            object.insert("quality".to_owned(), json!(quality));
        }
        if references.is_empty() {
            let url = format!("{base}/images/generations");
            let mut request = client.post(url).header("accept", "application/json");
            if !config.api_key.is_empty() {
                request = request.bearer_auth(&config.api_key);
            }
            request
                .json(&body)
                .send()
                .await?
                .error_for_status()?
                .json::<Value>()
                .await?
        } else {
            let url = format!("{base}/images/edits");
            let mut form = reqwest::multipart::Form::new()
                .text("model", model.clone())
                .text("prompt", prompt.to_owned())
                .text("n", count.to_string());
            if let Some(value) = size.as_ref() {
                form = form.text("size", value.clone());
            }
            if quality != "auto" {
                form = form.text("quality", quality);
            }
            for reference in references {
                let raw = reference
                    .as_str()
                    .context("reference_images must contain paths")?;
                let (bytes, mime, filename) = image_reference(raw, cwd)?;
                let part = reqwest::multipart::Part::bytes(bytes)
                    .file_name(filename)
                    .mime_str(&mime)?;
                form = form.part("image[]", part);
            }
            let mut request = client
                .post(url)
                .multipart(form)
                .header("accept", "application/json");
            if !config.api_key.is_empty() {
                request = request.bearer_auth(&config.api_key);
            }
            request
                .send()
                .await?
                .error_for_status()?
                .json::<Value>()
                .await?
        }
    };
    let mode = args["mode"].as_str().unwrap_or(&config.mode);
    if protocol == "generic_async_images" || (mode == "async" && response["status"].is_string()) {
        let id = media_job_id(&response["id"])?;
        let result = poll_media_job(
            &client,
            &format!("{base}/images/jobs/{id}"),
            &config.api_key,
            response.clone(),
        )
        .await?;
        response = result.get("result").cloned().unwrap_or(result);
    }
    let mut images = Vec::new();
    if may_write.is_none() {
        tokio::fs::create_dir_all(&output_directory).await?;
    }
    for (index, (bytes, source)) in response_images(&response).into_iter().enumerate() {
        let (bytes, mime) = if bytes.is_empty() {
            if may_write.is_some() {
                let source_url = reqwest::Url::parse(&source)
                    .context("Managed image endpoint returned an invalid URL")?;
                let provider_url = reqwest::Url::parse(&base)?;
                if source_url.origin() != provider_url.origin() {
                    bail!("Managed image URL is outside the configured provider origin");
                }
            }
            fetch_image_bytes(&client, &source).await?
        } else {
            (bytes, source)
        };
        if bytes.is_empty() {
            continue;
        }
        let extension = match mime.as_str() {
            "image/jpeg" => "jpg",
            "image/webp" => "webp",
            "image/gif" => "gif",
            _ => "png",
        };
        let filename = format!(
            "axhub-image-{}-{}-{}.{}",
            chrono_like_timestamp(),
            uuid::Uuid::new_v4().simple(),
            index + 1,
            extension
        );
        let path = output_directory.join(filename);
        if let Some(may_write) = may_write {
            use tokio::io::AsyncWriteExt;
            if !may_write(&path) {
                bail!("Generated image destination is outside the active write permissions");
            }
            let mut file = tokio::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
                .await?;
            file.write_all(&bytes).await?;
        } else {
            tokio::fs::write(&path, &bytes).await?;
        }
        images.push(json!({
            "path":path,
            "mime_type":mime,
            "data_url":format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(&bytes)),
        }));
    }
    if images.is_empty() {
        bail!("The image endpoint returned no renderable image");
    }
    Ok(json!({"axhub_imagegen":true,"model":model,"images":images,"prompt":prompt}))
}

async fn video_generate(
    args: &Value,
    cwd: &Path,
    config: ImageGenerationConfig,
    policy: Option<(&(dyn Fn(&Path) -> bool + Sync), Option<&str>)>,
) -> Result<Value> {
    video_generate_with_storage_origin(args, cwd, config, policy, "https://storage.googleapis.com")
        .await
}

async fn video_generate_with_storage_origin(
    args: &Value,
    cwd: &Path,
    config: ImageGenerationConfig,
    policy: Option<(&(dyn Fn(&Path) -> bool + Sync), Option<&str>)>,
    storage_origin: &str,
) -> Result<Value> {
    if !config.enabled {
        bail!("Video generation is disabled");
    }
    let prompt = string(args, "prompt")?.trim();
    if prompt.is_empty() {
        bail!("Video prompt must not be empty");
    }
    if prompt.len()>16000 { bail!("Video prompt exceeds the 16000 character limit"); }
    if args["reference_images"].as_array().is_some_and(|references|references.len()>8) {
        bail!("At most 8 video reference images may be provided");
    }
    let model = if config.model_id.trim().is_empty() {
        bail!("Choose a configured video model");
    } else {
        config.model_id.trim().to_owned()
    };
    let base = config.base_url.trim().trim_end_matches('/').to_owned();
    if base.is_empty() {
        bail!("Video provider Base URL is empty");
    }
    config::validate_endpoint(&base)?;
    let mut output = image_output_directory(&config, cwd);
    if let Some((may_write, _)) = policy {
        config::validate_endpoint(&base)?;
        output = tokio::fs::canonicalize(&output)
            .await
            .context("Choose an existing writable video output folder")?;
        if !may_write(&output) {
            bail!("Video output directory is outside active write permissions");
        }
    }
    let proxy = policy.and_then(|(_, proxy)| proxy);
    let mut builder = reqwest::Client::builder()
        .timeout(Duration::from_secs(1800))
        .redirect(reqwest::redirect::Policy::none());
    if let Some(proxy) = proxy {
        builder = builder.no_proxy().proxy(reqwest::Proxy::all(proxy)?);
    }
    let client = builder.build()?;
    let adapter = config.adapter.as_str();
    let (bytes, mime) = if adapter == "gemini_veo" {
        let mut references = Vec::new();
        for reference in args["reference_images"].as_array().into_iter().flatten() {
            let (data, mime, _) = image_reference(
                reference
                    .as_str()
                    .context("reference image must be a path or data URL")?,
                cwd,
            )?;
            references.push(json!({"image":{"mimeType":mime,"bytesBase64Encoded":base64::engine::general_purpose::STANDARD.encode(data)},
                "referenceType":"asset"}));
        }
        let mut instance=json!({"prompt":prompt});
        if let Some(frame)=args["first_frame"].as_str().or(args["image"].as_str()) {
            let (data,mime,_)=image_reference(frame,cwd)?;
            instance["image"]=json!({"mimeType":mime,
                "bytesBase64Encoded":base64::engine::general_purpose::STANDARD.encode(data)});
        }
        if let Some(frame)=args["last_frame"].as_str() {
            let (data,mime,_)=image_reference(frame,cwd)?;
            instance["lastFrame"]=json!({"mimeType":mime,
                "bytesBase64Encoded":base64::engine::general_purpose::STANDARD.encode(data)});
        }
        if !references.is_empty(){instance["referenceImages"]=json!(references);}
        let requested_duration = args["duration"]
            .as_u64()
            .map(|value| value as u32)
            .unwrap_or(if config.duration == 5 {
                8
            } else {
                config.duration
            });
        if ![4, 6, 8].contains(&requested_duration) {
            bail!("Veo duration must be 4, 6, or 8 seconds");
        }
        let ratio = args["aspect_ratio"]
            .as_str()
            .unwrap_or(&config.aspect_ratio);
        let resolution = args["resolution"].as_str().unwrap_or(&config.resolution);
        let mut parameters = json!({"durationSeconds":requested_duration,"sampleCount":1});
        if !matches!(ratio, "" | "auto") {
            parameters["aspectRatio"] = json!(ratio);
        }
        if !matches!(resolution, "" | "auto") {
            parameters["resolution"] = json!(resolution);
        }
        let body = json!({"instances":[instance],"parameters":parameters});
        let mut submit = client
            .post(model_action_url(&base, &model, "predictLongRunning")?)
            .header("accept", "application/json");
        if !config.api_key.is_empty() {
            submit = submit.bearer_auth(&config.api_key);
        }
        let operation: Value = submit
            .json(&body)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        let name = operation["name"]
            .as_str()
            .context("Veo submit response omitted operation name")?;
        if !valid_operation_name(name) {
            bail!("Veo operation returned an invalid operation name");
        }
        crate::activity::report("polling").await;
        let url = model_action_url(&base, &model, "fetchPredictOperation")?;
        let poll = async {
            let done = loop {
                tokio::time::sleep(media_poll_interval()).await;
                let mut request = client.post(&url).json(&json!({"operationName":name}));
                if !config.api_key.is_empty() {
                    request = request.bearer_auth(&config.api_key);
                }
                let state: Value = request.send().await?.error_for_status()?.json().await?;
                if state["done"] == true {
                    if let Some(error) = state.get("error") {
                        bail!(
                            "Veo operation failed: {}",
                            error["code"].as_i64().unwrap_or_default()
                        );
                    }
                    break state;
                }
            };
            Ok::<Value, anyhow::Error>(done)
        };
        let done = tokio::time::timeout(Duration::from_secs(900), poll)
            .await
            .context("Veo generation timed out while polling")??;
        let video = done
            .pointer("/response/videos/0")
            .context("Veo operation returned no video")?;
        if let Some(encoded) = video["bytesBase64Encoded"].as_str() {
            if encoded.len() > MAX_VIDEO_BYTES * 4 / 3 + 8 {
                bail!("Generated video exceeds the 64 MiB limit");
            }
            let bytes = base64::engine::general_purpose::STANDARD.decode(encoded)?;
            let mime = video["mimeType"].as_str().unwrap_or("video/mp4").to_owned();
            (bytes, mime)
        } else {
            let uri = video["gcsUri"]
                .as_str()
                .context("Veo response omitted video bytes and Cloud Storage URI")?;
            download_gcs_video(
                &client,
                uri,
                &config.api_key,
                storage_origin,
                video["mimeType"].as_str().unwrap_or("video/mp4"),
            )
            .await?
        }
    } else {
        let duration = args["duration"]
            .as_u64()
            .unwrap_or(config.duration as u64)
            .clamp(1, 60);
        let mut form = reqwest::multipart::Form::new()
            .text("model", model.clone())
            .text("prompt", prompt.to_owned())
            .text("seconds", duration.to_string());
        let size = args["size"]
            .as_str()
            .or(args["resolution"].as_str())
            .filter(|v| pixel_dimensions(v).is_some());
        if let Some(size) = size {
            form = form.text("size", size.to_owned());
        } else if args["resolution"].as_str().is_some_and(|v| v != "auto") {
            form = form.text(
                "resolution",
                args["resolution"].as_str().unwrap().to_owned(),
            );
        }
        if let Some(ratio) = args["aspect_ratio"].as_str().filter(|v| *v != "auto") {
            form = form.text("aspect_ratio", ratio.to_owned());
        }
        if let Some(quality) = args["quality"]
            .as_str()
            .or(Some(config.quality.as_str()))
            .filter(|v| *v != "auto")
        {
            form = form.text("quality", quality.to_owned());
        }
        let mut refs:Vec<&str>=args["reference_images"].as_array().into_iter().flatten()
            .map(|reference|reference.as_str().context("reference image must be a path or data URL"))
            .collect::<Result<Vec<_>>>()?;
        if let Some(frame)=args["first_frame"].as_str(){refs.push(frame);}
        if let Some(frame)=args["last_frame"].as_str(){refs.push(frame);}
        for reference in refs {
            let (bytes, mime, name) = image_reference(
                reference,
                cwd,
            )?;
            form = form.part(
                "input_reference",
                reqwest::multipart::Part::bytes(bytes)
                    .file_name(name)
                    .mime_str(&mime)?,
            );
        }
        let mut request = client
            .post(format!("{base}/videos"))
            .multipart(form)
            .header("accept", "application/json");
        if !config.api_key.is_empty() {
            request = request.bearer_auth(&config.api_key);
        }
        let submitted: Value = request.send().await?.error_for_status()?.json().await?;
        let id = media_job_id(&submitted["id"])?.to_owned();
        let completed = poll_media_job(
            &client,
            &format!("{base}/videos/{id}"),
            &config.api_key,
            submitted,
        )
        .await?;
        if completed["video_url"].is_string() {
            bail!(
                "Video endpoint returned an external URL; use the provider content endpoint instead"
            );
        }
        let mut content = client.get(format!("{base}/videos/{id}/content"));
        if !config.api_key.is_empty() {
            content = content.bearer_auth(&config.api_key);
        }
        let response = content.send().await?.error_for_status()?;
        let mime = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("video/mp4")
            .split(';')
            .next()
            .unwrap_or("video/mp4")
            .to_owned();
        if response
            .content_length()
            .is_some_and(|length| length > MAX_VIDEO_BYTES as u64)
        {
            bail!("Generated video exceeds the 64 MiB limit");
        }
        (response.bytes().await?.to_vec(), mime)
    };
    if bytes.len() > MAX_VIDEO_BYTES {
        bail!("Generated video exceeds the 64 MiB limit");
    }
    if !matches!(mime.as_str(),"video/mp4"|"video/webm"|"video/quicktime") || bytes.is_empty() {
        bail!("Video endpoint returned empty or invalid video content");
    }
    if policy.is_none() {
        tokio::fs::create_dir_all(&output).await?;
    }
    let extension = match mime.as_str() {
        "video/webm" => "webm",
        "video/quicktime" => "mov",
        _ => "mp4",
    };
    let file = output.join(format!(
        "axhub-video-{}-{}.{}",
        chrono_like_timestamp(),
        uuid::Uuid::new_v4().simple(),
        extension
    ));
    if let Some((may_write, _)) = policy {
        if !may_write(&file) {
            bail!("Video destination is outside active write permissions");
        }
        use tokio::io::AsyncWriteExt;
        let mut target = tokio::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&file)
            .await?;
        target.write_all(&bytes).await?;
    } else {
        tokio::fs::write(&file, &bytes).await?;
    }
    let playback_url = register_generated_video(&file, &mime).await?;
    Ok(
        json!({"axhub_videogen":true,"model":model,"provider":config.provider_name,"prompt":prompt,
      "videos":[{"path":file,"mime_type":mime,"url":playback_url}]}),
    )
}

fn direct_image_args(input: &[Value], video: bool) -> Result<Value> {
    let message = input
        .iter()
        .rfind(|item| item["type"] == "message" && item["role"] == "user")
        .context("Image generation requires a user message")?;
    let mut text = Vec::new();
    let mut references = Vec::new();
    if let Some(content) = message["content"].as_str() {
        text.push(content);
    } else {
        for part in message["content"].as_array().into_iter().flatten() {
            if let Some(value) = part["text"].as_str() {
                // The host inserts attachment labels alongside the actual image data.
                if value != "<image>"
                    && !(value.starts_with("<image name=") && value.ends_with('>'))
                    && value != "</image>"
                {
                    text.push(value);
                }
            }
            if part["type"] == "input_image" {
                references.push(
                    part["image_url"]
                        .as_str()
                        .context("Unsupported reference image")?,
                );
            }
        }
    }
    let prompt = text.join("\n");
    let mut args = json!({"prompt":prompt,"reference_images":references});
    if video && !references.is_empty() {
        args["first_frame"] = json!(references.remove(0));
        args["reference_images"] = json!(references);
    }
    static DIMENSIONS: OnceLock<regex::Regex> = OnceLock::new();
    let pattern = DIMENSIONS
        .get_or_init(|| regex::Regex::new(r"(?i)[1-9][0-9]*\s*[x×]\s*[1-9][0-9]*").unwrap());
    if let Some(size) = pattern.find(&prompt) {
        args["size"] = json!(size.as_str());
    }
    Ok(args)
}

pub(crate) async fn imagegen_stream(
    request: &crate::protocols::NativeRequest,
    tx: &tokio::sync::mpsc::Sender<Result<crate::protocols::NativeEvent>>,
    cwd: &Path,
) -> Result<()> {
    let config = if let Some(kind) = request.route.model.media_kind.as_deref() {
        config::media_generation(kind, &request.route.model.id).await?
    } else {
        config::image_generation().await?
    };
    imagegen_stream_with_config(request, tx, cwd, config).await
}

async fn imagegen_stream_with_config(
    request: &crate::protocols::NativeRequest,
    tx: &tokio::sync::mpsc::Sender<Result<crate::protocols::NativeEvent>>,
    cwd: &Path,
    config: ImageGenerationConfig,
) -> Result<()> {
    use crate::protocols::NativeEvent;
    let args = direct_image_args(&request.input, request.route.model.video_generation)?;
    let id = format!("axhub-image-{}", uuid::Uuid::new_v4());
    let item_id = format!("msg_{}", uuid::Uuid::new_v4().simple());
    let _ = tx.send(Ok(NativeEvent::Created(id.clone()))).await;
    let result = tokio::select! {
        _ = tx.closed() => return Ok(()),
        result = async {
            if config.kind == "video" { video_generate(&args,cwd,config,None).await }
            else { imagegen_execute(&args,cwd,config).await }
        } => result?,
    };
    let text = serde_json::to_string(&result)?;
    let item = json!({"type":"message","id":item_id,"role":"assistant",
        "content":[{"type":"output_text","text":text}],"status":"completed"});
    let _ = tx
        .send(Ok(NativeEvent::ItemAdded(
            json!({"type":"message","id":item_id,
        "role":"assistant","content":[]}),
        )))
        .await;
    let _ = tx.send(Ok(NativeEvent::Text(text))).await;
    let _ = tx.send(Ok(NativeEvent::Item(item))).await;
    let _ = tx
        .send(Ok(NativeEvent::Completed {
            id,
            input_tokens: 0,
            output_tokens: 0,
            cached_tokens: 0,
        }))
        .await;
    Ok(())
}

fn chrono_like_timestamp() -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    now.to_string()
}

fn sync_execute(name: &str, args: &Value, cwd: &Path) -> Result<Value> {
    match name {
        "LS" | "NotebookRead" | "NotebookEdit" => sync_execute_extra(name, args, cwd),
        "Read" | "read_file" => {
            let file = path(cwd, args, "file_path")?;
            let text = read_text(&file)?;
            let offset = args["offset"].as_u64().unwrap_or(1).max(1) as usize;
            let limit = args["limit"].as_u64().unwrap_or(2000).clamp(1, 10000) as usize;
            let numbered: Vec<_> = text
                .lines()
                .enumerate()
                .skip(offset - 1)
                .take(limit)
                .map(|(i, s)| format!("{}\t{s}", i + 1))
                .collect();
            Ok(
                json!({"file_path":file,"content":numbered.join("\n"),"total_lines":text.lines().count()}),
            )
        }
        "Write" | "write_file" => {
            let _guard = EDIT_LOCK
                .get_or_init(|| Mutex::new(()))
                .lock()
                .map_err(|_| anyhow::anyhow!("Edit lock poisoned"))?;
            let file = path(cwd, args, "file_path")?;
            let content = string(args, "content")?;
            atomic_write(&file, content)?;
            Ok(json!({"file_path":file,"bytes_written":content.len()}))
        }
        "Edit" | "search_replace" | "MultiEdit" => {
            let _guard = EDIT_LOCK
                .get_or_init(|| Mutex::new(()))
                .lock()
                .map_err(|_| anyhow::anyhow!("Edit lock poisoned"))?;
            let file = path(cwd, args, "file_path")?;
            let original = read_text(&file)?;
            let mut modified = original.clone();
            let edits = if name == "MultiEdit" {
                args["edits"]
                    .as_array()
                    .context("edits must be an array")?
                    .clone()
            } else {
                vec![args.clone()]
            };
            for edit in &edits {
                let old = string(edit, "old_string")?;
                let new = string(edit, "new_string")?;
                let all = edit["replace_all"].as_bool().unwrap_or(false);
                modified = if name == "search_replace" {
                    replace_tolerant(&modified, old, new, all)?
                } else {
                    replace_exact(&modified, old, new, all)?
                };
            }
            if read_text(&file)? != original {
                bail!("File changed concurrently; edit not applied");
            }
            atomic_write(&file, &modified)?;
            Ok(json!({"file_path":file,"edits_applied":edits.len(),"bytes_written":modified.len()}))
        }
        "Glob" => {
            let root = args["path"]
                .as_str()
                .map(PathBuf::from)
                .unwrap_or_else(|| cwd.to_owned());
            let root = if root.is_absolute() {
                root
            } else {
                cwd.join(root)
            };
            let pattern = string(args, "pattern")?;
            let full = root.join(pattern).to_string_lossy().replace('\\', "/");
            let mut found = glob::glob(&full)?
                .filter_map(Result::ok)
                .filter(|p| p.is_file())
                .take(10000)
                .collect::<Vec<_>>();
            found.sort();
            Ok(json!({"files":found,"truncated":found.len()==10000}))
        }
        "Grep" => {
            let root = args["path"]
                .as_str()
                .map(PathBuf::from)
                .unwrap_or_else(|| cwd.to_owned());
            let root = if root.is_absolute() {
                root
            } else {
                cwd.join(root)
            };
            let regex = RegexBuilder::new(string(args, "pattern")?)
                .case_insensitive(args["-i"].as_bool().unwrap_or(false))
                .size_limit(4 * 1024 * 1024)
                .build()?;
            let pattern = args["glob"].as_str().unwrap_or("**/*");
            let files = if root.is_file() {
                vec![root]
            } else {
                glob::glob(&root.join(pattern).to_string_lossy().replace('\\', "/"))?
                    .filter_map(Result::ok)
                    .filter(|p| p.is_file())
                    .take(10000)
                    .collect()
            };
            let limit = args["head_limit"].as_u64().unwrap_or(200).clamp(1, 10000) as usize;
            let mode = args["output_mode"].as_str().unwrap_or("content");
            let mut matches = Vec::new();
            for file in files {
                if file.components().any(|c| {
                    matches!(
                        c.as_os_str().to_str(),
                        Some(".git" | "node_modules" | "target")
                    )
                }) {
                    continue;
                }
                let Ok(text) = read_text(&file) else { continue };
                let mut count = 0;
                for (i, line) in text.lines().enumerate() {
                    if regex.is_match(line) {
                        count += 1;
                        if mode == "content" && matches.len() < limit {
                            matches.push(json!({"file":file,"line":i+1,"text":line}));
                        }
                    }
                }
                if count > 0 && mode != "content" {
                    matches.push(if mode == "count" {
                        json!({"file":file,"count":count})
                    } else {
                        json!(file)
                    });
                }
                if matches.len() >= limit {
                    break;
                }
            }
            Ok(json!({"matches":matches,"truncated":matches.len()>=limit}))
        }
        _ => bail!("Unknown native tool: {name}"),
    }
}

pub async fn execute(name: &str, args: &Value, cwd: &Path) -> Result<Value> {
    execute_for_thread(name, args, cwd, "").await
}

pub async fn execute_for_thread(
    name: &str,
    args: &Value,
    cwd: &Path,
    thread: &str,
) -> Result<Value> {
    let name = match name {
        "view_file" => "Read",
        "write_to_file" => "Write",
        "replace_file_content" => "Edit",
        "list_directory" => "LS",
        "grep_search" => "Grep",
        "run_command" => "Bash",
        other => other,
    };
    if matches!(name, "imagegen" | "video_gen") {
        return execute_media_tool(name, args, cwd, thread).await;
    }
    if name == "batch" {
        let calls = args["calls"].as_array().context("calls must be an array")?;
        if calls.len() > 16 {
            bail!("batch supports at most 16 calls");
        }
        let futures = calls.iter().map(|call| async move {
            let n = call["name"].as_str().unwrap_or("");
            if n == "batch" {
                return json!({"success":false,"error":"Nested batch is not supported"});
            }
            match Box::pin(execute_for_thread(n, &call["arguments"], cwd, thread)).await {
                Ok(result) => json!({"name":n,"success":true,"result":result}),
                Err(error) => json!({"name":n,"success":false,"error":error.to_string()}),
            }
        });
        return Ok(json!(futures::future::join_all(futures).await));
    }
    if matches!(name, "Bash" | "shell") {
        let command = string(args, "command")?;
        let timeout = args["timeout"].as_u64().unwrap_or(120000).clamp(1, 600000);
        #[cfg(windows)]
        let mut cmd = {
            let mut c = tokio::process::Command::new("powershell.exe");
            c.args(["-NoProfile", "-NonInteractive", "-Command", command]);
            c.creation_flags(0x08000000);
            c
        };
        #[cfg(not(windows))]
        let mut cmd = {
            let mut c = tokio::process::Command::new("/bin/sh");
            c.args(["-c", command]);
            c
        };
        cmd.current_dir(cwd)
            .kill_on_drop(true)
            .env_remove("AXHUB_CONTROL_URL")
            .env_remove("AXHUB_CONTROL_TOKEN")
            .stdin(std::process::Stdio::null());
        let output = tokio::time::timeout(Duration::from_millis(timeout), cmd.output())
            .await
            .context("Command timed out")??;
        let truncate =
            |bytes: &[u8]| String::from_utf8_lossy(&bytes[..bytes.len().min(200000)]).to_string();
        return Ok(
            json!({"exit_code":output.status.code(),"stdout":truncate(&output.stdout),"stderr":truncate(&output.stderr)}),
        );
    }
    let n = name.to_owned();
    let a = args.clone();
    let c = cwd.to_owned();
    tokio::task::spawn_blocking(move || sync_execute(&n, &a, &c)).await?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn image_sizes_are_auto_until_explicitly_selected() {
        let config = ImageGenerationConfig::default();
        for (input, expected) in [
            (json!({"size":"1536x864"}), "1536x864"),
            (json!({"size":" 1792X1024 "}), "1792x1024"),
            (json!({"resolution":"3840×2160"}), "3840x2160"),
            (json!({"size":"1x99999"}), "1x99999"),
            (json!({"size":"1536x864","resolution":"4K"}), "1536x864"),
            (json!({"size":"","resolution":"1792x1024"}), "1792x1024"),
            (json!({"size":"4K"}), "4K"),
        ] {
            assert_eq!(
                image_size(&input, &config).unwrap().as_deref(),
                Some(expected)
            );
        }
        assert_eq!(image_size(&json!({}), &config).unwrap(), None);
        for invalid in [
            "0x100",
            "-1x100",
            "100x0",
            "1.5x100",
            "100x",
            "100x200x300",
            "4294967296x1",
            "unknown",
        ] {
            assert!(
                image_size(&json!({"size":invalid}), &config).is_err(),
                "{invalid}"
            );
        }
        let empty = ImageGenerationConfig {
            sizes: vec![],
            ..Default::default()
        };
        assert_eq!(image_size(&json!({}), &empty).unwrap(), None);
        assert_eq!(
            image_size(&json!({"size":"1536x864"}), &empty).unwrap(),
            Some("1536x864".to_owned())
        );
    }

    #[test]
    fn gemini_pixel_dimensions_map_to_legal_ratio_and_resolution_fields() {
        assert_eq!(
            gemini_image_config(Some("1536x864"), None),
            json!({"imageSize":"2K","aspectRatio":"16:9"})
        );
        assert_eq!(
            gemini_image_config(Some("1024x1024"), None),
            json!({"imageSize":"1K","aspectRatio":"1:1"})
        );
        assert_eq!(
            gemini_image_config(Some("2160x3840"), None),
            json!({"imageSize":"4K","aspectRatio":"9:16"})
        );
        assert_eq!(
            gemini_image_config(Some("4K"), Some("4:3")),
            json!({"imageSize":"4K","aspectRatio":"4:3"})
        );
    }

    #[test]
    fn direct_image_mode_uses_only_the_latest_user_prompt_and_reference_images() {
        let args = direct_image_args(&[
            json!({"type":"message","role":"system","content":"Never send this to the image model"}),
            json!({"type":"message","role":"user","content":[{"type":"input_text","text":"Old prompt"}]}),
            json!({"type":"message","role":"assistant","content":[{"type":"output_text","text":"Old answer"}]}),
            json!({"type":"message","role":"user","content":[
                {"type":"input_text","text":"Draw a lake at 1536X864"},
                {"type":"input_text","text":"<image name=[Image #1] path=\"reference.png\">"},
                {"type":"input_image","image_url":"data:image/png;base64,cG5n"},
                {"type":"input_text","text":"</image>"}
            ]}),
        ],false).unwrap();
        assert_eq!(args["prompt"], "Draw a lake at 1536X864");
        assert_eq!(args["size"], "1536X864");
        assert_eq!(args["reference_images"][0], "data:image/png;base64,cG5n");
        let chinese = direct_image_args(&[
            json!({"type":"message","role":"user","content":"画一张1536X864的风景图"}),
        ],false)
        .unwrap();
        assert_eq!(chinese["size"], "1536X864");
        assert!(direct_image_args(&[],false).is_err());
        let video = direct_image_args(&[json!({"type":"message","role":"user","content":[
            {"type":"input_text","text":"Animate this"},
            {"type":"input_image","image_url":"data:image/png;base64,Zmlyc3Q="},
            {"type":"input_image","image_url":"data:image/png;base64,bGFzdA=="}
        ]})],true).unwrap();
        assert_eq!(video["first_frame"],"data:image/png;base64,Zmlyc3Q=");
        assert_eq!(video["reference_images"][0],"data:image/png;base64,bGFzdA==");
    }

    #[tokio::test]
    async fn managed_image_generation_checks_output_before_request_and_writes_inline_result() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().canonicalize().unwrap();
        let (base_url, request) = image_endpoint().await;
        let config = ImageGenerationConfig {
            enabled: true,
            base_url,
            model_id: "fixture-image".into(),
            save_directory: cwd.to_string_lossy().into_owned(),
            ..Default::default()
        };
        let args = json!({"prompt":"Draw a lake"});
        let denied =
            imagegen_with_policy(&args, &cwd, config.clone(), Some(&|_| false), None).await;
        assert!(
            denied
                .unwrap_err()
                .to_string()
                .contains("outside the active write permissions")
        );
        let result =
            imagegen_with_policy(&args, &cwd, config, Some(&|p| p.starts_with(&cwd)), None)
                .await
                .unwrap();
        let (_, sent) = request.await.unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&sent).unwrap()["prompt"],
            args["prompt"]
        );
        assert_eq!(std::fs::read_dir(&cwd).unwrap().count(), 1);
        assert_eq!(result["axhub_imagegen"], true);
    }

    #[tokio::test]
    async fn managed_image_generation_respects_proxy_even_for_loopback_providers() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().canonicalize().unwrap();
        let (proxy_url, request) = image_endpoint().await;
        let config = ImageGenerationConfig {
            enabled: true,
            base_url: "http://127.0.0.1:1/v1".into(),
            model_id: "fixture-image".into(),
            save_directory: cwd.to_string_lossy().into_owned(),
            ..Default::default()
        };
        let args = json!({"prompt":"Draw a lake"});
        let result = tokio::time::timeout(
            Duration::from_secs(5),
            imagegen_with_policy(
                &args,
                &cwd,
                config,
                Some(&|p| p.starts_with(&cwd)),
                Some(proxy_url.trim_end_matches("/v1")),
            ),
        )
        .await
        .unwrap()
        .unwrap();
        let (headers, _) = request.await.unwrap();
        assert!(headers.starts_with("POST http://127.0.0.1:1/v1/images/generations "));
        assert_eq!(result["axhub_imagegen"], true);
    }

    #[tokio::test]
    async fn veo_native_submits_reference_images_polls_with_operation_name_and_saves_inline_video()
    {
        use tokio::{
            io::{AsyncReadExt, AsyncWriteExt},
            net::TcpListener,
        };
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().canonicalize().unwrap();
        let output = cwd.join("videos");
        tokio::fs::create_dir_all(&output).await.unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let mut requests = Vec::new();
            for response_body in [
                r#"{"name":"projects/p/locations/us/operations/op_123"}"#.to_owned(),
                format!(
                    r#"{{"done":true,"response":{{"videos":[{{"bytesBase64Encoded":"{}","mimeType":"video/mp4"}}]}}}}"#,
                    base64::engine::general_purpose::STANDARD.encode(b"fixture-video")
                ),
            ] {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut bytes = Vec::new();
                let mut buffer = [0u8; 4096];
                let header_end = loop {
                    let count = socket.read(&mut buffer).await.unwrap();
                    assert_ne!(count, 0);
                    bytes.extend_from_slice(&buffer[..count]);
                    if let Some(index) = bytes.windows(4).position(|part| part == b"\r\n\r\n") {
                        break index + 4;
                    }
                };
                let headers = String::from_utf8_lossy(&bytes[..header_end]).to_string();
                let length = headers
                    .lines()
                    .find_map(|line| {
                        line.to_ascii_lowercase()
                            .strip_prefix("content-length:")
                            .map(|value| value.trim().parse::<usize>().unwrap())
                    })
                    .unwrap();
                while bytes.len() < header_end + length {
                    let count = socket.read(&mut buffer).await.unwrap();
                    assert_ne!(count, 0);
                    bytes.extend_from_slice(&buffer[..count]);
                }
                requests.push((
                    headers,
                    serde_json::from_slice::<Value>(&bytes[header_end..header_end + length])
                        .unwrap(),
                ));
                socket.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response_body}",response_body.len()).as_bytes()).await.unwrap();
            }
            requests
        });
        let base = format!("http://{address}/v1/projects/p/locations/us/publishers/google");
        let config = ImageGenerationConfig {
            enabled: true,
            kind: "video".into(),
            adapter: "gemini_veo".into(),
            model_id: "veo-fixture".into(),
            base_url: base,
            api_key: "fixture-access-token".into(),
            provider_name: "Fixture Veo".into(),
            save_directory: output.to_string_lossy().into_owned(),
            resolution: "720p".into(),
            aspect_ratio: "16:9".into(),
            duration: 8,
            ..Default::default()
        };
        let result = video_generate(
            &json!({"prompt":"A lake at dusk","first_frame":"data:image/png;base64,cG5n",
                "last_frame":"data:image/png;base64,cG5n",
                "reference_images":["data:image/png;base64,cG5n"]}),
            &cwd,
            config,
            None,
        )
        .await
        .unwrap();
        let requests = server.await.unwrap();
        let request_line = requests[0].0.lines().next().unwrap();
        assert!(
            request_line
                .contains("/v1/projects/p/locations/us/publishers/google/models/veo-fixture")
                && request_line.contains("predictLongRunning"),
            "{request_line}"
        );
        assert!(
            requests[0]
                .0
                .to_ascii_lowercase()
                .contains("authorization: bearer fixture-access-token")
        );
        assert_eq!(requests[0].1["instances"][0]["prompt"], "A lake at dusk");
        assert_eq!(requests[0].1["instances"][0]["image"]["bytesBase64Encoded"],"cG5n");
        assert_eq!(requests[0].1["instances"][0]["lastFrame"]["bytesBase64Encoded"],"cG5n");
        assert_eq!(
            requests[0].1["instances"][0]["referenceImages"][0]["image"]["bytesBase64Encoded"],
            "cG5n"
        );
        assert_eq!(requests[0].1["parameters"]["aspectRatio"], "16:9");
        assert_eq!(requests[0].1["parameters"]["resolution"], "720p");
        assert_eq!(
            requests[1].1["operationName"],
            "projects/p/locations/us/operations/op_123"
        );
        let file = result["videos"][0]["path"].as_str().unwrap();
        assert_eq!(tokio::fs::read(file).await.unwrap(), b"fixture-video");
        assert!(result["videos"][0]["url"].is_null());
        assert!(!result.to_string().contains("Zml4dHVyZS12aWRlbw=="));
    }

    #[tokio::test]
    async fn veo_cloud_storage_video_download_uses_authenticated_scoped_object_uri() {
        use tokio::{
            io::{AsyncReadExt, AsyncWriteExt},
            net::TcpListener,
        };
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut bytes = Vec::new();
            let mut buffer = [0u8; 2048];
            let end = loop {
                let count = socket.read(&mut buffer).await.unwrap();
                assert_ne!(count, 0);
                bytes.extend_from_slice(&buffer[..count]);
                if let Some(index) = bytes.windows(4).position(|part| part == b"\r\n\r\n") {
                    break index + 4;
                }
            };
            let headers = String::from_utf8_lossy(&bytes[..end]).to_ascii_lowercase();
            let body = b"downloaded-veo-video";
            socket.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",body.len()).as_bytes()).await.unwrap();
            socket.write_all(body).await.unwrap();
            headers
        });
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        let (bytes, mime) = download_gcs_video(
            &client,
            "gs://fixture-bucket/folder/generated.mp4",
            "fixture-oauth-token",
            &format!("http://{address}"),
            "video/mp4",
        )
        .await
        .unwrap();
        let headers = server.await.unwrap();
        assert!(headers.starts_with("get /fixture-bucket/folder/generated.mp4 "));
        assert!(headers.contains("authorization: bearer fixture-oauth-token"));
        assert_eq!(mime, "video/mp4");
        assert_eq!(bytes, b"downloaded-veo-video");
    }

    #[tokio::test]
    async fn openai_video_adapter_polls_job_and_obeys_managed_output_policy() {
        use tokio::{
            io::{AsyncReadExt, AsyncWriteExt},
            net::TcpListener,
        };
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().canonicalize().unwrap();
        let output = cwd.join("videos");
        tokio::fs::create_dir_all(&output).await.unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let mut requests = Vec::new();
            let replies = [
                (
                    "application/json",
                    r#"{"id":"video_job_1","status":"queued"}"#.as_bytes().to_vec(),
                ),
                (
                    "application/json",
                    r#"{"id":"video_job_1","status":"completed"}"#.as_bytes().to_vec(),
                ),
                ("video/mp4", b"openai-video-fixture".to_vec()),
            ];
            for (mime, body) in replies {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut bytes = Vec::new();
                let mut buffer = [0u8; 4096];
                let header_end = loop {
                    let count = socket.read(&mut buffer).await.unwrap();
                    assert_ne!(count, 0);
                    bytes.extend_from_slice(&buffer[..count]);
                    if let Some(index) = bytes.windows(4).position(|part| part == b"\r\n\r\n") {
                        break index + 4;
                    }
                };
                let headers = String::from_utf8_lossy(&bytes[..header_end]).to_string();
                if let Some(length) = headers.lines().find_map(|line| {
                    line.to_ascii_lowercase()
                        .strip_prefix("content-length:")
                        .map(|value| value.trim().parse::<usize>().unwrap())
                }) {
                    while bytes.len() < header_end + length {
                        let count = socket.read(&mut buffer).await.unwrap();
                        assert_ne!(count, 0);
                        bytes.extend_from_slice(&buffer[..count]);
                    }
                }
                requests.push((headers, bytes[header_end..].to_vec()));
                socket.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",body.len()).as_bytes()).await.unwrap();
                socket.write_all(&body).await.unwrap();
            }
            requests
        });
        let config = ImageGenerationConfig {
            enabled: true,
            kind: "video".into(),
            adapter: "openai_videos".into(),
            model_id: "video-fixture".into(),
            base_url: format!("http://{address}/v1"),
            provider_name: "Fixture Video".into(),
            save_directory: output.to_string_lossy().into_owned(),
            ..Default::default()
        };
        let prompt = json!({"prompt":"A river at sunset","duration":6,"reference_images":["data:image/png;base64,cG5n"]});
        let result = video_generate(
            &prompt,
            &cwd,
            config.clone(),
            Some((&|path| path.starts_with(&cwd), None)),
        )
        .await
        .unwrap();
        let requests = server.await.unwrap();
        assert!(requests[0].0.starts_with("POST /v1/videos "));
        assert!(String::from_utf8_lossy(&requests[0].1).contains("name=\"input_reference\""));
        assert!(
            requests[0]
                .1
                .windows(b"A river at sunset".len())
                .any(|part| part == b"A river at sunset")
        );
        assert!(requests[1].0.starts_with("GET /v1/videos/video_job_1 "));
        assert!(
            requests[2]
                .0
                .starts_with("GET /v1/videos/video_job_1/content ")
        );
        let file = result["videos"][0]["path"].as_str().unwrap();
        assert_eq!(
            tokio::fs::read(file).await.unwrap(),
            b"openai-video-fixture"
        );
        let denied = video_generate(&prompt, &cwd, config, Some((&|_| false, None)))
            .await
            .unwrap_err();
        assert!(
            denied
                .to_string()
                .contains("outside active write permissions")
        );
    }

    async fn image_endpoint() -> (String, tokio::task::JoinHandle<(String, Vec<u8>)>) {
        use tokio::{
            io::{AsyncReadExt, AsyncWriteExt},
            net::TcpListener,
        };
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let task = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut bytes = Vec::new();
            let mut buffer = [0u8; 4096];
            let end = loop {
                let n = socket.read(&mut buffer).await.unwrap();
                assert_ne!(n, 0);
                bytes.extend_from_slice(&buffer[..n]);
                if let Some(index) = bytes.windows(4).position(|value| value == b"\r\n\r\n") {
                    break index + 4;
                }
            };
            let headers = String::from_utf8_lossy(&bytes[..end]).to_string();
            let length = headers
                .lines()
                .find_map(|line| {
                    line.to_ascii_lowercase()
                        .strip_prefix("content-length:")
                        .map(|length| length.trim().parse::<usize>().unwrap())
                })
                .unwrap();
            while bytes.len() < end + length {
                let n = socket.read(&mut buffer).await.unwrap();
                assert_ne!(n, 0);
                bytes.extend_from_slice(&buffer[..n]);
            }
            let body = r#"{"data":[{"b64_json":"cG5n"}]}"#;
            socket.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).await.unwrap();
            (headers, bytes[end..end + length].to_vec())
        });
        (format!("http://{address}/v1"), task)
    }

    #[tokio::test]
    async fn image_generation_and_reference_edits_forward_nonpreset_sizes() {
        let directory = tempfile::tempdir().unwrap();
        for protocol in ["openai_images", "gateway_images", "gemini_images"] {
            for reference in [false, true] {
                let (base_url, task) = image_endpoint().await;
                let config = ImageGenerationConfig {
                    enabled: true,
                    base_url,
                    protocol: protocol.to_owned(),
                    model_id: "fixture-image".to_owned(),
                    api_key: "fixture-image-key".to_owned(),
                    supports_reference_images: true,
                    save_directory: directory.path().to_string_lossy().to_string(),
                    ..Default::default()
                };
                let mut args = json!({"prompt":"Lake","size":"1536X864"});
                if reference {
                    args["reference_images"] = json!(["data:image/png;base64,cG5n"]);
                }
                let result = imagegen_execute(&args, directory.path(), config)
                    .await
                    .unwrap();
                assert!(result["axhub_imagegen"].as_bool().unwrap());
                assert_eq!(
                    std::fs::read(result["images"][0]["path"].as_str().unwrap()).unwrap(),
                    b"png"
                );
                let (headers, body) = task.await.unwrap();
                if protocol == "gemini_images" {
                    assert!(headers.starts_with("POST /v1/models/fixture-image:generateContent "));
                    let body: Value = serde_json::from_slice(&body).unwrap();
                    assert_eq!(
                        body["generationConfig"]["imageConfig"],
                        json!({"imageSize":"2K","aspectRatio":"16:9"})
                    );
                    assert_eq!(
                        body["contents"][0]["parts"].as_array().unwrap().len(),
                        if reference { 2 } else { 1 }
                    );
                } else if reference {
                    assert!(headers.starts_with("POST /v1/images/edits "));
                    let body = String::from_utf8(body).unwrap();
                    assert!(body.contains("name=\"size\"\r\n\r\n1536x864"));
                    assert!(body.contains("name=\"image[]\""));
                } else {
                    assert!(headers.starts_with("POST /v1/images/generations "));
                    let body: Value = serde_json::from_slice(&body).unwrap();
                    assert_eq!(body["size"], "1536x864");
                    assert!(
                        body.get("aspect_ratio").is_none(),
                        "An implicit 1:1 ratio must not override explicit dimensions"
                    );
                }
            }
        }
    }

    #[test]
    fn strict_editor_preserves_line_endings_and_rejects_ambiguity() {
        assert_eq!(
            replace_exact("a\r\nb\r\n", "b", "c", false).unwrap(),
            "a\r\nc\r\n"
        );
        assert!(replace_exact("xx", "x", "y", false).is_err());
        assert_eq!(replace_exact("xx", "x", "y", true).unwrap(), "yy");
        assert!(replace_exact("a", "", "z", false).is_err());
    }
    #[test]
    fn tolerant_editor_requires_unique_match() {
        assert_eq!(
            replace_tolerant("  one\r\n  two\r\n", "one\ntwo", "three", false).unwrap(),
            "three\r\n"
        );
        assert!(replace_tolerant(" a\n a\n", "a", "b", false).is_err());
    }
    #[tokio::test]
    async fn claude_ls_lists_deterministic_workspace_entries_and_honors_ignores() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("src")).unwrap();
        std::fs::create_dir(dir.path().join("target")).unwrap();
        std::fs::write(dir.path().join("src").join("lib.rs"), "pub fn value() {}\n").unwrap();
        std::fs::write(
            dir.path().join("target").join("generated.rs"),
            "generated\n",
        )
        .unwrap();
        std::fs::write(dir.path().join("README.md"), "workspace\n").unwrap();
        let result = execute(
            "LS",
            &json!({"path":".","recursive":true,"ignore":["*.md"]}),
            dir.path(),
        )
        .await
        .unwrap();
        let entries = result["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0]["path"], "src");
        assert_eq!(entries[1]["path"], "src/lib.rs");
        assert!(!result["truncated"].as_bool().unwrap());

        let filtered = execute(
            "LS",
            &json!({"path":".","recursive":true,"ignore":["*.md","src"]}),
            dir.path(),
        )
        .await
        .unwrap();
        assert!(filtered["entries"].as_array().unwrap().is_empty());
        assert!(
            execute("LS", &json!({"path":"../"}), dir.path())
                .await
                .is_err()
        );
    }

    fn notebook_fixture() -> Value {
        json!({
            "cells":[
                {
                    "cell_type":"code","execution_count":4,"id":"code-cell",
                    "metadata":{"tags":["keep"]},
                    "outputs":[{"output_type":"stream","name":"stdout","text":["stale output\n"]}],
                    "source":["print('old')\n"]
                },
                {"cell_type":"markdown","id":"markdown-cell","metadata":{},"source":"## Notes\n"}
            ],
            "metadata":{"kernelspec":{"name":"python3"}},
            "nbformat":4,"nbformat_minor":5
        })
    }

    #[tokio::test]
    async fn notebook_read_edits_cells_and_preserves_notebook_metadata() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("analysis.ipynb");
        std::fs::write(
            &file,
            serde_json::to_vec_pretty(&notebook_fixture()).unwrap(),
        )
        .unwrap();
        let read = execute(
            "NotebookRead",
            &json!({"notebook_path":"analysis.ipynb"}),
            dir.path(),
        )
        .await
        .unwrap();
        assert_eq!(read["nbformat"], 4);
        assert_eq!(read["cells"][0]["cell_id"], "code-cell");
        assert_eq!(read["cells"][0]["source"], "print('old')\n");
        assert!(read["cells"][0].get("outputs").is_none());
        assert_eq!(
            execute(
                "NotebookRead",
                &json!({"notebook_path":"analysis.ipynb","cell_id":"markdown-cell"}),
                dir.path()
            )
            .await
            .unwrap()["cells"]
                .as_array()
                .unwrap()
                .len(),
            1
        );

        let replaced = execute(
            "NotebookEdit",
            &json!({"notebook_path":"analysis.ipynb","edit_mode":"replace","cell_id":"code-cell","new_source":"print('new')\n"}),
            dir.path(),
        )
        .await
        .unwrap();
        assert_eq!(replaced["cell_id"], "code-cell");
        let updated: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        assert_eq!(updated["metadata"]["kernelspec"]["name"], "python3");
        assert_eq!(updated["cells"][0]["metadata"]["tags"][0], "keep");
        assert_eq!(
            source_text(&updated["cells"][0]["source"]).unwrap(),
            "print('new')\n"
        );
        assert_eq!(updated["cells"][0]["outputs"], json!([]));
        assert!(updated["cells"][0]["execution_count"].is_null());
        execute(
            "NotebookEdit",
            &json!({"notebook_path":"analysis.ipynb","edit_mode":"replace","cell_id":"code-cell","cell_type":"markdown","new_source":"## Replaced\n"}),
            dir.path(),
        )
        .await
        .unwrap();
        let converted: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        assert_eq!(converted["cells"][0]["cell_type"], "markdown");
        assert_eq!(
            source_text(&converted["cells"][0]["source"]).unwrap(),
            "## Replaced\n"
        );
        assert!(converted["cells"][0].get("execution_count").is_none());
        assert!(converted["cells"][0].get("outputs").is_none());
        assert_eq!(converted["cells"][0]["metadata"]["tags"][0], "keep");
    }

    #[tokio::test]
    async fn notebook_insert_delete_and_failed_edits_are_atomic() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("analysis.ipynb");
        std::fs::write(
            &file,
            serde_json::to_vec_pretty(&notebook_fixture()).unwrap(),
        )
        .unwrap();
        let inserted = execute(
            "NotebookEdit",
            &json!({"notebook_path":"analysis.ipynb","edit_mode":"insert","cell_index":1,"cell_type":"code","new_source":"x = 1\n"}),
            dir.path(),
        )
        .await
        .unwrap();
        let id = inserted["cell_id"].as_str().unwrap();
        let inserted_book: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        assert_eq!(inserted_book["cells"].as_array().unwrap().len(), 3);
        assert_eq!(inserted_book["cells"][1]["cell_type"], "code");
        assert_eq!(inserted_book["cells"][1]["outputs"], json!([]));
        assert_eq!(
            source_text(&inserted_book["cells"][1]["source"]).unwrap(),
            "x = 1\n"
        );

        execute(
            "NotebookEdit",
            &json!({"notebook_path":"analysis.ipynb","edit_mode":"delete","cell_id":id}),
            dir.path(),
        )
        .await
        .unwrap();
        let after_delete: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        assert_eq!(after_delete["cells"].as_array().unwrap().len(), 2);

        let before_failure = std::fs::read(&file).unwrap();
        assert!(execute(
            "NotebookEdit",
            &json!({"notebook_path":"analysis.ipynb","edit_mode":"replace","cell_id":"missing","new_source":"bad"}),
            dir.path(),
        )
        .await
        .is_err());
        assert_eq!(std::fs::read(&file).unwrap(), before_failure);
        assert!(
            execute(
                "NotebookRead",
                &json!({"notebook_path":"analysis.ipynb","cell_id":"missing"}),
                dir.path(),
            )
            .await
            .is_err()
        );
        assert!(
            execute(
                "NotebookEdit",
                &json!({"notebook_path":"../outside.ipynb","edit_mode":"delete","cell_id":"x"}),
                dir.path(),
            )
            .await
            .is_err()
        );
    }

    #[tokio::test]
    async fn notebook_tools_reject_legacy_format_and_duplicate_cell_ids() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("notebook.ipynb");
        let legacy = json!({"cells":[],"nbformat":3,"nbformat_minor":0});
        let original = serde_json::to_vec_pretty(&legacy).unwrap();
        std::fs::write(&file, &original).unwrap();
        assert!(
            execute(
                "NotebookRead",
                &json!({"notebook_path":"notebook.ipynb"}),
                dir.path()
            )
            .await
            .is_err()
        );
        assert_eq!(std::fs::read(&file).unwrap(), original);

        let mut duplicate = notebook_fixture();
        duplicate["cells"][1]["id"] = json!("code-cell");
        std::fs::write(&file, serde_json::to_vec_pretty(&duplicate).unwrap()).unwrap();
        let original = std::fs::read(&file).unwrap();
        assert!(
            execute(
                "NotebookEdit",
                &json!({"notebook_path":"notebook.ipynb","edit_mode":"delete","cell_id":"code-cell"}),
                dir.path()
            )
            .await
            .is_err()
        );
        assert_eq!(std::fs::read(&file).unwrap(), original);
    }

    #[tokio::test]
    async fn multiedit_rolls_back_on_any_failure() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("sample.txt");
        std::fs::write(&file, "one two").unwrap();
        let args = json!({"file_path":"sample.txt","edits":[{"old_string":"one","new_string":"three"},{"old_string":"missing","new_string":"x"}]});
        assert!(execute("MultiEdit", &args, dir.path()).await.is_err());
        assert_eq!(std::fs::read_to_string(file).unwrap(), "one two");
    }
    #[tokio::test]
    async fn claude_and_dsh_tools_edit_real_files() {
        let dir = tempfile::tempdir().unwrap();
        execute(
            "Write",
            &json!({"file_path":"a.txt","content":"hello\n"}),
            dir.path(),
        )
        .await
        .unwrap();
        execute(
            "Edit",
            &json!({"file_path":"a.txt","old_string":"hello","new_string":"world"}),
            dir.path(),
        )
        .await
        .unwrap();
        execute(
            "search_replace",
            &json!({"file_path":"a.txt","old_string":"world","new_string":"ready"}),
            dir.path(),
        )
        .await
        .unwrap();
        let result = execute("Read", &json!({"file_path":"a.txt"}), dir.path())
            .await
            .unwrap();
        assert_eq!(result["content"], "1\tready");
    }
}

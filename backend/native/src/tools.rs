use anyhow::{Context, Result, bail};
use regex::RegexBuilder;
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::Duration,
};

static EDIT_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
const MAX_READ: u64 = 8 * 1024 * 1024;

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
            match Box::pin(execute(n, &call["arguments"], cwd)).await {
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

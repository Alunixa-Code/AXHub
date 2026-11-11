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

//! An Antigravity worker's fences and its own agy folder, which makes agy ask Brigadier first.

use super::super::cli_home;
use super::control::{account_flags, own};
use crate::Run;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// `agy acp`'s folder flags: a worker's own folder, else an isolated account's home, if any.
pub fn run_flags(spec: &Run, resume: Option<&str>) -> Result<Vec<String>, String> {
    let fences = fences(&spec.dir);
    if fences.is_empty() {
        return Ok(account_flags(spec));
    }
    let home = worker_home(spec, &fences, resume)?;
    Ok(vec![
        "--gemini-dir".into(),
        home.display().to_string(),
        "--app-data-dir".into(),
        "antigravity-acp".into(),
    ])
}

/// A worker's own agy folder, in its session folder, as each start leaves it: agy reads only the
/// settings.json there, and ignores `--settings`. Its login, rule files and `config` (MCP servers,
/// skills, hooks) are its account's; its settings a copy where agy asks before every command and
/// every write in a fenced folder, and allows none by rule, so the worker guard judges each.
fn worker_home(spec: &Run, fences: &[PathBuf], resume: Option<&str>) -> Result<PathBuf, String> {
    let from = cli_home(spec, ".gemini", "");
    let home = crate::os::unindex(&spec.dir, "antigravity");
    let app = home.join("antigravity-acp");
    std::fs::create_dir_all(&app)
        .map_err(|e| format!("Antigravity worker couldn't create {}: {e}", app.display()))?;
    for name in ["AGENTS.md", "GEMINI.md", "config"] {
        let (to, at) = (from.join(name), home.join(name));
        if to.exists() && at.symlink_metadata().is_err() {
            #[cfg(unix)]
            let _ = std::os::unix::fs::symlink(&to, &at);
            #[cfg(windows)]
            let _ = match to.is_dir() {
                true => crate::os::junction(&to, &at),
                false => std::fs::hard_link(&to, &at),
            };
        }
    }
    if let Some(token) = own(&from, "antigravity-oauth-token") {
        let _ = std::fs::copy(token, app.join("antigravity-oauth-token"));
    }
    let mut settings = read_settings(&from)?;
    settings["toolPermission"] = "request-review".into();
    settings["enableTerminalSandbox"] = false.into();
    if !settings["permissions"].is_object() {
        settings["permissions"] = json!({});
    }
    let rules = &mut settings["permissions"];
    let mut ask: Vec<Value> = rules["ask"].as_array().cloned().unwrap_or_default();
    ask.extend(
        fences
            .iter()
            .map(|f| format!("write_file({})", f.display()).into()),
    );
    ask.push("command(*)".into());
    rules["ask"] = ask.into();
    rules.as_object_mut().map(|r| r.remove("allow"));
    let dst = app.join("settings.json");
    crate::write_atomic(&dst, settings.to_string().as_bytes())
        .map_err(|e| format!("Antigravity worker couldn't save {}: {e}", dst.display()))?;
    if let Some(id) = resume {
        migrate_resume(spec, &from, &app, id)?;
    }
    Ok(home)
}

/// Reads the account's `settings.json`, stripping any UTF-8 BOM as `agy` does and surfacing read
/// or parse errors instead of silently discarding account settings.
fn read_settings(from: &Path) -> Result<Value, String> {
    let Some(path) = own(from, "settings.json") else {
        return Ok(json!({}));
    };
    let raw = std::fs::read(&path)
        .map_err(|e| format!("Antigravity worker couldn't read {}: {e}", path.display()))?;
    let body = raw.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&raw);
    let value: Value = serde_json::from_slice(body)
        .map_err(|e| format!("Antigravity worker couldn't parse {}: {e}", path.display()))?;
    if !value.is_object() {
        return Err(format!(
            "Antigravity worker expected a JSON object in {}",
            path.display()
        ));
    }
    Ok(value)
}

/// Copies an existing worker conversation from its previous account store into `app` once, leaving
/// the source files untouched, so workers created before per-worker folders keep native resume.
fn migrate_resume(spec: &Run, from: &Path, app: &Path, id: &str) -> Result<(), String> {
    if id.is_empty()
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return Ok(());
    }
    let dst_convs = app.join("conversations");
    let dst_db = dst_convs.join(format!("{id}.db"));
    if dst_db.exists() {
        return Ok(());
    }
    let order = if spec.account.is_some() {
        ["antigravity-acp", "antigravity-cli"]
    } else {
        ["antigravity-cli", "antigravity-acp"]
    };
    let Some(src_app) = order
        .into_iter()
        .map(|name| from.join(name))
        .find(|dir| dir.join("conversations").join(format!("{id}.db")).is_file())
    else {
        return Ok(());
    };
    let fail = |p: &Path, e: std::io::Error| {
        format!("Antigravity worker couldn't copy {}: {e}", p.display())
    };
    for (dir, file) in [
        ("annotations", format!("{id}.pbtxt")),
        ("implicit", format!("{id}.pb")),
    ] {
        let src = src_app.join(dir).join(&file);
        if src.is_file() {
            let to = app.join(dir);
            std::fs::create_dir_all(&to).map_err(|e| fail(&to, e))?;
            std::fs::copy(&src, to.join(&file)).map_err(|e| fail(&src, e))?;
        }
    }
    let src_brain = src_app.join("brain").join(id);
    if src_brain.is_dir() {
        copy_dir(&src_brain, &app.join("brain").join(id)).map_err(|e| fail(&src_brain, e))?;
    }
    std::fs::create_dir_all(&dst_convs).map_err(|e| fail(&dst_convs, e))?;
    let src_db = src_app.join("conversations").join(format!("{id}.db"));
    let tmp = dst_convs.join(format!(".{id}.{}.tmp", brigadier_frames::system::uuid()));
    let copy_db = || -> Result<(), String> {
        std::fs::copy(&src_db, &tmp).map_err(|e| fail(&src_db, e))?;
        for suffix in ["-wal", "-shm"] {
            let src = src_app
                .join("conversations")
                .join(format!("{id}.db{suffix}"));
            let dst = dst_convs.join(format!("{id}.db{suffix}"));
            if src.is_file() {
                std::fs::copy(&src, &dst).map_err(|e| fail(&src, e))?;
            } else {
                let _ = std::fs::remove_file(&dst);
            }
        }
        crate::os::trash::rename_with_retry(&tmp, &dst_db).map_err(|e| fail(&dst_db, e))
    };
    let res = copy_db();
    if res.is_err() {
        let _ = std::fs::remove_file(&tmp);
        for suffix in ["-wal", "-shm"] {
            let _ = std::fs::remove_file(dst_convs.join(format!("{id}.db{suffix}")));
        }
    }
    res
}

fn copy_dir(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        let to = dst.join(entry.file_name());
        if kind.is_dir() {
            copy_dir(&entry.path(), &to)?;
        } else if kind.is_file() {
            std::fs::copy(entry.path(), to)?;
        }
    }
    Ok(())
}

/// The folders a worker's session `dir` is fenced off: its sessions' folder (its own worktree in
/// it), its lead's checkout and its project's main one, as the worker guard bounds them. None for
/// any other session.
pub fn fences(dir: &Path) -> Vec<PathBuf> {
    let Some(link) = std::fs::read(dir.join("worker.json")).ok() else {
        return vec![];
    };
    let link: Value = serde_json::from_slice(&link).unwrap_or_default();
    let (Some(sessions), Some(id)) = (dir.parent(), dir.file_name()) else {
        return vec![];
    };
    let Some(data) = sessions.parent() else {
        return vec![];
    };
    let lead = (link["parent"].as_str()).and_then(|p| crate::load(data, p).ok());
    let spec = crate::load(data, &id.to_string_lossy()).ok();
    let repo = (spec.and_then(|s| s.project)).and_then(|p| crate::projects::get(data, &p).ok());
    let all = [sessions.to_path_buf()].into_iter();
    let all = all.chain(lead.map(|l| PathBuf::from(l.cwd)));
    let all = all.chain(repo.map(|r| PathBuf::from(r.folder)));
    all.map(|p| brigadier_frames::canonical(&p).unwrap_or(p))
        .collect()
}

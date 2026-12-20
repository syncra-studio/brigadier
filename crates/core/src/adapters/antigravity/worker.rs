//! An Antigravity worker's fences and its own agy folder, which makes agy ask Brigadier first.

use super::control::{account_flags, own};
use super::super::cli_home;
use crate::Spec;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// `agy acp`'s folder flags: a worker's own folder, else an isolated account's home, if any.
pub fn run_flags(spec: &Spec) -> Vec<String> {
    let fences = fences(&spec.dir);
    if fences.is_empty() {
        return account_flags(spec);
    }
    let home = worker_home(spec, &fences);
    vec![
        "--gemini-dir".into(),
        home.display().to_string(),
        "--app-data-dir".into(),
        "antigravity-acp".into(),
    ]
}

/// A worker's own agy folder, in its session folder, as each start leaves it: agy reads only the
/// settings.json there, and ignores `--settings`. Its login, rule files and `config` (MCP servers,
/// skills, hooks) are its account's; its settings a copy where agy asks before every command and
/// every write in a fenced folder, and allows none by rule, so the worker guard judges each.
fn worker_home(spec: &Spec, fences: &[PathBuf]) -> PathBuf {
    let from = cli_home(spec, ".gemini", "");
    let home = spec.dir.join("antigravity");
    let app = home.join("antigravity-acp");
    let _ = std::fs::create_dir_all(&app);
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
    let saved = own(&from, "settings.json").and_then(|p| std::fs::read(p).ok());
    let mut settings: Value = (saved.and_then(|b| serde_json::from_slice(&b).ok()))
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}));
    settings["toolPermission"] = "request-review".into();
    settings["enableTerminalSandbox"] = false.into();
    if !settings["permissions"].is_object() {
        settings["permissions"] = json!({});
    }
    let rules = &mut settings["permissions"];
    let mut ask: Vec<Value> = rules["ask"].as_array().cloned().unwrap_or_default();
    ask.extend(fences.iter().map(|f| format!("write_file({})", f.display()).into()));
    ask.push("command(*)".into());
    rules["ask"] = ask.into();
    rules.as_object_mut().map(|r| r.remove("allow"));
    let _ = std::fs::write(app.join("settings.json"), settings.to_string());
    home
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


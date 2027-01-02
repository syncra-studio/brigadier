//! What a plugin's `SessionStart` hooks print (code.claude.com/docs/en/hooks), run for a chat on
//! another agent: Claude runs its own.

use crate::Run;
use crate::adapters::own_home;
use brigadier_frames::system;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::AtomicBool;

pub(super) const EVENT: &str = "SessionStart";
/// The most a hook's words add, as Claude caps them.
const MOST: usize = 10_000;
/// The longest a chat's start waits for each hook.
const SECS: u64 = 10;

pub(super) fn begins(run: &Run, id: &str, root: &Path) -> Vec<String> {
    let input = json!({"session_id": run.id, "cwd": run.cwd, "hook_event_name": EVENT, "source": "startup"});
    let hooks = hooks(root);
    let say = |hook: &Value| said(run, id, root, hook, &input.to_string());
    // All at once, as Claude runs them.
    std::thread::scope(|s| {
        let all: Vec<_> = hooks.iter().map(|h| s.spawn(move || say(h))).collect();
        all.into_iter()
            .filter_map(|t| t.join().ok().flatten())
            .collect()
    })
}

/// Its commands for a fresh conversation, in its `hooks/hooks.json` and what its manifest names.
pub(super) fn hooks(root: &Path) -> Vec<Value> {
    let read = |path: PathBuf| -> Value {
        serde_json::from_slice(&std::fs::read(path).unwrap_or_default()).unwrap_or_default()
    };
    let named = match read(root.join(".claude-plugin/plugin.json"))["hooks"].take() {
        Value::Array(all) => all,
        one => vec![one],
    };
    let files = [json!("./hooks/hooks.json")].into_iter().chain(named);
    let fresh = |g: &&Value| {
        let on = g["matcher"].as_str().unwrap_or("");
        matches!(on, "" | "*") || on.split('|').any(|m| m.trim() == "startup")
    };
    let mut all = vec![];
    for file in files {
        let file = file.as_str().map_or(file.clone(), |f| read(root.join(f)));
        let events = if file["hooks"].is_object() {
            &file["hooks"]
        } else {
            &file
        };
        let groups = events[EVENT].as_array().into_iter().flatten();
        for h in groups
            .filter(fresh)
            .flat_map(|g| g["hooks"].as_array().into_iter().flatten())
        {
            if h["type"] == "command" && !all.contains(h) {
                all.push(h.clone());
            }
        }
    }
    all
}

/// What one prints for the agent: its `additionalContext`, or its plain words. None if it fails.
fn said(run: &Run, id: &str, root: &Path, hook: &Value, input: &str) -> Option<String> {
    let kept = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '-');
    let data = own_home(".claude").join("plugins/data");
    let vars = [
        ("CLAUDE_PLUGIN_ROOT", root.to_path_buf()),
        (
            "CLAUDE_PLUGIN_DATA",
            data.join(id.replace(|c| !kept(c), "-")),
        ),
        ("CLAUDE_PROJECT_DIR", PathBuf::from(&run.cwd)),
    ];
    let fill = |text: &str| {
        (vars.iter()).fold(text.to_string(), |t, (name, path)| {
            t.replace(&format!("${{{name}}}"), &path.display().to_string())
        })
    };
    let line = fill(hook["command"].as_str()?);
    let mut command = match hook["args"].as_array() {
        Some(args) => {
            let mut c = Command::new(line);
            c.args(args.iter().filter_map(Value::as_str).map(fill));
            c
        }
        None => {
            let mut c = Command::new(shell()?);
            c.arg("-c").arg(line);
            c
        }
    };
    command.envs(vars).current_dir(&run.cwd);
    let secs = hook["timeout"].as_u64().unwrap_or(SECS).clamp(1, SECS);
    let out = system::run_fed(&mut command, secs, &AtomicBool::new(false), Some(input))
        .inspect_err(|e| eprintln!("{id}'s start command: {e}"))
        .ok()?;
    if !out.status.success() {
        eprintln!("{id}'s start command failed: {}", out.status);
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let text = match serde_json::from_str::<Value>(&text) {
        Ok(v) if v.is_object() => v["hookSpecificOutput"]["additionalContext"]
            .as_str()
            .unwrap_or("")
            .to_string(),
        _ => text,
    };
    (!text.is_empty()).then(|| text.chars().take(MOST).collect())
}

/// The shell Claude gives a hook's line: on Windows Git Bash, none without it.
fn shell() -> Option<PathBuf> {
    if !cfg!(windows) {
        return Some("/bin/sh".into());
    }
    std::env::split_paths(&std::env::var_os("PATH")?).find_map(|dir| {
        let git = dir.join("git.exe").is_file();
        let bash = dir.parent()?.join("bin/bash.exe");
        (git && bash.is_file()).then_some(bash)
    })
}

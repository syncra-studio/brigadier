//! The try-it offer [archived-bench D34]: a tool this project never used (browser, computer use,
//! sim) is offered by its lead once when a task fits it, until the user tries it or says Not now
//! twice. `data/projects/<id>/offers.json` keeps each: "tried", or how many Not nows.

use serde_json::{Value, json};
use std::path::{Path, PathBuf};

const TOOLS: [&str; 3] = ["browser", "computer", "sim"];

fn file(data: &Path, me: &str) -> Option<PathBuf> {
    let project = brigadier_core::load(data, me).ok()?.project?;
    Some(brigadier_core::projects::dir(data, &project).join("offers.json"))
}

fn read(path: &Path) -> Value {
    (std::fs::read(path).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_else(|| json!({}))
}

fn write(path: &Path, v: &Value) {
    let _ = std::fs::create_dir_all(path.parent().unwrap_or(path));
    let _ = std::fs::write(path, v.to_string());
}

/// A session of the project ran the tool (`args[0]`), not only its help, and it answered: tried,
/// never offered again.
pub fn used(data: &Path, me: &str, args: &[String], reply: &Value) {
    let tool = args[0].as_str();
    let help = args.get(1).is_none_or(|a| a == "help") || args.iter().any(|a| a == "--help");
    let Some(path) = file(data, me).filter(|_| reply["ok"] == true && !help) else {
        return;
    };
    let mut v = read(&path);
    if v[tool] != "tried" {
        v[tool] = "tried".into();
        write(&path, &v);
    }
}

/// `brigadier offer <tool> no`: the user said Not now to its card.
pub fn agent(data: &Path, me: &str, args: &[String]) -> Value {
    let tool = args.get(1).map(String::as_str).unwrap_or("");
    if !TOOLS.contains(&tool) || args.get(2).is_none_or(|a| a != "no") {
        return json!({"ok": false, "error": "usage: brigadier offer browser|computer|sim no (the user said Not now)"});
    }
    let Some(path) = file(data, me) else {
        return json!({"ok": false, "error": "this session has no project"});
    };
    let mut v = read(&path);
    if v[tool] != "tried" {
        v[tool] = (v[tool].as_u64().unwrap_or(0) + 1).into();
        write(&path, &v);
    }
    json!({"ok": true})
}

/// A lead's line in `brigadier instructions`, while a tool is still untried and not declined twice.
pub fn line(session: &Path) -> Option<String> {
    let (me, data) = (session.file_name()?.to_str()?, session.parent()?.parent()?);
    // A worker or a reviewer has its link; only a lead offers.
    if session.join("worker.json").exists() {
        return None;
    }
    let v = read(&file(data, me)?);
    let left: Vec<&str> = (TOOLS.iter().copied())
        .filter(|t| v[*t] != "tried" && v[*t].as_u64().unwrap_or(0) < 2)
        .collect();
    (!left.is_empty()).then(|| {
        format!(
            "\nNot yet tried in this project: {}. When a task fits one and you haven't used it here, offer it once in your reply: one line on what you'd check with it yourself, and a card with Try it / Not now. On Not now, run `brigadier offer <tool> no`. Computer use is off until the user turns it on in Settings › Computer use: its Try it says so first.\n",
            left.join(", ")
        )
    })
}

//! Each board agent's line as it works, from its first second: its newest call in words, the
//! board's own commands saying theirs.

use brigadier_core::board;
use brigadier_core::{self as core};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Mutex;

/// Each agent's newest call already on its line, by worker id.
static SEEN: Mutex<BTreeMap<String, String>> = Mutex::new(BTreeMap::new());
const MAX: usize = 60;

/// The daemon's pass over worker `id`'s changed row: its line on its lead's board, if it's on it.
pub(crate) fn pass(data: &Path, id: &str, row: &Value) {
    let w = &row["worker"];
    let Some(parent) = w["parent"].as_str() else {
        return;
    };
    let dir = core::session_dir(data, parent);
    if !board::path(&dir).exists() {
        return;
    }
    let now = &w["now"];
    let line = match now["id"].as_str() {
        Some(call) => {
            let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
            if seen.get(id).is_some_and(|c| c == call) {
                return;
            }
            seen.insert(id.into(), call.into());
            words(now)
        }
        // Up and reading its brief: no longer Starting.
        None if row["state"] == "working" => Some("Reading the brief".into()),
        None => None,
    };
    let Some(line) = line else {
        return;
    };
    let first = now["id"].is_null();
    let _ = board::update(&dir, |b| {
        let a = (b.agent_mut(id))
            .filter(|a| matches!(a.state.as_str(), "working" | "idle"))
            .filter(|a| !first || a.line == "Starting")
            .filter(|a| a.line != line)
            .ok_or("")?;
        (a.state, a.line) = ("working".into(), line.clone());
        Ok(())
    });
}

/// A call as the board says it: what the agent said it does, else its kind and file.
fn words(call: &Value) -> Option<String> {
    let s = |k: &str| call[k].as_str().unwrap_or("").trim();
    // The board's own commands set their agent's line themselves.
    if s("input").contains("brigadier mockup") || s("command").contains("brigadier mockup") {
        return None;
    }
    let file = || {
        s("input")
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or("")
            .to_string()
    };
    let line = match s("step") {
        "run" | "agent" if !s("description").is_empty() => s("description").to_string(),
        "run" => "Running a command".into(),
        "agent" => "Running a helper".into(),
        "read" => format!("Reading {}", file()),
        "edit" => format!("Editing {}", file()),
        "list" => format!("Looking through {}", file()),
        "search" => "Searching the code".into(),
        "web" => "Searching the web".into(),
        _ => "Working".into(),
    };
    let mut line = line.trim().to_string();
    if let Some(c) = line.get(..1) {
        line.replace_range(..1, &c.to_uppercase());
    }
    if line.chars().count() > MAX {
        line = line.chars().take(MAX - 1).collect::<String>() + "…";
    }
    Some(line)
}

//! Each board agent's line as it works, from its first second: its own words, else its newest call, the
//! board's own commands saying theirs.

use brigadier_core::board;
use brigadier_core::{self as core};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Mutex;

/// Each agent's newest call and words already on its line, by worker id.
static SEEN: Mutex<BTreeMap<String, (String, String)>> = Mutex::new(BTreeMap::new());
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
    // A call's file comes after its start: its line then says it.
    let call = (now["id"].as_str()).map(|c| format!("{c} {}", now["input"].as_str().unwrap_or("")));
    let call = call.unwrap_or_default();
    let said = w["saying"].as_str().unwrap_or("");
    let line = {
        let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
        let last = seen.entry(id.into()).or_default();
        let (called, spoke) = (last.0 != call, last.1 != said);
        *last = (call.clone(), said.into());
        if spoke && !said.is_empty() {
            Some(sentence(said))
        } else if called && !call.is_empty() {
            words(now)
        } else if call.is_empty() && said.is_empty() && row["state"] == "working" {
            // Up and reading its brief: no longer Starting.
            Some("Reading the brief".into())
        } else {
            None
        }
    };
    let Some(line) = line.filter(|l| !l.is_empty()) else {
        return;
    };
    let first = call.is_empty() && said.is_empty();
    let _ = board::update(&dir, |b| {
        // A finished frame's line stays on its end.
        let frame = b.agent(id).and_then(|a| b.frame(&a.frame));
        if frame.is_some_and(|f| f.state == "ready") {
            return Err(String::new());
        }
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
    // A plain file name, never a frame folder, a glob or a piped command.
    let file = || {
        let name = s("input").split_whitespace().next().unwrap_or("");
        let name = name
            .trim_end_matches(['/', '\\'])
            .rsplit(['/', '\\'])
            .next();
        let frame = |n: &str| {
            n.strip_prefix('f')
                .is_some_and(|d| d.parse::<u32>().is_ok())
        };
        match name.filter(|n| !n.is_empty() && !frame(n) && !n.contains(['*', '?'])) {
            Some(n) => n.to_string(),
            None => "its files".into(),
        }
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
    Some(fit(&line))
}

/// The first sentence of what an agent just said.
fn sentence(said: &str) -> String {
    let line = said.trim().lines().next().unwrap_or("");
    let line = line.split(". ").next().unwrap_or("");
    fit(&line.trim_end_matches(['.', ':']).replace(['`', '*'], ""))
}

fn fit(line: &str) -> String {
    let mut line = line.trim().to_string();
    if let Some(c) = line.get(..1) {
        line.replace_range(..1, &c.to_uppercase());
    }
    if line.chars().count() > MAX {
        line = line.chars().take(MAX - 1).collect::<String>() + "…";
    }
    line
}

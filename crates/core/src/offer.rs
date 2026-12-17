//! The try-it offer [archived-bench D34; D9]: a tool this project never used (computer use, sim) is
//! offered by its lead once when a task fits it, until the user tries it or says Not now twice.
//! The browser isn't offered: a lead whose task fits it takes a quick look in its own tab and says
//! so [archived-bench D95]. `data/projects/<id>/offers.json` keeps each: "tried", or how many Not
//! nows. The line is in the lead's launch text; Brigadier keeps the card's answer itself.

use serde_json::{Value, json};
use std::path::{Path, PathBuf};

pub const TOOLS: [&str; 2] = ["computer", "sim"];

/// Session `me`'s project's offers file.
pub fn file(data: &Path, me: &str) -> Option<PathBuf> {
    let project = crate::load(data, me).ok()?.project?;
    Some(crate::projects::dir(data, &project).join("offers.json"))
}

pub fn read(path: &Path) -> Value {
    (std::fs::read(path).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_else(|| json!({}))
}

/// A lead's line in its launch text, while a tool is still untried and not declined twice.
pub fn line(session: &Path) -> Option<String> {
    let (me, data) = (session.file_name()?.to_str()?, session.parent()?.parent()?);
    let v = read(&file(data, me)?);
    let left: Vec<&str> = (TOOLS.iter().copied())
        .filter(|t| v[*t] != "tried" && v[*t].as_u64().unwrap_or(0) < 2)
        // Linux has no computer use to try.
        .filter(|t| *t != "computer" || !cfg!(target_os = "linux"))
        // Simulators already set up are there to use, not to try.
        .filter(|t| *t != "sim" || !crate::mods::simulators_ready(data))
        .collect();
    let mut out = String::new();
    if v["browser"] != "tried" {
        out += "\n\nThe browser isn't used in this project yet: when a task fits a quick look, check the page in your own tab and say so in one line.";
    }
    if !left.is_empty() {
        out += &format!(
            "\n\nNot yet tried in this project: {}. When a task fits one, offer it once in your reply: one line on what you'd check with it, and a card with Try it / Not now. Brigadier keeps the answer; Try it on computer use opens its Settings switch, on sim Extensions › Simulators.",
            left.join(", ")
        );
    }
    (!out.is_empty()).then_some(out)
}

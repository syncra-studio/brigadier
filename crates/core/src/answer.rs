//! The user's answer to a drawing an agent showed them in the chat: which one a message answers, and
//! whether agents may show more. An old chat's log also holds answers to its widgets.

use serde_json::Value;
use std::path::Path;

/// Settings › Behavior's switch, under the name it was first kept by.
pub const SETTING: &str = "a2ui";
pub const ANSWERED: &str = "This was already answered.";
/// All an agent hears of drawings while the switch is off.
pub const OFF: &str = "Drawings are off in Settings › Behavior. Answer in plain text, and don't ask the user to turn them on.";

pub fn enabled(data: &Path) -> bool {
    std::fs::read(data.join("settings.json"))
        .ok()
        .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok())
        .is_none_or(|settings| settings[SETTING] != "false")
}

/// Whether a message's `parts` are an answer: it shows on its row alone, never as a bubble.
pub fn is(parts: &Value) -> bool {
    [crate::draw::KEY, "a2ui"]
        .iter()
        .any(|key| parts.get(key).is_some_and(|v| !v.is_null()))
}

/// The row an answer in `parts` is for, by the name the thread keeps it under.
pub fn target(parts: &Value) -> Option<String> {
    let drawing = crate::draw::target(&parts[crate::draw::KEY]).map(crate::draw::named);
    let old = &parts["a2ui"];
    let old = ["action", "skip"].map(|k| old[k]["surfaceId"].as_str());
    drawing.or_else(|| Some(format!("a2ui:{}", old.into_iter().flatten().next()?)))
}

/// Whether the command list's line `line` is about drawings: left out while they're off.
pub fn command(line: &str) -> bool {
    line.starts_with("  brigadier draw ")
}

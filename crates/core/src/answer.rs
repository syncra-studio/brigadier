//! The user's answer to what an agent showed them in the chat, a widget or a drawing: which one a
//! message answers, and whether agents may show more. The lock, the delivery and a retry are one
//! path for both (`thread/claims`).

use serde_json::Value;
use std::path::Path;

/// Settings › General's switch, for widgets and drawings alike.
pub const SETTING: &str = "a2ui";
pub const ANSWERED: &str = "This was already answered.";
/// All an agent hears of widgets and drawings while the switch is off.
pub const OFF: &str = "Widgets and drawings are off in Settings › General. Answer in plain text, and don't ask the user to turn them on.";

pub fn enabled(data: &Path) -> bool {
    std::fs::read(data.join("settings.json"))
        .ok()
        .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok())
        .is_none_or(|settings| settings[SETTING] != "false")
}

/// Whether a message's `parts` are an answer: it shows on its row alone, never as a bubble.
pub fn is(parts: &Value) -> bool {
    [crate::draw::KEY, crate::a2ui::KEY]
        .iter()
        .any(|key| parts.get(key).is_some_and(|v| !v.is_null()))
}

/// The row an answer in `parts` is for, by the name the thread keeps it under.
pub fn target(parts: &Value) -> Option<String> {
    let drawing = crate::draw::target(&parts[crate::draw::KEY]).map(crate::draw::named);
    drawing.or_else(|| Some(format!("a2ui:{}", crate::a2ui::target(&parts["a2ui"])?)))
}

/// Whether the command list's line `line` is about widgets or drawings: left out while they're off.
pub fn command(line: &str) -> bool {
    ["  brigadier a2ui ", "  brigadier draw "]
        .iter()
        .any(|s| line.starts_with(s))
}

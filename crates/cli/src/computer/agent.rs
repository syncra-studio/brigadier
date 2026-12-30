//! An agent's `brigadier computer …`: refused on Linux and on a device's window outside Brigadier,
//! else run (verbs.rs).

use super::verbs;
use brigadier_core::adapters::guard::{asked, device};
use serde_json::Value;
use std::path::{Path, PathBuf};

/// An agent's `brigadier computer …`. Linux has no helper: said first.
pub fn agent(
    data: &Path,
    me: &str,
    args: &[String],
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
) -> Value {
    if let Some(no) = verbs::precheck(data, args) {
        return no;
    }
    if let Some(no) = outside(data, me, args) {
        return no;
    }
    verbs::agent(data, me, args, rows, here)
}

/// Apple's Simulator or Device Hub, or the emulator's window, is `brigadier sim`'s, unless the
/// user asked for it [D21]: an `open` or `read` of one by its name, its path or its pid.
/// shortcut: a run's steps and the other verbs act in the app last read or opened, which passed
/// here; upgrade if one reaches another app.
fn outside(data: &Path, me: &str, args: &[String]) -> Option<Value> {
    let named = crate::routing::asked::without_asked(args);
    if !matches!(named.get(1).map(String::as_str), Some("open" | "read")) {
        return None;
    }
    // An app's path, else its name up to a url, a path or a flag.
    let mut words = named.iter().skip(2).peekable();
    let app = match words.peek() {
        Some(path) if path.starts_with('/') => path.to_string(),
        _ => words
            .take_while(|a| !a.starts_with("--") && !a.contains("://") && !a.starts_with('/'))
            .cloned()
            .collect::<Vec<_>>()
            .join(" "),
    };
    // A pid names one app: its program, `…/Simulator.app/Contents/MacOS/Simulator`.
    let program = (app.parse::<i32>().ok()).and_then(brigadier_frames::procs::exe);
    let path = program.unwrap_or_else(|| PathBuf::from(&app));
    let name = path
        .file_name()
        .map_or(app.clone(), |n| n.to_string_lossy().into());
    if !(device::outside_app(&name) && crate::mods::simulators_on(data)) {
        return None;
    }
    let way = device::sim_verbs(&["show", "snapshot", "tap", "type"]);
    let quote = crate::routing::asked::quote(args);
    let dir = brigadier_core::session_dir(data, me);
    let why = device::outside(&name, &way);
    asked::unless(&why, quote.as_slice(), asked::FLAG, Some(&dir))
        .map(|why| crate::agent::refuse(&why))
}

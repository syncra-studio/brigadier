//! Each board agent's plain status line ("Drawing", "Building", "Built"), with no step names or
//! models, and a build whose start was lost told as failed.

use brigadier_core::board::{self, Agent};
use brigadier_core::{self as core};
use serde_json::Value;
use std::path::Path;

/// Whether an agent's line stays on its end: its page is ready, or its build is in.
fn ended(a: &Agent) -> bool {
    match a.role.as_str() {
        "designer" => a.line == "Ready",
        "builder" => a.state == "idle",
        _ => false,
    }
}

/// The daemon's pass over session `id`'s changed row: keeps a working agent's plain status word
/// ("Drawing" or "Building"). On the board's own chat, a build no builder joined has failed, and a
/// round nobody draws ends.
pub(crate) fn pass(data: &Path, id: &str, row: &Value) {
    let Some(parent) = row["worker"]["parent"].as_str() else {
        super::build::lost(data, id);
        if row["running"] != true {
            super::rounds::left(data, id);
        }
        return;
    };
    let dir = core::session_dir(data, parent);
    if !board::path(&dir).exists() {
        return;
    }
    if row["running"] != true {
        return;
    }
    let _ = board::update_on(
        &dir,
        |b| b.agent(id).is_some(),
        |b| {
            let a = (b.agent_mut(id))
                .filter(|a| matches!(a.state.as_str(), "working" | "idle" | "waiting") && !ended(a))
                .ok_or("")?;
            let line = if a.role == "builder" {
                "Building"
            } else {
                "Drawing"
            };
            if a.state == "working" && a.line == line {
                return Err(String::new());
            }
            (a.state, a.line) = ("working".into(), line.into());
            Ok(())
        },
    );
}

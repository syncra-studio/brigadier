//! Each board agent's plain status line ("Drawing", "Building", "Built"), with no step names or
//! models, plus placing a builder held at a usage limit before it joins the board.

use brigadier_core::board::{self, Agent, Board};
use brigadier_core::{self as core};
use serde_json::Value;
use std::path::Path;

/// How a builder's brief names where its mockup is.
pub(super) const BOARD: &str = "from the Mockups board";

/// Whether `brief` is a mockup builder's.
pub(crate) fn builds(brief: &str) -> bool {
    brief.contains(BOARD)
}

/// Whether an agent's line stays on its end: its page is ready, or its build is in.
fn ended(a: &Agent) -> bool {
    match a.role.as_str() {
        "designer" => a.line == "Ready",
        "builder" => a.state == "idle",
        _ => false,
    }
}

/// The daemon's pass over session `id`'s changed row: keeps a working agent's plain status word
/// ("Drawing" or "Building") and shows a held builder as waiting.
pub(crate) fn pass(data: &Path, id: &str, row: &Value) {
    let w = &row["worker"];
    let Some(parent) = w["parent"].as_str() else {
        return;
    };
    let dir = core::session_dir(data, parent);
    if !board::path(&dir).exists() {
        return;
    }
    held_builder(data, &dir, parent, id, row, w);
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

/// A builder started by the lead (`brigadier start`) isn't on the board until `brigadier mockup
/// building`: if a usage limit holds it before its first turn, put it on the Built frame as waiting.
fn held_builder(data: &Path, dir: &Path, parent: &str, id: &str, row: &Value, w: &Value) {
    let kind = w["kind"].as_str().unwrap_or("");
    if !matches!(kind, "limit" | "needsYou") {
        return;
    }
    let Some(brief) = w["brief"].as_str().filter(|b| builds(b)) else {
        return;
    };
    let resets = if kind == "limit" {
        w["due"]
            .as_u64()
            .filter(|&d| d > 0)
            .or_else(|| row["resets"].as_u64().filter(|&d| d > 0))
    } else if row["state"] == "waiting_answer" {
        let Some(r) = crate::workers::record(data, parent, id)
            .filter(|r| r.state == "held" && !r.hold.is_null() && r.hold["retry"] != true)
        else {
            return;
        };
        r.hold["resets"].as_u64().filter(|&d| d > 0)
    } else {
        return;
    };
    let target = |b: &Board| match b.agent(id) {
        Some(_) => None,
        None => super::build::awaits(b, brief),
    };
    if !board::read(dir).is_some_and(|b| b.all().any(|b| target(b).is_some())) {
        return;
    }
    let line = super::designers::waits(resets);
    let _ = board::update_on(
        dir,
        |b| target(b).is_some(),
        |b| {
            let fid = target(b).ok_or("")?;
            b.add_agent(id, "builder", &fid, "Builder", "");
            if let Some(a) = b.agent_mut(id) {
                (a.state, a.line) = ("waiting".into(), line.clone());
            }
            Ok(())
        },
    );
}

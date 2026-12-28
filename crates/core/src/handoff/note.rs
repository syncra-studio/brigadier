//! The hand-off's workers, each on one line, and a worker's brief [D32].

use super::Past;
use super::state::{rows, short};
use crate::Spec;
use crate::fold::Fold;

const WORKERS: usize = 5_000;
/// The conversations the pointers name one by one.
pub(super) const CONVERSATIONS: usize = 5;
/// A worker's last words on its line, in characters.
const SAID: usize = 160;

/// A worker's link to its lead, or none for any other session.
pub(super) fn link(spec: &Spec) -> Option<serde_json::Value> {
    let link = std::fs::read(spec.dir.join("worker.json")).ok()?;
    serde_json::from_slice(&link).ok()
}

/// The brief a worker started from, its lead's words, from its link [plan D3006].
pub(super) fn brief(spec: &Spec) -> Option<String> {
    Some(link(spec)?["brief"].as_str()?.trim_end().to_string()).filter(|b| !b.is_empty())
}

/// Each of the session's workers on one line, running ones first, then the newest finished,
/// never its result whole [D32]; past the budget, `brigadier sessions` lists the rest (D65 Q17).
pub(super) fn workers(spec: &Spec, f: &Fold, p: &Past) -> String {
    let (rows, reviews) = rows(spec, f, p);
    if rows.is_empty() && reviews == 0 {
        return "\n## Your workers\nNone.\n".into();
    }
    let order = (rows.iter().filter(|r| r.running)).chain(rows.iter().rev().filter(|r| !r.running));
    let lines = order.map(|r| {
        let dir = spec.dir.with_file_name(&r.wid);
        let branch = crate::worktrees::branch(&dir).ok().flatten();
        let branch = branch.map_or(String::new(), |b| format!("; branch {b}"));
        let said = match r.said.is_empty() {
            true => String::new(),
            false => format!("; it reported \"{}\"", short(&r.said, SAID)),
        };
        let wid = &r.wid;
        format!(
            "- {wid} ({}): {}{branch}{said}; `brigadier read {wid}`\n",
            short(&r.title, 30),
            r.words
        )
    });
    let mut out = format!("\n## Your workers, running first ({})\n", rows.len());
    out += &super::fill(
        lines,
        WORKERS,
        "`brigadier sessions --limit 100` lists them all",
    );
    if reviews > 0 {
        out += &format!("- {reviews} reviews reported to their workers, not you\n");
    }
    out
}

/// Who answered for the user [O50].
pub(super) fn by(by: &str) -> &str {
    match by {
        "parent" => "your lead",
        "relayed" => "the user, through your lead",
        "overnight" | "decided" => "Overnight",
        "review" => "the reviewer",
        "brigadier" => "Brigadier",
        other => other,
    }
}

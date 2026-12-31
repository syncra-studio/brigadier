//! Worker link/brief helpers and row formatting reused by Section 1 and `brigadier now` [D32].

use super::state::{Row, short};
use crate::Spec;

/// The conversations the pointers name one by one.
pub(super) const CONVERSATIONS: usize = 5;
/// A worker's last words on its line, in characters.
const SAID: usize = 160;

/// A worker's link to its lead, or none for any other session.
pub(super) fn link(spec: &Spec) -> Option<serde_json::Value> {
    let link = std::fs::read(spec.dir.join("worker.json")).ok()?;
    serde_json::from_slice(&link).ok()
}

/// A worker's parent (lead) session id, or none for any non-worker session.
pub(super) fn lead(spec: &Spec) -> Option<String> {
    Some(link(spec)?["parent"].as_str()?.to_string()).filter(|p| !p.is_empty())
}

/// The brief a worker started from, its lead's words, from its link [plan D3006].
pub(super) fn brief(spec: &Spec) -> Option<String> {
    Some(link(spec)?["brief"].as_str()?.trim_end().to_string()).filter(|b| !b.is_empty())
}

pub(super) fn format_row(spec: &Spec, r: &Row, line_cap: usize) -> String {
    let dir = spec.dir.with_file_name(&r.wid);
    let branch = crate::worktrees::branch(&dir).ok().flatten();
    let branch = branch.map_or(String::new(), |b| format!("; branch {b}"));
    let said = if r.said.is_empty() || line_cap < 180 {
        String::new()
    } else {
        format!("; it reported \"{}\"", short(&r.said, SAID.min(line_cap)))
    };
    let words = if line_cap < usize::MAX {
        short(&r.words, line_cap.max(48))
    } else {
        r.words.clone()
    };
    let status = if r.open_reason.is_empty() {
        words
    } else {
        let rest = words
            .strip_prefix(&r.open_reason)
            .and_then(|s| s.strip_prefix(", "))
            .unwrap_or(&words);
        format!("{} ({rest})", r.open_reason)
    };
    let wid = &r.wid;
    format!(
        "- {wid} ({}): {status}{branch}{said}; `brigadier read {wid}`\n",
        short(&r.title, 30.min(line_cap.max(16)))
    )
}

//! The hand-off's workers, split into active/undelivered (protected whole) vs delivered finished
//! (yields first), and a worker's brief [D32].

use super::Past;
use super::state::{Row, rows, short};
use crate::Spec;
use crate::fold::Fold;

/// Ceiling for the lower-priority finished-workers list; active/undelivered workers have no cap.
const FINISHED_WORKERS: usize = 5_000;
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

fn format_row(spec: &Spec, r: &Row, line_cap: usize) -> String {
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
    let wid = &r.wid;
    format!(
        "- {wid} ({}): {words}{branch}{said}; `brigadier read {wid}`\n",
        short(&r.title, 30.min(line_cap.max(16)))
    )
}

/// Splits workers into `(active_or_undelivered, finished_delivered)`:
/// - `active_or_undelivered`: EVERY running, waiting, paused, reviewed, or undelivered worker,
///   each kept with its `wid` and `brigadier read` reference (shortening only line text under
///   `line_cap` when ceiling overflow requires it).
/// - `finished_delivered`: delivered finished workers (newest first) for `## Finished work`.
pub(super) fn workers_split(spec: &Spec, f: &Fold, p: &Past, line_cap: usize) -> (String, String) {
    let (rows, reviews) = rows(spec, f, p);
    let active_rows: Vec<&Row> = rows.iter().filter(|r| r.running || r.undelivered).collect();
    let fin_rows: Vec<&Row> = rows
        .iter()
        .rev()
        .filter(|r| !r.running && !r.undelivered)
        .collect();

    let mut active = String::new();
    if active_rows.is_empty() {
        if !fin_rows.is_empty() || reviews > 0 {
            active += &format!(
                "- Active or undelivered workers: none ({} finished; `brigadier sessions --limit 100` lists all)\n",
                fin_rows.len()
            );
        } else {
            active += "- Workers: none\n";
        }
    } else {
        active += &format!(
            "- Active or undelivered workers ({}; {} finished):\n",
            active_rows.len(),
            fin_rows.len()
        );
        for r in active_rows {
            active += &format!("  {}", format_row(spec, r, line_cap));
        }
    }

    let mut finished = String::new();
    if !fin_rows.is_empty() || reviews > 0 {
        let lines = fin_rows.iter().map(|r| format_row(spec, r, usize::MAX));
        finished += &format!("Finished workers ({}, newest first):\n", fin_rows.len());
        finished += &super::fill(
            lines,
            FINISHED_WORKERS,
            "`brigadier sessions --limit 100` lists them all",
        );
        if reviews > 0 {
            finished += &format!("- {reviews} reviews reported to their workers, not you\n");
        }
    }
    (active, finished)
}

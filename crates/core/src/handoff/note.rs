//! The hand-off's workers, split into active/undelivered (protected whole) vs delivered finished
//! (yields first), and a worker's brief [D32].

use super::Past;
use super::state::{Row, rows, short};
use crate::Spec;
use crate::fold::Fold;

/// Ceiling for the lower-priority finished-workers list; active/undelivered workers have no cap.
const FINISHED_WORKERS: usize = 5_000;
/// Most "Ended with something left" workers listed in `## Running & waiting` before a count line.
const OPEN_FINISHED: usize = 8;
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

/// Splits workers into `(active_or_open, finished_settled)`:
/// - `active_or_open`: EVERY running, waiting, paused, reviewed, or undelivered worker, PLUS a
///   short "Finished, but still open" group (newest 8 + count line) for delivered workers whose
///   check failed, whose commits aren't merged, or that were cut off / failed.
/// - `finished_settled`: delivered finished workers with no open work (newest first) for
///   `## Finished work`.
pub(super) fn workers_split(
    spec: &Spec,
    f: &Fold,
    p: &Past,
    line_cap: usize,
) -> (String, String, bool) {
    let (rows, reviews) = rows(spec, f, p);
    let active_rows: Vec<&Row> = rows.iter().filter(|r| r.running || r.undelivered).collect();
    let has_undelivered = active_rows.iter().any(|r| r.undelivered);
    let open_fin_rows: Vec<&Row> = rows
        .iter()
        .rev()
        .filter(|r| !r.running && !r.undelivered && !r.open_reason.is_empty())
        .collect();
    let fin_rows: Vec<&Row> = rows
        .iter()
        .rev()
        .filter(|r| !r.running && !r.undelivered && r.open_reason.is_empty())
        .collect();

    let mut active = String::new();
    if active_rows.is_empty() {
        if !fin_rows.is_empty() || !open_fin_rows.is_empty() || reviews > 0 {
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
    if !open_fin_rows.is_empty() {
        active += &format!(
            "- Ended with something left ({}; check whether you dealt with it since):\n",
            open_fin_rows.len()
        );
        for r in open_fin_rows.iter().take(OPEN_FINISHED) {
            active += &format!("  {}", format_row(spec, r, line_cap));
        }
        let more_open = open_fin_rows.len().saturating_sub(OPEN_FINISHED);
        if more_open > 0 {
            active += &format!(
                "  - ({more_open} more ended with something left; `brigadier sessions --limit 100` lists all)\n"
            );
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
    (active, finished, has_undelivered)
}

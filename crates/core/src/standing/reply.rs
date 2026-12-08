//! The reply check, a lead's only [archived-bench D37, D16]: when its turn relayed a worker's
//! result or wrote a report or PR body, and the reply claims something passed or works, its CLI's
//! `Stop` hook sends it back once to name what shows each claim. Its second reply is the one the
//! user reads last; the first stays in the turn's work.

use serde_json::{Value, json};
use std::fs;
use std::path::Path;

/// Words that claim a check or a working state, as measured in the replay and the live runs (D16).
const CLAIMS: [&str; 20] = [
    "pass",
    "passes",
    "passed",
    "passing",
    "works",
    "work",
    "working",
    "verified",
    "tested",
    "checked",
    "fixed",
    "done",
    "reran",
    "rerun",
    "confirmed",
    "ready",
    "proven",
    "green",
    "re-ran",
    "re-run",
];

/// The hook's answer for `input` (Claude's and Codex's `Stop` input) in the lead's folder `dir`:
/// block once with the question, or nothing.
pub fn stop(dir: &Path, input: &Value) -> Option<Value> {
    // Results delivered so far, against the count at the last turn's end: more means this turn relayed one.
    let seen = dir.join("reply-check.json");
    let now = fs::read_dir(dir.join("results")).map_or(0, |d| d.count());
    let before = (fs::read(&seen).ok())
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .and_then(|v| v["results"].as_u64())
        .unwrap_or(0) as usize;
    let _ = fs::write(&seen, json!({ "results": now }).to_string());
    // Once per turn: a reply written after the check goes as it is.
    if input["stop_hook_active"] == true {
        return None;
    }
    let reply = input["last_assistant_message"].as_str()?;
    // shortcut: a report or PR body is told by a heading or by naming a PR; upgrade if one slips past.
    let report = reply.lines().any(|l| l.starts_with('#'))
        || ["pull request", "PR body", "PR description"]
            .iter()
            .any(|w| reply.contains(w));
    if now <= before && !report {
        return None;
    }
    let sentences = reply.lines().flat_map(|l| l.split_inclusive(". "));
    let said: Vec<&str> = (sentences.map(|s| s.trim().trim_end_matches('.')))
        .filter(|s| {
            let words = s.split(|c: char| !c.is_alphanumeric() && c != '-');
            words
                .map(str::to_lowercase)
                .any(|w| CLAIMS.contains(&w.as_str()))
        })
        .collect();
    if said.is_empty() {
        return None;
    }
    let quoted: Vec<String> = said.iter().map(|s| format!("\"{s}\"")).collect();
    let why = format!(
        "[Brigadier, before this reaches the user] Your reply says: {}. Which Checks line or run of your own shows each? Where none does, say who claims it or that it's unchecked. Reply again in full; this one goes to the user.",
        quoted.join(" ")
    );
    Some(json!({"decision": "block", "reason": why}))
}

//! The reply check, a lead's only [archived-bench D37, D16]: when its turn relayed a worker's
//! result or wrote a report or PR body, and the reply claims something passed or works, its CLI's
//! `Stop` hook sends it back once to name what shows each claim. Its second reply is the one the
//! user reads last; the first stays in the turn's work.

use serde_json::{Value, json};
use std::fs;
use std::path::Path;

/// Words that claim a check or a working state, as measured in the replay and the live runs (D16).
const CLAIMS: [&str; 22] = [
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
    // A review is claimed as a check is: a Codex lead's relay said "merged and reviewed" of an incomplete one (F21).
    "reviewed",
    "clean",
];

/// The hook's answer for `input` (Claude's and Codex's `Stop` input) in the lead's folder `dir`:
/// block once with the question, or nothing.
pub fn stop(dir: &Path, input: &Value) -> Option<Value> {
    // The lead's log past where the last turn's end read it: a worker's result that came in there,
    // a steer into this turn too, means this turn relayed one.
    let (log, seen) = (dir.join("log"), dir.join("reply-check.json"));
    let last: Value = (fs::read(&seen).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let len = fs::metadata(&log).map_or(0, |m| m.len());
    let (pos, seq) = match last["pos"].as_u64() {
        Some(p) if p <= len => (p, last["seq"].as_u64().unwrap_or(0)),
        // A first check starts at the end: what came before isn't this turn's, and a whole long log
        // read here could outlast the hook's timeout. The fold below still sees this turn's start.
        _ => (len, 0),
    };
    let mut relayed = false;
    if let Ok(mut reader) = brigadier_frames::log::Reader::open(&log, pos, seq) {
        let (mut norm, mut items) = (crate::norm::Norm::default(), vec![]);
        while let Ok(Some(frame)) = reader.frame() {
            norm.push(&frame, &mut items);
            // A worker's end, as `fold::turns::result_of` reads it: not its question or a wake.
            relayed |= items.drain(..).any(|i| {
                let said = i["origin"].as_str().and_then(|o| o.strip_prefix("result:"));
                i["kind"] == "input"
                    && said.is_some_and(|s| {
                        !s.starts_with("asks:") && !s.ends_with(":open") && !s.ends_with(":wakes")
                    })
            });
        }
        let _ = fs::write(
            &seen,
            json!({ "pos": reader.pos, "seq": reader.seq }).to_string(),
        );
    }
    // A summary turn's `## Done` is for the next conversation, not the user [D92].
    if crate::summary::running(dir) {
        return None;
    }
    // Results a wait took, ones that went with a message, and a result its CLI carried into this
    // turn: the fold's own test for a turn that dealt with one [D48].
    let turn = crate::fold(dir, true).ok().and_then(|f| f.fold.turn);
    relayed |= turn.is_some_and(|t| {
        t.took || t.origin.starts_with("result:") && !t.origin.starts_with("result:asks:")
    });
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
    if !relayed && !report {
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
        "[Brigadier, before this reaches the user] Your reply says: {}. Which Checks line, review line or run of your own shows each? Where none does, say who claims it or that it's unchecked; a review that found something or came back incomplete says so. Reply again in full; this one goes to the user.",
        quoted.join(" ")
    );
    Some(json!({"decision": "block", "reason": why}))
}

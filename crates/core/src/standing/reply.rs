//! A worker's result check [archived-bench D72; D83]: at a worker's turn's end, its CLI's `Stop`
//! hook sends its result back once when it claims a pass that no passing check of its turn shows,
//! or has no `Not checked:` line. The second result is the one read last; the first stays in the
//! turn's work. A lead's reply goes as it is [D82].

use serde_json::{Value, json};
use std::fs;
use std::path::Path;

/// Words that claim a pass (D17): a done or a fix is the work's, not a check's.
const CLAIMS: [&str; 10] = [
    "pass",
    "passes",
    "passed",
    "passing",
    "green",
    "works",
    "working",
    "verified",
    "tested",
    "confirmed",
];

/// The lead's brief in its folder, given with its first `brigadier start --brief` [D72, D14].
pub const BRIEF: &str = "brief.md";

/// The hook's answer for `input` (Claude's and Codex's `Stop` input) in the session's folder `dir`:
/// a worker's result sent back once with the question, or nothing.
pub fn stop(dir: &Path, input: &Value) -> Option<Value> {
    let read =
        |f: &str| -> Option<Value> { serde_json::from_slice(&fs::read(dir.join(f)).ok()?).ok() };
    // A connector's helper: its call's answer is its tool's own output, nobody's report.
    if read("session.json").is_some_and(|s| s["opts"]["connector"].is_string()) {
        return None;
    }
    worker(dir, input, &read("worker.json")?)
}

/// A worker's result, sent back once when it claims a pass or a fix that no passing check of this
/// turn shows (none ran, the last failed, or files changed after it), or has no `Not checked:`
/// line. A reviewer's isn't: its verdict is the review [D72].
fn worker(dir: &Path, input: &Value, link: &Value) -> Option<Value> {
    if link["review"]["of"].is_string()
        || input["stop_hook_active"] == true
        || crate::summary::running(dir)
    {
        return None;
    }
    let reply = input["last_assistant_message"].as_str()?;
    let lines = || {
        reply
            .lines()
            .map(|l| l.trim().trim_start_matches(['-', '*', ' ']))
    };
    let noted = lines().any(|l| l.starts_with("Not checked:"));
    // Its own open items name what it didn't check: no claim there.
    let own: String = (lines()
        .filter(|l| !l.starts_with("Not checked:") && !l.starts_with("Review:")))
    .collect::<Vec<_>>()
    .join("\n");
    let said = claims(&own);
    let fold = crate::fold(dir, true).ok()?.fold;
    let began = fold.turn.as_ref().map_or(0, |t| t.ts);
    let run = fold.runs.last.as_ref().filter(|r| r.at >= began);
    let backed = run.is_some_and(|r| r.exit == Some(0) && r.after.is_empty());
    if noted && (said.is_empty() || backed) {
        return None;
    }
    let mut why = "[Brigadier, before your lead reads this] ".to_string();
    if !said.is_empty() && !backed {
        let checks = run.map_or(
            "Checks: no test or build recorded in this turn".into(),
            |r| r.said(now()),
        );
        why += &format!(
            "Your result says: {}. Brigadier's record: {checks}. Show each with `brigadier check \"<cmd>\"` now, or say it isn't checked. ",
            cut(&said, 1500)
        );
    }
    if !noted {
        why += "End with your `Not checked:` line: what you didn't run or see work, or `Not checked: nothing`. ";
    }
    why += "Reply again in full; this one is your result.";
    Some(json!({"decision": "block", "reason": why}))
}

/// The sentences of `text` that claim a pass, quoted, or "" for none.
fn claims(text: &str) -> String {
    let sentences = text.lines().flat_map(|l| l.split_inclusive(". "));
    let said: Vec<String> = (sentences.map(|s| s.trim().trim_end_matches('.')))
        .filter(|s| {
            let words: Vec<String> = (s
                .split(|c: char| !c.is_alphanumeric() && !"-'’".contains(c)))
            .filter(|w| !w.is_empty())
            .map(str::to_lowercase)
            .collect();
            // "didn't pass", "not tested", "failed to pass": that word's no claim; another may be.
            let negated = |at: usize| {
                (words[at.saturating_sub(3)..at].iter()).any(|w| {
                    ["not", "no", "never"].contains(&w.as_str())
                        || w.ends_with("n't")
                        || w.ends_with("n’t")
                        || w.starts_with("fail")
                })
            };
            (0..words.len()).any(|at| CLAIMS.contains(&words[at].as_str()) && !negated(at))
        })
        .map(|s| format!("\"{s}\""))
        .collect();
    said.join(" ")
}

fn cut(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

fn now() -> u64 {
    let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    t.map_or(0, |d| d.as_millis() as u64)
}

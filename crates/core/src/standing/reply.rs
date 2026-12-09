//! The reply check [archived-bench D37, D72; D17]: when a lead's turn relayed a worker's result or
//! wrote a report or PR body, its CLI's `Stop` hook sends it back once, only when the reply leaves
//! out a relayed `Not checked:` line or claims a pass that Brigadier's record doesn't show, with
//! only the lines it misses. A worker's result is sent back once the same way when it claims a pass
//! no passing check of its turn shows, or has no `Not checked:` line. The second reply is the one
//! read last; the first stays in the turn's work.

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
/// block once with the question, or nothing.
pub fn stop(dir: &Path, input: &Value) -> Option<Value> {
    let read =
        |f: &str| -> Option<Value> { serde_json::from_slice(&fs::read(dir.join(f)).ok()?).ok() };
    // A connector's helper: its call's answer is its tool's own output, nobody's report.
    if read("session.json").is_some_and(|s| s["opts"]["connector"].is_string()) {
        return None;
    }
    if let Some(link) = read("worker.json") {
        return worker(dir, input, &link);
    }
    // A run of Brigadier's own, as a commit writer: nobody reads it as a report.
    if read("session.json").is_some_and(|s| s["naked"] == true) {
        return None;
    }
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
    let (mut relayed, mut results) = (false, vec![]);
    let mut passed = last["passed"] == true;
    if let Ok(mut reader) = brigadier_frames::log::Reader::open(&log, pos, seq) {
        let (mut norm, mut items) = (crate::norm::Norm::default(), vec![]);
        while let Ok(Some(frame)) = reader.frame() {
            norm.push(&frame, &mut items);
            // A worker's end, as `fold::turns::result_of` reads it: not its question or a wake.
            for i in items.drain(..) {
                let said = i["origin"].as_str().and_then(|o| o.strip_prefix("result:"));
                if i["kind"] == "input"
                    && said.is_some_and(|s| {
                        !s.starts_with("asks:") && !s.ends_with(":open") && !s.ends_with(":wakes")
                    })
                {
                    relayed = true;
                    results.extend(i["text"].as_str().map(String::from));
                }
            }
        }
        // The latest result's record stands: a later one without a pass undoes an earlier pass.
        passed = results.last().map_or(passed, |r| shows_pass(r));
        let _ = fs::write(
            &seen,
            json!({ "pos": reader.pos, "seq": reader.seq, "passed": passed }).to_string(),
        );
    }
    // A summary turn's `## Done` is for the next conversation, not the user [D92].
    if crate::summary::running(dir) {
        return None;
    }
    // Results a wait took, ones that went with a message, and a result its CLI carried into this
    // turn: the fold's own test for a turn that dealt with one [D48].
    let fold = crate::fold(dir, true).ok().map(|f| f.fold);
    let turn = fold.as_ref().and_then(|f| f.turn.as_ref());
    if let Some(t) =
        turn.filter(|t| t.origin.starts_with("result:") && !t.origin.starts_with("result:asks:"))
    {
        relayed = true;
        if !results.contains(&t.text) {
            results.push(t.text.clone());
        }
    }
    // A result a wait took, or one sent with a message, isn't an input here: with it, no record
    // that would leave it out, only the question.
    let took = turn.is_some_and(|t| t.took);
    relayed |= took;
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
    // Each relayed `Not checked:` line the reply leaves out, as the result has it.
    let mut missing: Vec<String> = (results.iter())
        .flat_map(|r| header(r))
        .filter(|l| l.starts_with("Not checked:"))
        .filter(|l| {
            let what = l["Not checked:".len()..].trim().trim_end_matches('.');
            what != "nothing" && !reply.contains(what)
        })
        .collect();
    // A pass the record doesn't show: no relayed result's, no earlier one's, none of its own.
    let said = claims(reply);
    let own = fold.as_ref().and_then(|f| f.runs.last.as_ref());
    let shown = passed
        || own.is_some_and(|r| r.exit == Some(0) && r.after.is_empty())
        // A result a wait took isn't read here: no record to hold the reply to.
        || (took && results.is_empty());
    if !said.is_empty() && !shown {
        let checks = (results.iter().flat_map(|r| header(r)))
            .filter(|l| l.starts_with("Checks:"))
            .collect::<Vec<_>>();
        let none = "Checks: no passing test or build recorded".to_string();
        missing.push(format!(
            "Your reply says {said}, but Brigadier's record shows no pass: {}",
            match checks.is_empty() {
                true => none,
                false => checks.join(" "),
            }
        ));
    }
    if missing.is_empty() {
        return None;
    }
    let lines: String = missing
        .iter()
        .map(|l| format!("- {}\n", cut(l, 600)))
        .collect();
    let why = format!(
        "[Brigadier, before this reaches the user] Your reply leaves out:\n{lines}Put each in, as written; say a pass the record doesn't show as the worker's claim or as not checked. Reply again in full; this one goes to the user."
    );
    Some(json!({"decision": "block", "reason": why}))
}

/// A result's header lines, before the worker's own words: a line of theirs is no record.
fn header(r: &str) -> Vec<String> {
    (r.lines()
        .take_while(|l| !l.starts_with("Its last message") && !l.starts_with("Its words")))
    .filter(|l| HELD.iter().any(|h| l.starts_with(h)))
    .map(String::from)
    .collect()
}

/// Whether a result's record shows a passing test or build with nothing edited after it.
fn shows_pass(r: &str) -> bool {
    (header(r).iter()).any(|l| {
        l.starts_with("Checks:")
            && l.contains(" exited 0,")
            && l.contains("no edit recorded after it")
    })
}

/// A result's header lines that are Brigadier's record, not the worker's words.
const HELD: [&str; 6] = [
    "Worker ",
    "Checks:",
    "Not checked:",
    "Reviewed by",
    "Review didn't",
    "Review incomplete",
];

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

//! The state board [archived-bench D55]: active vs finished reviews, open cards/approvals, and
//! `You now` (using destination `to` and `model` when switching so state is true).

use super::Past;
use super::open;
use crate::{Spec, fold::Fold};
use serde_json::Value;

/// How many finished reviews the finished summary lists, newest first.
const FINISHED_REVIEWS: usize = 8;

/// Splits worker reviews into `(active, finished)` lines: active reviews stay protected in
/// `## Running & waiting`; finished reviews belong in `## Finished work` and yield first.
pub(super) fn reviews_split(spec: &Spec, p: &Past) -> (String, String) {
    let mut active: Vec<String> = Vec::new();
    let mut finished: Vec<String> = Vec::new();
    for (wid, title, _) in open::workers(&spec.dir, &p.entries) {
        let Ok(link) = std::fs::read(spec.dir.with_file_name(&wid).join("worker.json")) else {
            continue;
        };
        let Ok(link_val) = serde_json::from_slice::<Value>(&link) else {
            continue;
        };
        let r = &link_val["review"];
        if r.is_null() {
            continue;
        }
        // A reviewer's own link names what it reviewed; its job record holds the verdict.
        if let Some(of) = r["of"].as_str() {
            let Some(root) = spec.dir.parent().and_then(std::path::Path::parent) else {
                continue;
            };
            let Some(key) = r["key"].as_str() else {
                continue;
            };
            let job = std::fs::read(root.join("reviews").join(format!("{key}.json")));
            let job: Value = job
                .ok()
                .and_then(|b| serde_json::from_slice(&b).ok())
                .unwrap_or_default();
            let line = job["line"].as_str().or(job["verdict"].as_str());
            if of == "session" {
                let msg = one(line.unwrap_or("its verdict came to you as its reply"), 300);
                let tail = if msg.contains(&format!("brigadier read {wid}")) {
                    String::new()
                } else {
                    format!("; `brigadier read {wid}`")
                };
                finished.push(format!(
                    "- {wid} reviewed what you asked (your plan or the merged work): {msg}{tail}\n"
                ));
            }
            continue;
        }
        let by = r["by"].as_str().unwrap_or("");
        let line = r["line"].as_str().unwrap_or("").trim();
        let line = match r["why"].as_str() {
            Some(w) => line.replacen(&format!(" because {w}"), "", 1),
            None => line.to_string(),
        };
        let state = r["state"].as_str().unwrap_or("");
        let is_active = matches!(state, "running" | "sending" | "sent" | "glancing");
        let how = match state {
            "running" => format!("being reviewed by {by}, no verdict yet"),
            "sending" => "findings, being sent to the worker".into(),
            "sent" => "findings sent; the worker is fixing them".into(),
            "glancing" => "deciding whether it needs a review".into(),
            "done" if !line.is_empty() => one(&line, 300),
            "done" => format!(
                "reviewed: {}",
                r["verdict"].as_str().unwrap_or("no verdict")
            ),
            "" => continue,
            s => format!("not reviewed ({s})"),
        };
        let read = if by.is_empty() || how.contains(&format!("brigadier read {by}")) {
            String::new()
        } else {
            format!("; findings and answers: `brigadier read {by}`")
        };
        let row = format!("- {wid} ({}): {how}{read}\n", one(&title, 30));
        if is_active {
            active.push(row);
        } else {
            finished.push(row);
        }
    }
    let active_out = active.concat();
    let older = finished.len().saturating_sub(FINISHED_REVIEWS);
    let mut fin_out: String = finished
        .iter()
        .rev()
        .take(FINISHED_REVIEWS)
        .map(String::as_str)
        .collect();
    if older > 0 {
        fin_out += &format!("- {older} older reviews: `brigadier sessions`\n");
    }
    (active_out, fin_out)
}

/// What waits on the user now: the turn's cards and approvals, and kept cards; what it runs on, and
/// in a live `view`, its subagents still running: a hand-off ends them (`state::running`).
pub(super) fn now(spec: &Spec, f: &Fold, to: Option<(&str, Option<&str>)>, view: bool) -> String {
    let asks =
        (f.turn.as_ref()).map_or(0, |t| t.asks.values().filter(|r| r["to"].is_null()).count());
    let left = (f.kept.values()).find_map(|r| r["items"][0]["text"].as_str());
    let q = match (f.turn.as_ref().and_then(|t| t.question.as_deref()), left) {
        (_, Some(q)) => format!(
            " (\"{}\": the user's answer comes to you as a message, so don't ask it again)",
            one(q, 240)
        ),
        (Some(q), None) => format!(" (\"{}\")", one(q, 240)),
        (None, None) => String::new(),
    };
    let open = asks + f.kept.len();
    let mut out = format!(
        "- Cards and approvals of yours waiting on the user: {}\n",
        match open {
            0 => "none".to_string(),
            n => format!("{n}{q}"),
        }
    );
    let backend = to
        .map(|(b, _)| b)
        .filter(|b| !b.is_empty())
        .unwrap_or(crate::rebirth::backend(spec, f));
    let model = to
        .and_then(|(_, m)| m)
        .or_else(|| f.models.get(backend).map(String::as_str))
        .or_else(|| {
            (backend == spec.backend)
                .then_some(spec.model.as_deref())
                .flatten()
        })
        .unwrap_or("");
    let effort = (f.efforts.get(backend)).map_or(String::new(), |e| format!(", effort {e}"));
    let on = format!("{backend} {model}").trim().to_string();
    out += &format!("- You run on {on}{effort}\n");
    let subs: Vec<String> = (f.agents.iter().filter(|_| view))
        .map(
            |id| match f.calls.iter().rfind(|c| c["id"] == id.as_str()) {
                Some(c) => one(c["description"].as_str().unwrap_or("a subagent"), 60),
                None => format!("a subagent ({id})"),
            },
        )
        .collect();
    if !subs.is_empty() {
        out += &format!("- Your own subagents still running: {}\n", subs.join("; "));
    }
    out
}

/// One line, cut at `max` characters.
fn one(s: &str, max: usize) -> String {
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    match s.char_indices().nth(max) {
        Some((i, _)) => format!("{}…", &s[..i]),
        None => s,
    }
}

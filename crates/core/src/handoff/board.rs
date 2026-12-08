//! The state board [archived-bench D55]: what the note and `brigadier read <id> --note` add to say
//! where everything stands, each from its own record.

use super::Past;
use super::open;
use super::text::clock;
use crate::{Spec, archive, fold::Fold};
use serde_json::Value;

/// The sections after the workers: the user's answers, reviews, open cards, you.
pub(super) fn section(spec: &Spec, f: &Fold, p: &Past) -> String {
    let mut out = String::new();
    // The user's own answers to cards, with the question they answered, newest first.
    let mine = (p.answers.iter().rev())
        .filter(|a| a.2.is_empty())
        .take(8)
        .map(|(at, text, ..)| {
            let asked = archive::answered(&spec.dir, at)
                .map(|e| e.asked)
                .unwrap_or_default();
            let ts = p.answered.get(at).copied().unwrap_or(0);
            let asked = match asked.trim() {
                "" => String::new(),
                a => format!("{} → ", one(a, 300)),
            };
            format!(
                "- [{}] {}#{at}: {asked}the user answered: {}\n",
                clock(ts, p.end),
                spec.id,
                one(text, 300)
            )
        })
        .collect::<String>();
    if !mine.is_empty() {
        out += &format!(
            "\n## The user's answers to your cards, newest first (the user's own choices; a later word of theirs wins)\n{mine}"
        );
    }

    // Each worker's review, from its own link: verdict, findings and how they were answered.
    let reviews: String = open::workers(&spec.dir, &p.entries)
        .iter()
        .filter_map(|(wid, title, _)| {
            let link = std::fs::read(spec.dir.with_file_name(wid).join("worker.json")).ok()?;
            let r: Value = serde_json::from_slice::<Value>(&link).ok()?["review"].clone();
            if r.is_null() {
                return None;
            }
            // A reviewer's own link names what it reviewed; its job record holds the verdict.
            if let Some(of) = r["of"].as_str() {
                let root = spec.dir.parent().and_then(std::path::Path::parent)?;
                let job = std::fs::read(root.join("reviews").join(format!("{}.json", r["key"].as_str()?)));
                let job: Value = job.ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
                // A worker's review is on its worker's own line; a review you asked for is listed here.
                let line = job["line"].as_str().or(job["verdict"].as_str());
                return match (of, line) {
                    ("session", line) => Some(format!("- {wid} reviewed what you asked (your plan or the merged work): {}; `brigadier read {wid}`\n", one(line.unwrap_or("its verdict came to you as its reply"), 300))),
                    _ => None,
                };
            }
            let by = r["by"].as_str().unwrap_or("");
            let read = if by.is_empty() { String::new() } else { format!("; findings and answers: `brigadier read {by}`") };
            let line = r["line"].as_str().unwrap_or("").trim();
            let how = match r["state"].as_str().unwrap_or("") {
                "running" | "sending" | "sent" => format!("being reviewed by {by}, no verdict yet"),
                "glancing" => "deciding whether it needs a review".into(),
                "done" if !line.is_empty() => line.to_string(),
                "done" => format!("reviewed: {}", r["verdict"].as_str().unwrap_or("no verdict")),
                s => format!("not reviewed ({s})"),
            };
            Some(format!("- {wid} ({}): {how}{read}\n", one(title, 30)))
        })
        .collect();
    if !reviews.is_empty() {
        out += &format!("\n## Reviews of your workers\n{reviews}");
    }

    // What waits on the user now: the turn's cards and approvals, kept cards, mockup picks.
    let asks = f.turn.as_ref().map_or(0, |t| t.asks.len());
    let q = (f.turn.as_ref().and_then(|t| t.question.as_deref()))
        .map_or(String::new(), |q| format!(" (\"{}\")", one(q, 120)));
    let open = asks + f.kept.len() + f.mockups.cards.len();
    out += &format!(
        "\n## You now\n- Cards and approvals of yours waiting on the user: {}\n",
        match open {
            0 => "none".to_string(),
            n => format!("{n}{q}"),
        }
    );
    let model = (f.models.get(&f.backend).or(spec.model.as_ref())).map_or("", String::as_str);
    let effort = (f.efforts.get(&f.backend)).map_or(String::new(), |e| format!(", effort {e}"));
    out += &format!("- You run on {} {model}{effort}\n", f.backend);
    let subs: Vec<String> = (f.calls.iter())
        .filter(|c| c["id"].as_str().is_some_and(|i| f.agents.contains(i)))
        .map(|c| one(c["description"].as_str().unwrap_or("a subagent"), 60))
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

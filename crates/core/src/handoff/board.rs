//! The state board [archived-bench D55]: what the note and `brigadier read <id> --note` add to say
//! where everything stands, each from its own record.

use super::Past;
use super::open;
use super::text::clock;
use crate::{Spec, archive, fold::Fold};
use serde_json::Value;

/// How many reviews the board lists, newest first.
const REVIEWS: usize = 8;

/// The sections after the workers: the user's answers (when `with_answers`), reviews, open cards,
/// and `You now` (using destination `to` and `model` when switching so state is true).
pub(super) fn section(
    spec: &Spec,
    f: &Fold,
    p: &Past,
    to: Option<(&str, Option<&str>)>,
    with_answers: bool,
) -> String {
    let mut out = String::new();
    // The user's own answers to cards, with the question they answered, newest first.
    let mine = if with_answers {
        (p.answers.iter().rev())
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
            .collect::<String>()
    } else {
        String::new()
    };
    if !mine.is_empty() {
        out += &format!(
            "\n## The user's answers to your cards, newest first (the user's own choices; a later word of theirs wins)\n{mine}"
        );
    }

    // Each worker's review, from its own link: verdict, findings and how they were answered.
    let reviews: Vec<String> = open::workers(&spec.dir, &p.entries)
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
            // Without the reason it was reviewed: a quick look's guess at the change read as its fix.
            let line = r["line"].as_str().unwrap_or("").trim();
            let line = match r["why"].as_str() {
                Some(w) => line.replacen(&format!(" because {w}"), "", 1),
                None => line.to_string(),
            };
            let how = match r["state"].as_str().unwrap_or("") {
                "running" => format!("being reviewed by {by}, no verdict yet"),
                "sending" => "findings, being sent to the worker".into(),
                "sent" => "findings sent; the worker is fixing them".into(),
                "glancing" => "deciding whether it needs a review".into(),
                "done" if !line.is_empty() => one(&line, 300),
                "done" => format!("reviewed: {}", r["verdict"].as_str().unwrap_or("no verdict")),
                "" => return None,
                s => format!("not reviewed ({s})"),
            };
            Some(format!("- {wid} ({}): {how}{read}\n", one(title, 30)))
        })
        .collect();
    // Newest first and bounded, so a long session's reviews can't crowd out the rest of the note.
    let older = reviews.len().saturating_sub(REVIEWS);
    let newest: String = reviews
        .iter()
        .rev()
        .take(REVIEWS)
        .map(String::as_str)
        .collect();
    if !newest.is_empty() {
        out += &format!("\n## Reviews of your workers, newest first\n{newest}");
    }
    if older > 0 {
        out += &format!("- {older} older: `brigadier sessions`\n");
    }

    out + &now(spec, f, to)
}

/// What waits on the user now: the turn's cards and approvals, and kept cards; what it runs on, and
/// its subagents still running.
pub(super) fn now(spec: &Spec, f: &Fold, to: Option<(&str, Option<&str>)>) -> String {
    // Only the user's: a request routed to a parent, a reviewer or Brigadier isn't theirs to answer.
    let asks =
        (f.turn.as_ref()).map_or(0, |t| t.asks.values().filter(|r| r["to"].is_null()).count());
    // One a limit left up is still on screen, though the call that asked it is gone.
    let left = (f.kept.values()).find_map(|r| r["items"][0]["text"].as_str());
    let q = match (f.turn.as_ref().and_then(|t| t.question.as_deref()), left) {
        (_, Some(q)) => format!(
            " (\"{}\": the user's answer comes to you as a message, so don't ask it again)",
            one(q, 120)
        ),
        (Some(q), None) => format!(" (\"{}\")", one(q, 120)),
        (None, None) => String::new(),
    };
    let open = asks + f.kept.len();
    let mut out = format!(
        "\n## You now\n- Cards and approvals of yours waiting on the user: {}\n",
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
    // A subagent can outlive its turn, whose calls are gone: then only its id is known.
    let subs: Vec<String> = (f.agents.iter())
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

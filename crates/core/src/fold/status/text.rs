//! The short lines a status notice shows: a question, an ask or a reply, clipped to one line.

use super::super::Fold;
use serde_json::Value;

fn clip_line(raw: &str, max: usize) -> Option<String> {
    let clean: String = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.is_empty() {
        return None;
    }
    if clean.chars().count() <= max {
        return Some(clean);
    }
    let head: String = clean.chars().take(max.saturating_sub(1)).collect();
    Some(format!("{}…", head.trim_end()))
}

pub fn first_question(ask: &Value) -> Option<String> {
    let q = ask["items"].as_array()?.first()?;
    clip_line(q["text"].as_str()?, 180)
}

pub fn ask_text(ask: &Value) -> Option<String> {
    let path = ask["paths"].as_array().and_then(|a| a.first());
    [
        ask["reason"].as_str(),
        ask["command"].as_str(),
        ask["host"].as_str(),
        path.and_then(Value::as_str),
        ask["body"].as_str(),
    ]
    .into_iter()
    .flatten()
    .find_map(|s| clip_line(s, 180))
}

pub fn reply_preview(fold: &Fold) -> Option<String> {
    let reply = fold.last.as_ref()?.get("reply")?.as_str()?;
    let lines: Vec<&str> = reply
        .lines()
        .map(str::trim)
        .filter(|l| !crate::fold::no_words(l) && !l.starts_with("```"))
        .map(|l| l.trim_start_matches(['#', '>', '-', '*', ' ']))
        .collect();
    clip_line(&lines.join(" ").replace(['`', '*'], ""), 180)
}

//! Message text helpers shared by Decisions and `brigadier now`.

use crate::archive::Entry;
use serde_json::Value;
use std::borrow::Cow;

/// Strips styling-only lines from `kind == "pick"` parts on `item` for `brigadier now`, leaving
/// plain user words, pick notes, crop paths, and non-pick parts untouched.
pub(in crate::handoff) fn slim_picks(item: &Value) -> Cow<'_, Value> {
    let has_pick = item["kind"] == "input"
        && item["parts"]["parts"]
            .as_array()
            .is_some_and(|ps| ps.iter().any(|p| p["kind"] == "pick"));
    if !has_pick {
        return Cow::Borrowed(item);
    }
    let mut slim = item.clone();
    if let Some(parts) = slim["parts"]["parts"].as_array_mut() {
        for part in parts.iter_mut().filter(|p| p["kind"] == "pick") {
            if let Some(text) = part["text"].as_str() {
                part["text"] = slim_pick_text(text).into();
            }
        }
    }
    Cow::Owned(slim)
}

fn slim_pick_text(text: &str) -> String {
    let is_clutter = |l: &str| {
        l.starts_with("- DOM path: ")
            || l.starts_with("- box: ")
            || l.starts_with("- page theme: ")
            || l == "- styles:"
            || l.starts_with("- styles: ")
            || l == "- styled by:"
            || l.starts_with("- styled by: ")
    };
    let mut kept = Vec::new();
    let mut dropping = false;
    for line in text.lines() {
        if line.starts_with("- ") {
            dropping = is_clutter(line);
        }
        if !dropping {
            kept.push(line);
        }
    }
    kept.join("\n")
}

/// An entry's words with each text it pasted after them, so a paste-only message isn't blank.
pub(in crate::handoff) fn words(dir: &std::path::Path, e: &Entry) -> String {
    crate::archive::words(dir, e, usize::MAX)
}

/// Strips Brigadier's `[From session …]` wrapper and wake instruction from a peer message.
pub(crate) fn peer_body(who: &str, text: &str) -> String {
    let body = text
        .starts_with(crate::agent::PEER_HEAD)
        .then(|| text.split_once("]\n\n").or_else(|| text.split_once("]\n")))
        .flatten()
        .map_or(text.trim(), |(_, rest)| rest.trim());
    let body = body.replace(crate::fold::WAKE, "");
    let body = body.trim();
    if who.is_empty() {
        body.into()
    } else {
        format!("[from {who}] {body}")
    }
}

/// Removes verbatim `brief` and Brigadier's own worker-start footer from a peer message body,
/// returning whatever extra words the lead wrote (empty if nothing besides the brief and footer).
pub(super) fn after_brief(who: &str, raw: &str, brief: &str) -> String {
    let body = peer_body(who, raw);
    let prefix = format!("[from {who}] ");
    let inner = if !who.is_empty() {
        body.strip_prefix(&prefix).unwrap_or(&body)
    } else {
        body.as_str()
    };
    let rest = inner.replace(brief, "");
    let cleaned = super::fact::strip_worker_boilerplate(&rest);
    let kept: Vec<&str> = cleaned
        .lines()
        .filter(|l| !l.trim().starts_with("You're a worker for "))
        .collect();
    let trimmed = kept
        .join("\n")
        .trim_matches(|c: char| c.is_whitespace() || c == '-')
        .trim()
        .to_string();
    if trimmed.is_empty() {
        String::new()
    } else if who.is_empty() {
        trimmed
    } else {
        format!("[from {who}] {trimmed}")
    }
}

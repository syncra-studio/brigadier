//! Active worker reviews for `brigadier now`.

use super::Past;
use super::open;
use crate::Spec;
use serde_json::Value;

/// Active worker reviews (running, sending, sent, glancing), one line each.
pub(super) fn active_reviews(spec: &Spec, p: &Past) -> String {
    let mut active: Vec<String> = Vec::new();
    for (wid, title, _) in open::workers(&spec.dir, &p.entries) {
        let Ok(link) = std::fs::read(spec.dir.with_file_name(&wid).join("worker.json")) else {
            continue;
        };
        let Ok(link_val) = serde_json::from_slice::<Value>(&link) else {
            continue;
        };
        let r = &link_val["review"];
        if r.is_null() || r["of"].is_string() {
            continue;
        }
        let state = r["state"].as_str().unwrap_or("");
        if !matches!(state, "running" | "sending" | "sent" | "glancing") {
            continue;
        }
        let by = r["by"].as_str().unwrap_or("");
        let how = match state {
            "running" => format!("being reviewed by {by}, no verdict yet"),
            "sending" => "findings, being sent to the worker".into(),
            "sent" => "findings sent; the worker is fixing them".into(),
            _ => "deciding whether it needs a review".into(),
        };
        let read = if by.is_empty() || how.contains(&format!("brigadier read {by}")) {
            String::new()
        } else {
            format!("; findings and answers: `brigadier read {by}`")
        };
        active.push(format!("- {wid} ({}): {how}{read}\n", one(&title, 30)));
    }
    active.concat()
}

/// One line, cut at `max` characters.
fn one(s: &str, max: usize) -> String {
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    match s.char_indices().nth(max) {
        Some((i, _)) => format!("{}…", &s[..i]),
        None => s,
    }
}

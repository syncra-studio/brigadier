//! Who reviews next: whether a turn may be reviewed again, and the switch's next reviewer.

use super::line::word;
use super::{Link, SWITCH, TRIED};
use crate::workers::records;
use serde_json::{Value, json};
use std::path::Path;

/// Whether `turn` may be reviewed after `r`: the first, or a later job asked for after the last
/// review ended, never that review's own fix turn; a mockup's rounds are the user's to judge. An
/// agent's own review is the only one.
pub(super) fn again(_l: &Link, r: &Value, turn: &str, f: &brigadier_core::fold::Fold) -> bool {
    let known = r["state"] != "done" || r["head"].is_object();
    r.is_null()
        || (known
            && r["turn"].is_string()
            && !super::same_turn(f, r["turn"].as_str(), turn)
            && !super::is_fix(r, f, turn))
}

/// The reviewers of its earlier reviews, so a new one never takes one of theirs.
pub(super) fn past(r: &Value) -> Vec<Value> {
    let mut past = r["past"].as_array().cloned().unwrap_or_default();
    let tried = r["tried"].as_array().into_iter().flatten();
    past.extend(tried.map(|t| t["by"].clone()));
    past.extend(r["by"].is_string().then(|| r["by"].clone()));
    past
}

/// Starts the switch's reviewer of `wid`, its sibling, on the next eligible model past those
/// tried; one a restart cut short is reserved already: taken, never a second [D54]. The why it
/// can't, once none is left.
pub(super) fn next(data: &Path, a: &Link, wid: &str) -> Result<String, String> {
    let tried = a.review["tried"].as_array().cloned().unwrap_or_default();
    let past = a.review["past"].as_array().cloned().unwrap_or_default();
    let new = |x: &str| tried.iter().all(|t| t["by"] != x) && past.iter().all(|p| p != x);
    // Never a verifier a version before left, which carries its review's key, nor an already-ended
    // reviewer from an earlier turn whose reservation wasn't recorded in `past`.
    let made = (records(data, &a.parent).into_iter()).find(|x| {
        x.review["of"] == wid
            && x.review["switch"] == true
            && x.review["stage"] != "verify"
            && x.state == "starting"
            && new(&x.wid)
    });
    if let Some(x) = made {
        return Ok(x.wid);
    }
    let past = tried
        .iter()
        .map(|t| json!({"agent": t["agent"], "model": t["model"]}));
    let past = Value::from_iter(past).to_string();
    let flags = |k: &str| match k {
        "--reviewing" => Some(wid.to_string()),
        SWITCH => Some("1".into()),
        TRIED => Some(past.clone()),
        "--again" if a.review["again"] == true => Some("1".into()),
        _ => None,
    };
    let reply = crate::workers::make::ours(data, &a.parent, "", &flags);
    if let Some(id) = reply["id"].as_str().filter(|_| reply["ok"] == true) {
        return Ok(id.to_string());
    }
    let why = reply["error"].as_str().unwrap_or("its start failed");
    if tried.is_empty() {
        return Err(why.into());
    }
    // "qwen3:4b failed and fake-large stopped at a usage limit", then any left without room.
    let gone = tried.iter().map(|t| {
        let name = t["name"].as_str().unwrap_or("its reviewer");
        format!("{name} {}", word(t["how"].as_str().unwrap_or("")))
    });
    let mut gone = gone.collect::<Vec<_>>().join(" and ");
    let room = why.strip_prefix("Review didn't run: ");
    if let Some(room) = room.filter(|w| w.contains("has room")) {
        gone += &format!("; {room}");
    }
    Err(gone)
}

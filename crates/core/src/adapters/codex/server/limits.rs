//! The account's rate limits as the app-server reports them: merged as they come, passed on to
//! the usage store, and read for a limited turn's reset and credits.

use super::{State, say, steer};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::time::Duration;

/// How long Codex may take to answer `method`: those that start its MCP servers take longest.
pub(super) fn patience(method: &str) -> Duration {
    Duration::from_secs(match method {
        "thread/start" | "thread/resume" | "config/mcpServer/reload" => 120,
        _ => 30,
    })
}

/// Says the turn's end held for its limits, if one is. Its turn stays the open one till then.
pub(super) fn flush(st: &mut State) {
    if let Some(mut end) = st.held.take() {
        end["params"]["brigadier"] =
            json!({"resets": resets(&st.limits), "credits": out_of_credits(&st.limits)});
        st.turn.clear();
        say(end);
        steer::ended(st);
    }
}

/// Before the adapter's line `c`: a held end is said first, so it never ends the turn `c` starts.
/// Under a Stop or a new turn its missed steers start none of their own. Whether one was held.
pub(super) fn end_first(st: &mut State, c: &Value) -> bool {
    let held = st.held.is_some();
    if held {
        st.stopped |= c["interrupt"] == true || c["turn"].is_object();
        flush(st);
    }
    held
}

/// Its limits as now known, passed on so the usage store keeps them [D2039].
pub(super) fn tell_limits(st: &State) {
    say(json!({"type": "brigadier.limits", "data": {"rateLimitsByLimitId": st.limits}}));
}

/// `account/rateLimits/read`'s answer: every bucket it names, kept and passed on; a read that failed
/// passes nothing on, as what's kept from before isn't a reading of now.
pub(super) fn read(st: &mut State, result: Result<Value, String>) {
    if let Ok(r) = result {
        let by_id = r["rateLimitsByLimitId"].as_object().cloned();
        let main = r["rateLimits"].is_object().then(|| r["rateLimits"].clone());
        for snap in (by_id
            .into_iter()
            .flat_map(|m| m.into_iter().map(|(_, s)| s)))
        .chain(main)
        {
            st.limits.insert(limit_id(&snap), snap);
        }
        tell_limits(st);
    }
}

fn limit_id(snap: &Value) -> String {
    snap["limitId"].as_str().unwrap_or("codex").into()
}

/// A limit update is sparse: what it leaves out or null stays as last known.
pub(super) fn merge(st: &mut State, snap: &Value) {
    let known = st.limits.entry(limit_id(snap)).or_insert_with(|| json!({}));
    for (k, v) in snap.as_object().into_iter().flatten() {
        if !v.is_null() {
            known[k.as_str()] = v.clone();
        }
    }
}

/// When the limit that was hit resets (ms): of the buckets marked as reached, or all if none is,
/// the windows used up, the latest reset among them; None when none says (proposed) [D74, D220].
pub(super) fn resets(limits: &HashMap<String, Value>) -> Option<u64> {
    let reached = limits
        .values()
        .any(|s| !s["rateLimitReachedType"].is_null());
    (limits.values())
        .filter(|s| !reached || !s["rateLimitReachedType"].is_null())
        .flat_map(|s| [&s["primary"], &s["secondary"]])
        .filter(|w| w["usedPercent"].as_i64().is_some_and(|u| u >= 100))
        .filter_map(|w| w["resetsAt"].as_u64())
        .max()
        .map(|secs| secs * 1000)
}

/// Whether Codex marks the account out of credits, which no reset lifts. Only its main bucket
/// carries the mark, read fresh once a limited turn ends. A spend cap is another value and stays a limit.
pub(super) fn out_of_credits(limits: &HashMap<String, Value>) -> bool {
    matches!(
        limits
            .get("codex")
            .and_then(|s| s["rateLimitReachedType"].as_str()),
        Some("workspace_owner_credits_depleted" | "workspace_member_credits_depleted")
    )
}

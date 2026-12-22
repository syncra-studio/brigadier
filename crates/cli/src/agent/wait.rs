//! `brigadier wait`: until a session stops working or needs its user, or its worker asks.

use super::{refuse, str_of};
use crate::workers;
use serde_json::{Value, json};
use std::path::Path;
use std::thread;
use std::time::{Duration, Instant};

/// Waits for the first of `ids` to stop working or need its user; what waits of the user's
/// terminals goes first, taken once [D316].
pub(crate) fn wait(
    data: &Path,
    me: &str,
    ids: &[String],
    secs: u64,
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
) -> Value {
    // A wait ends on its session's last message: a worker's, only within its own tree [D65 Q6].
    if let Some(no) = ids.iter().find_map(|id| workers::outside(data, me, id)) {
        return no;
    }
    // Its skill runs' results come to this wait, not into its turn meanwhile.
    let _held = workers::skill::waiting(data, me, ids);
    let mut reply = until(data, me, ids, secs, rows, here);
    if reply["ok"] == true
        && let Some(notes) = workers::take_shell(data, me)
    {
        reply["text"] = format!("{notes}\n\n{}", reply["text"].as_str().unwrap_or("")).into();
        reply["terminals"] = notes.into();
    }
    reply
}

/// Whether `id` is `me`'s own worker just started, with no row yet: it's at work, not gone.
pub(super) fn making(data: &Path, me: &str, id: &str) -> bool {
    workers::record(data, me, id).is_some() && !workers::over(data, me, id)
}

/// Whether the daemon lists `id`. One made a moment ago reaches a busy daemon's list only at its
/// next pass, so it gets a few seconds.
pub(super) fn listed(data: &Path, id: &str, rows: &dyn Fn() -> Vec<Value>) -> bool {
    let until = Instant::now() + Duration::from_secs(5);
    loop {
        let listed = rows().iter().any(|r| r["id"] == id);
        if listed || Instant::now() > until || brigadier_core::load(data, id).is_err() {
            return listed;
        }
        thread::sleep(Duration::from_millis(100));
    }
}

fn until(
    data: &Path,
    me: &str,
    ids: &[String],
    secs: u64,
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
) -> Value {
    let started = Instant::now();
    // A skill run is waited on for real: its caller wants its result now [D60].
    let mine = ids
        .iter()
        .all(|w| workers::record(data, me, w).is_some_and(|r| r.asked["skill"].is_null()));
    let mut state = String::new();
    loop {
        let rows = rows();
        for id in ids.iter().map(String::as_str) {
            let Some(row) = rows.iter().find(|r| r["id"] == id) else {
                if making(data, me, id) {
                    continue;
                }
                return refuse(&format!("Session {id} is gone."));
            };
            state = str_of(row, "state").to_string();
            // What the user told its worker comes at once, once, though it still works [D304].
            if let Some(told) = workers::told_take(data, me, id) {
                let done = row["running"] != true && !workers::owes(data, id);
                return json!({"ok": true, "done": done, "id": id, "state": state, "result": told, "text": told});
            }
            // Its worker's ask comes at once, though the worker is still at work [D131].
            if let Some(ask) = workers::take_ask(data, me, id) {
                let ask = led(data, me, &ask);
                return json!({"ok": true, "done": true, "id": id, "state": "asking", "result": ask, "text": ask});
            }
            let cut = state == "interrupted" && !crate::queue::goes_on(data, id);
            let idle = row["running"] != true
                && (cut || !workers::owes(data, id))
                && !crate::queue::will_go(data, id, row);
            if idle || state == "waiting_answer" || state == "asking" {
                let last = crate::relay::archive(data, id, false)
                    .into_iter()
                    .rev()
                    .find(|e| e.from == "agent");
                let last = last.map(|e| e.text).unwrap_or_default();
                // Its parent's own wait takes the worker's result, which then isn't sent again.
                if let Some(result) = workers::take(data, me, id, None, state == "interrupted") {
                    let result = led(data, me, &result);
                    return json!({"ok": true, "done": true, "id": id, "state": state, "last": last, "result": result, "text": result});
                }
                let text = (state == "waiting_answer")
                    .then(|| workers::for_user(data, me, id))
                    .flatten()
                    .unwrap_or_else(|| {
                        format!("{id} is {state}. Its last message:\n{}", last.trim_end())
                    });
                return json!({"ok": true, "done": true, "id": id, "state": state, "last": last, "text": text});
            }
        }
        // One's own workers' results and asks reach it by themselves, so a wait on them looks
        // once and returns: a wait in the background can't wake it with nothing new [D529, D599].
        if mine {
            // Each one's review or its time, context, compactions, rebirths and cost so far.
            let now = |id: &String| {
                let review =
                    workers::link(data, id).and_then(|l| workers::review_now(data, &l.review));
                review
                    .or_else(|| workers::now(data, id))
                    .map_or(id.clone(), |n| format!("{id} ({n})"))
            };
            let text = format!(
                "Still working: {}. Its result and questions come to you by themselves, so end your turn.",
                ids.iter().map(now).collect::<Vec<_>>().join(", ")
            );
            return json!({"ok": true, "done": false, "state": state, "text": text});
        }
        if started.elapsed() >= Duration::from_secs(secs) || !here() {
            let text = format!(
                "Still working after {secs}s: {}. Wait again, or end your turn and check later.",
                ids.join(", ")
            );
            return json!({"ok": true, "done": false, "state": state, "text": text});
        }
        thread::sleep(Duration::from_millis(500));
    }
}

/// A result or ask taken by a wait, led by Overnight's line as one delivered is (core's send).
pub(crate) fn led(data: &Path, me: &str, text: &str) -> String {
    let dir = brigadier_core::session_dir(data, me);
    let Some(line) = brigadier_core::overnight::load(&dir).lead() else {
        return text.into();
    };
    // Taken is told: the reminder doesn't say it again.
    brigadier_core::overnight::told(&dir);
    // A long one is cut from its start, so there the line ends it.
    match line.len() + text.len() + 2 > super::CAP {
        true => format!("{text}\n\n{line}"),
        false => format!("{line}\n\n{text}"),
    }
}

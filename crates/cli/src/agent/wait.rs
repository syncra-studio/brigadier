//! `brigadier wait`: until a session stops working or needs its user, or its worker asks.

use super::{refuse, str_of};
use crate::{peers::waits, workers};
use serde_json::{Value, json};
use std::path::Path;
use std::thread;
use std::time::{Duration, Instant};

/// How long a wait on a skill's run holds with no `--timeout`, in seconds.
const SKILL: u64 = 60;

/// Waits for the first of `ids` to stop working or need its user; what waits of the user's
/// terminals goes first, taken once [D316].
pub(crate) fn wait(
    data: &Path,
    me: &str,
    ids: &[String],
    secs: Option<u64>,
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
    secs: Option<u64>,
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
) -> Value {
    let started = Instant::now();
    let records: Vec<_> = ids.iter().map(|w| workers::record(data, me, w)).collect();
    // A skill run is waited on for real: its caller wants its result now [D60].
    let skill = |r: &workers::Record| !r.asked["skill"].is_null();
    let runs = records.iter().flatten().any(skill);
    let mine = !runs && records.iter().all(Option::is_some);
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
            if state == "waiting_answer" || state == "asking" || waits::rests(data, id, row) {
                // Told now, so no message says it again.
                waits::seen(data, me, id);
                let last = waits::last(data, id);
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
        // Another session's end comes as a message [D333]; the shell holds a short while at most.
        if !runs && let [id] = ids {
            let mid = match waits::end_of(data, me, id) {
                Ok(mid) => mid,
                Err(e) => return refuse(&e.to_string()),
            };
            let secs = secs.unwrap_or(0);
            if secs > 0
                && let Some(text) = waits::hold(data, &mid, secs, here)
            {
                return json!({"ok": true, "done": true, "id": id, "text": text});
            }
            let text = format!(
                "Still working: {id}. You get a message when it stops or needs its user, so end your turn."
            );
            return json!({"ok": true, "done": false, "state": state, "text": text});
        }
        let secs = secs.unwrap_or(SKILL);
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

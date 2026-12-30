//! A request's answer from agy: a waiter woken, a reply sent, or a prompt settled. Overlapping
//! steer prompts settle as one turn when the last one answers, keeping the first error; a steer's
//! own refusal is that steer's alone.

use super::notices::{self, ending};
use super::{Pending, State, emit, reply, updates::flush_buffers};
use brigadier_frames::system::s;
use serde_json::{Value, json};

type Answer = Result<Value, (i64, String)>;

pub(super) fn resolve(st: &mut State, then: Pending, result: Answer) {
    match then {
        Pending::Wait(tx) => drop(tx.send(result)),
        Pending::Prompt {
            cid,
            compact,
            turn,
            retry,
            steers,
        } => prompt(st, &cid, compact, turn, retry, steers, result),
    }
}

fn prompt(
    st: &mut State,
    cid: &str,
    compact: bool,
    turn: u64,
    retry: Option<Vec<Value>>,
    steers: Vec<String>,
    result: Answer,
) {
    flush_buffers(st);
    if compact {
        return compacted(st, cid, result);
    }
    let err = result.as_ref().err().map(|(_, m)| m.clone());
    reply(cid, err, None);
    // Stop's grace ran out and ended its turn already.
    if turn != st.turn {
        return;
    }
    st.prompts = st.prompts.saturating_sub(1);
    // A steer/flushed batch rejected while agy's question or permission waiter is still tearing
    // down is re-held and retried once agy resumes, never poisoning the running turn.
    if let (Err((-32603, msg)), Some(mut blocks)) = (&result, retry)
        && msg.contains("waiting for a permission or question answer")
        && st.prompts > 0
        && !st.stopped
        && st.held_retries < 3
    {
        st.held_retries += 1;
        blocks.append(&mut st.held);
        st.held = blocks;
        super::steer::again(st, &steers);
        st.flush_held = true;
        return;
    }
    // A steer agy refuses is refused alone; a lost conversation or a quota still ends the turn.
    let refused = (result.as_ref().err()).filter(|(c, m)| failed(*c, m)["kind"].is_null());
    let steer_refused = !steers.is_empty() && refused.is_some();
    let err = result.as_ref().err().map(|(_, m)| m.as_str());
    super::steer::settled(st, &steers, err);
    if st.turn_err.is_none() && !steer_refused {
        st.turn_err = failure(&result);
    }
    // A later prompt carries the turn on; a question holds it for its answer.
    let asking = st.asked
        && !st.stopped
        && result
            .as_ref()
            .is_ok_and(|r| r["stopReason"] != "cancelled");
    if st.prompts == 0 && !asking {
        super::question::flush_held(st);
    }
    if st.prompts > 0 || asking {
        return;
    }
    let notice = st.notice.take();
    let mut end = match (st.turn_err.take(), notice) {
        (Some(e), _) => e,
        (None, Some(n)) => ending(&n),
        // Cancelled by Stop: an end, not an error.
        (None, None) => {
            let ok = result
                .as_ref()
                .is_ok_and(|r| ok_stop(s(r, &["stopReason"])));
            json!({"ok": ok || (steer_refused && !st.stopped)})
        }
    };
    if let Ok(r) = &result {
        end["usage"] = r["usage"].clone();
    }
    end_turn(st, end);
}

/// A prompt's own failure: an RPC error, or a stop agy names that isn't a clean one.
fn failure(result: &Answer) -> Option<Value> {
    match result {
        Err((code, msg)) => Some(failed(*code, msg)),
        Ok(r) => {
            let stop = s(r, &["stopReason"]);
            (!ok_stop(stop) && stop != "cancelled")
                .then(|| json!({"ok": false, "error": format!("Stopped: {stop}")}))
        }
    }
}

fn ok_stop(stop: &str) -> bool {
    matches!(stop, "" | "end_turn" | "max_tokens")
}

/// A failed request's end, read for a lost conversation or a quota.
pub(super) fn failed(code: i64, msg: &str) -> Value {
    let mut end = json!({"ok": false, "code": code, "error": msg});
    if code == -32002 || notices::lost(msg) {
        end["kind"] = "unresumable".into();
        end["error"] = notices::words(msg).into();
    } else if notices::quota(msg) {
        end["kind"] = "limited".into();
        end["resets"] = notices::resets_at(msg).into();
    }
    end
}

/// `/compact` done only when agy compacted: a failed or cancelled one marks compaction failed.
fn compacted(st: &mut State, cid: &str, result: Answer) {
    st.compacting = false;
    let notice = st.notice.take();
    let cancelled = result
        .as_ref()
        .is_ok_and(|r| r["stopReason"] == "cancelled");
    let err = match (&result, &notice) {
        (Err((_, m)), _) => Some(m.clone()),
        (Ok(_), Some(n)) => Some(n.clone()),
        (Ok(_), None) => None,
    };
    reply(cid, err, None);
    match (result, notice) {
        (Err((code, msg)), _) => {
            emit("brigadier.compaction", json!({"state": "failed"}));
            end_turn(st, failed(code, &msg));
        }
        (Ok(_), Some(n)) => {
            emit("brigadier.compaction", json!({"state": "failed"}));
            end_turn(st, ending(&n));
        }
        (Ok(_), None) if cancelled => {
            emit("brigadier.compaction", json!({"state": "failed"}));
            end_turn(st, json!({"ok": false}));
        }
        (Ok(_), None) => {
            st.in_turn = false;
            st.turn += 1;
            // Its first reading after is what `/compact` left, not a compaction of agy's own.
            st.used = 0;
            emit("brigadier.compaction", json!({"state": "done"}));
        }
    }
}

/// The turn's end, and what agy still runs in the background past it.
pub(super) fn end_turn(st: &mut State, end: Value) {
    st.in_turn = false;
    st.wake = false;
    st.prompts = 0;
    st.turn += 1;
    st.turn_err = None;
    st.notice = None;
    st.pending_ask = None;
    st.awaiting.clear();
    st.flush_held = false;
    st.held_retries = 0;
    st.step_open = false;
    // Stop's cancel ends its shell calls with it: none waits to wake agy.
    let bg = st.open_bg.len();
    if st.stopped {
        st.open_bg.retain(|id| st.schedules.contains(id));
    }
    st.running.retain(|id| st.open_bg.contains(id));
    st.schedules.retain(|id| st.open_bg.contains(id));
    st.out.retain(|id, _| st.running.contains(id));
    let clean = end["ok"] != false;
    st.failed = !clean;
    super::steer::yielded(st);
    for (_, mut end) in std::mem::take(&mut st.subagents) {
        if !end.is_null() {
            if st.stopped {
                end["status"] = "cancelled".into();
            }
            emit("brigadier.tool_end", end);
        }
    }
    // Said while the turn is open, so it's the turn that started them.
    if !st.open_bg.is_empty() || st.open_bg.len() != bg {
        let ids: Vec<&str> = st.open_bg.iter().map(String::as_str).collect();
        emit("brigadier.pending", json!(ids));
    }
    emit("brigadier.turn_end", end);
    super::steer::carry(st, clean);
}

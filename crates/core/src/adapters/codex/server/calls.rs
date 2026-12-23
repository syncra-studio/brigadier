//! A mapped command's call in its turn's place [D54]: `review/start`, which runs a turn of
//! Codex's; `thread/goal/*`, where an active goal starts Codex's own turn and a paused or cleared
//! one starts none; `thread/name/set`, a control's, and `turn/settings/update`, a pick's, which open
//! no turn.

use super::{Pending, QUIET, State, ask, reply, say};
use crate::adapters::LATER;
use serde_json::{Value, json};

/// The line's call, if it names one; whether it did.
pub(super) fn send(st: &mut State, c: &Value, thread: &str, cid: &str) -> bool {
    let (goal, cid) = (&c["goal"], cid.to_string());
    let (method, params, then) = if c["review"].is_object() {
        let params = json!({"threadId": thread, "target": c["review"], "delivery": "inline"});
        ("review/start", params, Pending::Reply(cid))
    } else if goal["clear"] == true {
        (
            "thread/goal/clear",
            json!({"threadId": thread}),
            Pending::Goal(cid),
        )
    } else if goal.is_object() {
        let mut params = goal.clone();
        params["threadId"] = thread.into();
        let then = match goal["status"] == "active" {
            true => Pending::Reply(cid),
            false => Pending::Goal(cid),
        };
        ("thread/goal/set", params, then)
    } else if c["name"].is_string() {
        let params = json!({"threadId": thread, "name": c["name"]});
        ("thread/name/set", params, Pending::Reply(cid))
    } else if c["settings"].is_object() {
        if st.turn.is_empty() {
            reply(&cid, Some(LATER.into()));
            return true;
        }
        let mut params = c["settings"].clone();
        params["threadId"] = thread.into();
        params["turnId"] = st.turn.clone().into();
        let then = Pending::Settings(cid, c["settings"].clone());
        ("turn/settings/update", params, then)
    } else {
        return false;
    };
    ask(st, method, params, then);
    true
}

/// A pick the running turn took from its next step on: the turns after it, Codex's own too, keep it.
/// One whose turn is gone, or that this Codex can't take in a turn, waits for the next message.
pub(super) fn settings(st: &mut State, cid: &str, set: Value, result: Result<Value, String>) {
    let error = match result {
        Ok(r) if r["status"] == "applied" => {
            for key in ["model", "effort"] {
                if !set[key].is_null() {
                    st.last_turn[key] = set[key].clone();
                }
            }
            let mut params = set;
            params["threadId"] = st.thread.clone().into();
            ask(st, "thread/settings/update", params, QUIET);
            None
        }
        Ok(_) => Some(LATER.into()),
        Err(e)
            if e.contains("unknown variant")
                || e.contains("require the step_model_switching feature")
                || e.starts_with("the destination changes ")
                || e.ends_with("model has only fallback metadata")
                || e.starts_with("Change the model on the next turn ") =>
        {
            Some(LATER.into())
        }
        Err(e) => Some(e),
    };
    reply(cid, error);
}

/// A goal paused or cleared: Codex runs no turn, so the one its message opened ends here, saying
/// what it did, as Codex's TUI does ("Goal paused").
pub(super) fn goal(cid: &str, result: Result<Value, String>) {
    let Ok(done) = result else {
        return reply(cid, result.err());
    };
    reply(cid, None);
    let status = done["goal"]["status"].as_str().unwrap_or("cleared");
    let text = format!("Goal {status}.");
    say(json!({"method": "turn/started", "params": {}}));
    let item = json!({"type": "agentMessage", "id": cid, "text": text});
    say(json!({"method": "item/completed", "params": {"item": item}}));
    let turn = json!({"status": "completed"});
    say(json!({"method": "turn/completed", "params": {"turn": turn}}));
}

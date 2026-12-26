//! An input given to an agent that acks, settled by its reply [D222].

use crate::adapters;
use serde_json::Value;
use std::thread;
use std::time::{Duration, Instant};

/// An input written to an agent that acks is applied only once its reply names the command id
/// [D222]: delivered on success, refused with the agent's reason on an error, and with its agent
/// gone, or no reply in time from one not answering, logged, so uncertain: sent again by itself
/// only after a crash. Any other reply is returned as is.
pub fn applied(dir: &std::path::Path, cid: &str, mut reply: Value) -> Value {
    if reply["result"] != "sent" {
        return reply;
    }
    let started = Instant::now();
    let f = crate::fold(dir, true).ok();
    let agent = f.and_then(|f| adapters::get(&f.fold.backend));
    let wait = agent.map_or(CONFIRM_WAIT, |a| Duration::from_millis(a.confirm_ms()));
    // A steer waiting for its agent to read it is no turn of its own: it keeps the clock.
    let reads = agent.is_some_and(|a| a.steer_waits_for_ack());
    let mut pause = Duration::from_millis(2);
    let (result, error, why) = loop {
        let f = crate::fold(dir, true).ok();
        // Given back with a Recover's or a switch's message, that one's reply is its own [D66].
        let mut cid = cid;
        for _ in 0..16 {
            let link = f.as_ref().and_then(|f| f.fold.replies.get(cid));
            match link
                .filter(|r| r["how"] == "resent")
                .and_then(|r| r["as"].as_str())
            {
                Some(next) => cid = next,
                None => break,
            }
        }
        if let Some(r) = f.as_ref().and_then(|f| f.fold.replies.get(cid)) {
            break match r["error"].as_str() {
                None => ("delivered", Value::Null, Value::Null),
                // Settled by a Recover that couldn't tell: not the agent's refusal.
                Some(_) if !r["how"].is_null() => {
                    ("logged", "the agent didn't confirm it".into(), Value::Null)
                }
                Some(e) => ("refused", "agent".into(), e.into()),
            };
        }
        if let Some(l) = f.as_ref().and_then(|f| f.fold.last.as_ref())
            && l["cid"] == cid
            && l["outcome"] == "failed"
        {
            break ("logged", "the agent couldn't start".into(), Value::Null);
        }
        // Its agent or its host is gone without confirming it: no reply can come now [D66].
        if let Some(f) = f.as_ref().map(|f| &f.fold)
            && f.acking.contains_key(cid)
            && (f.child.as_ref().is_some_and(|c| c.exited)
                || f.turns()
                    .any(|t| t.orphaned && t.cid.as_deref() == Some(cid))
                || !brigadier_frames::lock_held(&dir.join("owner.lock")))
        {
            break (
                "logged",
                "the agent stopped before confirming it".into(),
                Value::Null,
            );
        }
        // A turn of its own not begun, its host alive (checked above) and its agent not ended: the
        // agent's reply settles it, however long its start takes (its servers, a loaded Mac)
        // [D186]. A steer keeps the clock: one held by a Stop is answered only on Resume.
        let answering = f.as_ref().is_some_and(|f| {
            let f = &f.fold;
            f.acking.contains_key(cid)
                && f.child.as_ref().is_none_or(|c| !c.exited)
                && f.turns().any(|t| {
                    t.cid.as_deref() == Some(cid) && t.delivered.is_none() && !(t.mid && reads)
                })
        });
        // However slow its start, an agent that never answers can't hold the sender for good.
        if started.elapsed() > wait && !answering || started.elapsed() > ANSWER_WAIT {
            break ("logged", "the agent didn't confirm it".into(), Value::Null);
        }
        thread::sleep(pause);
        pause = (pause * 2).min(Duration::from_millis(50));
    };
    reply["ok"] = (result != "refused").into();
    (reply["result"], reply["error"], reply["why"]) = (result.into(), error, why);
    reply
}

/// How long an agent may take to confirm an input or new setup (proposed).
pub(crate) const CONFIRM_WAIT: Duration = Duration::from_secs(10);
/// The longest an answering agent may take to confirm one (proposed).
const ANSWER_WAIT: Duration = Duration::from_secs(300);

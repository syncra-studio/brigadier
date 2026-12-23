//! Steers in OpenCode's inbox: each confirmed when OpenCode says it took it in
//! (`session.inbox.delivered`), never when it was only accepted [D6]. The strip's waiting rows
//! wait there too, for the turn's end (`delivery: "queue"`) [D65 Q19].

use super::super::http::Server;
use super::{Shared, State, say};
use serde_json::{Value, json};
use std::collections::HashSet;

/// An inbox item's delivery or cancel seen before its POST's answer named it.
const TOOK: &str = "\0took";
const TOOK_BACK: &str = "\0took-back";
const CANCELLED: &str = "Cancelled before the agent read it.";

/// A steer's POST answered with its inbox id: its receipt can beat this answer, then it was taken
/// in already, or cancelled; else it waits for one, a `queue`d one in the strip's rows.
pub(super) fn answered(state: &Shared, id: &str, inbox: String, queue: bool) {
    let mut st = state.lock().unwrap();
    if queue && !st.steering.contains_key(&inbox) {
        st.queued.insert(inbox.clone());
    }
    match st.steering.remove(&inbox) {
        Some(how) => {
            drop(st);
            let error = how.starts_with(TOOK_BACK).then_some(CANCELLED);
            say(json!({"type": "brigadier.reply", "data": {"id": id, "error": error}}));
        }
        None => drop(st.steering.insert(inbox, id.into())),
    }
}

/// OpenCode took an inbox item in, or withdrew it.
pub(super) fn receipt(st: &mut State, inbox: &str, took_back: bool) {
    st.queued.remove(inbox);
    match st.steering.remove(inbox) {
        Some(cid) if !cid.starts_with('\0') => {
            let error = took_back.then_some(CANCELLED);
            say(json!({"type": "brigadier.reply", "data": {"id": cid, "error": error}}));
        }
        // Before its POST's answer named it: kept for that answer to settle, a minute at most, as
        // most are inputs no steer's answer will name.
        _ => {
            let now = brigadier_frames::log::now_ms();
            let fresh = |v: &String| {
                let at = v.rsplit(':').next()?.parse::<u64>().ok()?;
                (now.saturating_sub(at) < 60_000).then_some(())
            };
            st.steering
                .retain(|_, v| !v.starts_with('\0') || fresh(v).is_some());
            let how = if took_back { TOOK_BACK } else { TOOK };
            st.steering.insert(inbox.into(), format!("{how}:{now}"));
        }
    }
}

/// Steers it took in while the stream was down: no longer in the inbox of its session or a
/// subagent's, so delivered, as OpenCode keeps an item there till then [D6]. An inbox it can't
/// read settles nothing.
pub(super) fn took_while_away(server: &Server, state: &Shared) {
    let sessions: Vec<String> = {
        let st = state.lock().unwrap();
        if !st.steering.values().any(|c| !c.starts_with('\0')) {
            return;
        }
        std::iter::once(st.session.clone())
            .chain(st.children.keys().cloned())
            .collect()
    };
    let mut pending = HashSet::new();
    for s in sessions {
        let Some(items) = waiting(server, &s) else {
            return;
        };
        pending.extend(
            items
                .iter()
                .filter_map(|i| i["id"].as_str().map(String::from)),
        );
    }
    let taken: Vec<String> = {
        let mut st = state.lock().unwrap();
        let gone: Vec<String> = (st.steering.iter())
            .filter(|(inbox, cid)| !cid.starts_with('\0') && !pending.contains(*inbox))
            .map(|(inbox, _)| inbox.clone())
            .collect();
        gone.iter().filter_map(|i| st.steering.remove(i)).collect()
    };
    for cid in taken {
        say(json!({"type": "brigadier.reply", "data": {"id": cid, "error": null}}));
    }
}

/// What waits in session `s`'s inbox, oldest first; None when it can't be read.
pub(super) fn waiting(server: &Server, s: &str) -> Option<Vec<Value>> {
    let path = format!("/api/session/{s}/inbox");
    let (code, body) = server.request("GET", &path, &Value::Null).ok()?;
    let v: Value = serde_json::from_str(&body).ok().filter(|_| code < 300)?;
    v["data"].as_array().cloned()
}

/// A waiting row's Delete or Edit (`DELETE inbox/:id`), or its Send now (`PATCH` to a steer),
/// only while OpenCode still holds it; one it took in already is sent, and says so.
pub(super) fn change(server: &Server, state: &Shared, c: &Value) {
    let (of, steer) = (&c["inbox"]["of"], c["inbox"]["delivery"] == "steer");
    let (session, inbox) = {
        let st = state.lock().unwrap();
        let inbox = (st.steering.iter())
            .find(|(_, cid)| **cid == *of)
            .map(|(i, _)| i.clone());
        (st.session.clone(), inbox)
    };
    // Still there: Some(true); taken in: Some(false); its inbox unread: None, which proves nothing.
    let held = |i: &String| {
        waiting(server, &session).map(|w| w.iter().any(|item| item["id"] == i.as_str()))
    };
    let error = match inbox.as_ref().map(|i| (i, held(i))) {
        None | Some((_, Some(false))) => Some(crate::adapters::ALREADY_SENT.to_string()),
        Some((_, None)) => Some("OpenCode's queue couldn't be read.".to_string()),
        Some((i, Some(true))) => {
            let path = format!("/api/session/{session}/inbox/{i}");
            let done = match steer {
                true => server.request("PATCH", &path, &json!({"delivery": "steer"})),
                false => server.request("DELETE", &path, &Value::Null),
            };
            let ok = done.as_ref().is_ok_and(|(code, _)| *code < 300);
            if steer && ok {
                state.lock().unwrap().queued.remove(i);
            } else if ok {
                // Settled here, not by its `cancelled` event, which a stream down would miss.
                receipt(&mut state.lock().unwrap(), i, true);
            }
            match done {
                Ok(_) if ok => None,
                Ok((code, body)) => Some(format!("OpenCode said {code}: {body}")),
                Err(e) => Some(e.to_string()),
            }
        }
    };
    say(json!({"type": "brigadier.reply", "data": {"id": c["id"], "error": error}}));
}

/// A Stop: the strip's rows and the steers still waiting in its inbox are cancelled first, so
/// their receipts give them back before the turn ends, and nothing runs after the Stop [D75 T2].
pub(super) fn withdraw(server: &Server, state: &Shared) {
    let (session, held) = {
        let st = state.lock().unwrap();
        let steers = (st.steering.iter()).filter(|(_, cid)| !cid.starts_with('\0'));
        let held: HashSet<String> = (steers.map(|(i, _)| i.clone()))
            .chain(st.queued.iter().cloned())
            .collect();
        (st.session.clone(), held)
    };
    for i in held {
        let path = format!("/api/session/{session}/inbox/{i}");
        let ok = (server.request("DELETE", &path, &Value::Null)).is_ok_and(|(code, _)| code < 300);
        // One it couldn't cancel stays in its inbox past the Stop: tracked for the next one.
        if ok {
            receipt(&mut state.lock().unwrap(), &i, true);
        }
    }
}

/// What a helper gone before it was taken in left in its inbox: the strip holds its rows, and what
/// carries the turn on takes its messages, so they go once, never also from here.
pub(super) fn left_behind(server: &Server, state: &Shared) {
    let session = state.lock().unwrap().session.clone();
    for item in waiting(server, &session).unwrap_or_default() {
        let ours = item["payload"]["metadata"]["brigadier"].is_string();
        if ours || item["delivery"] == "queue" && item["type"] == "user" {
            let path = format!(
                "/api/session/{session}/inbox/{}",
                item["id"].as_str().unwrap_or("")
            );
            let _ = server.request("DELETE", &path, &Value::Null);
        }
    }
}

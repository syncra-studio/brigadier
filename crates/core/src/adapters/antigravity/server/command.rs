//! Brigadier's stdin commands to the helper: open, turn, steer, answer, Stop and `/compact`.

use super::open::{apply_settings, open_session};
use super::{
    Pending, Shared, ask, elicitation, emit, notify, question, reply, settle, steer,
    updates::flush_buffers, write_rpc,
};
use crate::adapters::antigravity::hooks;
use serde_json::{Value, json};
use std::thread;
use std::time::Duration;

/// How long a Stopped prompt may run on before its turn ends without agy's answer.
const CANCEL_GRACE: u64 = 15;

pub(super) fn command(state: &Shared, c: &Value) -> Result<(), String> {
    if c["open"].is_object() {
        return open_session(state, c);
    }
    let cid = c["id"].as_str().unwrap_or("").to_string();
    if c["interrupt"] == true {
        interrupt(state);
        reply(&cid, None, None);
        return Ok(());
    }
    if c["compact"] == true {
        let mut st = state.lock().unwrap();
        let sid = st.session_id.clone();
        st.compacting = true;
        st.in_turn = true;
        emit("brigadier.compaction", json!({"state": "running"}));
        let turn = st.turn;
        ask(
            &mut st,
            "session/prompt",
            json!({"sessionId": sid, "prompt": [{"type": "text", "text": "/compact"}]}),
            Pending::Prompt {
                cid,
                compact: true,
                turn,
                retry: None,
                steers: vec![],
            },
        );
        return Ok(());
    }
    if let Some(text) = c["answer"]["text"].as_str() {
        let mut st = state.lock().unwrap();
        reply(&cid, None, None);
        question::send(
            &mut st,
            vec![json!({"type": "text", "text": text})],
            String::new(),
            false,
        );
        return Ok(());
    }
    if c["answer"].is_object() {
        answer(state, c, &cid);
        return Ok(());
    }
    let (payload, is_steer) = if c["steer"].is_object() {
        (&c["steer"], true)
    } else if c["turn"].is_object() {
        (&c["turn"], false)
    } else {
        return Ok(());
    };
    let prompt = payload["prompt"].as_array().cloned().unwrap_or_default();
    // Mid-turn agy may not answer a setting till its prompt ends: a steer goes as it is, answered
    // once agy reads it; a turn racing a wakeup already open, at once, delivered once written.
    {
        let mut st = state.lock().unwrap();
        // Refused back to the queue: a steer into `/compact` would leave its prompt unsettled, and
        // one after a Stop or failure isn't the user's new turn.
        let refuse = if is_steer && st.compacting {
            Some("Antigravity is compacting: it goes after.")
        } else if is_steer && !st.in_turn && c["turn"].is_null() && (st.stopped || st.failed) {
            Some("The turn ended before Antigravity read it.")
        } else {
            None
        };
        if let Some(why) = refuse {
            reply(&cid, Some(why.into()), None);
            return Ok(());
        }
        if st.in_turn && is_steer {
            flush_buffers(&mut st);
            steer::steer(&mut st, cid, prompt);
            return Ok(());
        }
        if st.in_turn && st.wake {
            flush_buffers(&mut st);
            let level = st.level.clone();
            let sent = question::held(&mut st, &payload["prompt"])
                || question::send(&mut st, prompt, String::new(), true);
            let err = (!sent).then(|| "Antigravity stopped taking requests".to_string());
            reply(&cid, err, Some(&level));
            return Ok(());
        }
    }
    if !is_steer && let Err(e) = apply_settings(state, payload) {
        reply(&cid, Some(e), None);
        return Ok(());
    }
    let mut st = state.lock().unwrap();
    st.summary = payload["summary"] == true;
    st.sealed = payload["sealed"] == true;
    st.in_turn = true;
    st.wake = false;
    st.seen_tools.clear();
    st.step_open = false;
    st.stopped = false;
    emit("brigadier.turn_start", json!({}));
    reply(&cid, None, Some(&st.level.clone()));
    question::send(&mut st, prompt, String::new(), false);
    Ok(())
}

/// Stop: agy cancels its prompt, a waiting question or form is dropped, and a turn with no prompt
/// left ends now; one agy doesn't answer ends after a grace.
fn interrupt(state: &Shared) {
    let mut st = state.lock().unwrap();
    let sid = st.session_id.clone();
    if !sid.is_empty() {
        notify(&mut st, "session/cancel", json!({"sessionId": sid}));
    }
    st.stopped = true;
    steer::cancel(&mut st);
    elicitation::cancel(&mut st);
    super::perm::cancel(&mut st);
    st.flush_held = false;
    st.notes.clear();
    hooks::clear(&st.session_dir);
    st.asked = false;
    st.pending_ask = None;
    if let Some(card) = st.ask_card.take() {
        emit("brigadier.resolved", json!({"id": card}));
    }
    if !st.in_turn || st.compacting {
        return;
    }
    if st.prompts == 0 {
        flush_buffers(&mut st);
        settle::end_turn(&mut st, json!({"ok": false}));
        return;
    }
    let (turn, state) = (st.turn, state.clone());
    thread::spawn(move || {
        thread::sleep(Duration::from_secs(CANCEL_GRACE));
        let mut st = state.lock().unwrap();
        if st.turn == turn && st.in_turn {
            flush_buffers(&mut st);
            settle::end_turn(&mut st, json!({"ok": false}));
        }
    });
}

/// An approval's, question's or form's answer, as the JSON-RPC result of agy's request.
fn answer(state: &Shared, c: &Value, cid: &str) {
    let (rid, result) = (c["answer"]["rid"].clone(), c["answer"]["result"].clone());
    let mut st = state.lock().unwrap();
    if c["grant"].is_object() {
        st.grants.push(c["grant"].clone());
    }
    let form = st.elicit.as_ref().is_some_and(|(r, _)| *r == rid);
    if form {
        st.elicit = None;
    }
    st.awaiting.remove(&super::perm::rid_str(&rid));
    match c["after"].as_str() {
        Some(said) if c["said"] == true => st.notes.push(json!({"type": "text", "text": said})),
        // Before the reply, so agy's next step finds it.
        Some(why) => hooks::inject(&st.session_dir, why),
        None => {}
    }
    let sent = write_rpc(
        &mut st,
        json!({"jsonrpc": "2.0", "id": rid, "result": result}),
    );
    // agy rejects a follow-up session/prompt until its answered waiter finishes tearing down;
    // flush held blocks (images, steers, an answer in the user's own words) once agy emits the next
    // progress event.
    let held = !st.held.is_empty() || !st.notes.is_empty() || steer::unsent(&st);
    if sent.is_ok() && held && st.elicit.is_none() && st.awaiting.is_empty() {
        st.flush_held = true;
    }
    reply(cid, sent.err(), None);
}

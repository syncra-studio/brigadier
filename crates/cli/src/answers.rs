//! The user's answer to a drawing, sent as their message: one each, into the turn that runs, and
//! checked again as it goes in. Only the app's own commands send one, never an agent's.

use brigadier_core::{self as core, Spec, answer, draw, thread::Thread};
use serde_json::{Value, json};
use std::io;
use std::path::Path;

pub(crate) fn read(dir: &Path) -> io::Result<Thread> {
    let mut saved = core::thread::Saved::view(dir);
    for _ in 0..3 {
        saved.advance(dir, false)?;
        if !saved.rewound {
            return Ok(saved.thread);
        }
        saved = core::thread::Saved::default();
    }
    Err(io::Error::other(
        "The chat changed while it was read. Try again.",
    ))
}

/// What an agent of a chat from before drawings hears of the command it was told of then.
pub(super) const GONE: &str =
    "`brigadier a2ui` is gone. Draw it instead: `brigadier draw help` shows how.";

/// An agent's `draw` command, or the `a2ui` it was before: off, one line and nothing else of either.
pub(super) fn agent(data: &Path, me: &str, args: &[String]) -> Value {
    if !answer::enabled(data) {
        return json!({"ok": true, "text": answer::OFF});
    }
    match args[0] == "draw" {
        true => super::draw::agent(data, me, &args[1..]),
        false => json!({"ok": false, "error": GONE}),
    }
}

/// The command id after an answer's own words, or a new one.
pub(super) fn cid(rest: &[String]) -> io::Result<String> {
    match rest {
        [] => Ok(super::control::new_cid()),
        [flag, cid] if flag == "--cid" => core::check_id(cid).map(|()| cid.clone()),
        _ => Err(io::Error::other(super::USAGE)),
    }
}

/// Re-check a queued or immediate answer against the same log the host will append to.
pub(super) fn guard(dir: &Path, req: &mut Value, ping: &Value) -> io::Result<()> {
    let len = ping["len"]
        .as_u64()
        .ok_or_else(|| io::Error::other("The chat log is unavailable."))?;
    let thread = read(dir)?;
    let known = req["cid"]
        .as_str()
        .is_some_and(|cid| thread.status_fold().cids.contains_key(cid));
    if !known {
        thread.check_answer(&req["parts"], req["retry_of"].as_str())?;
    }
    if req["if_len"].is_null() {
        req["if_len"] = len.into();
    }
    Ok(())
}

/// Sends the answer `submitted` once: its short text the button's words, the agent reads it whole.
pub(super) fn send(data: &Path, spec: &Spec, cid: String, submitted: Value) -> io::Result<Value> {
    let mut parts = json!({draw::KEY: submitted});
    let target = answer::target(&parts).ok_or_else(|| io::Error::other("Invalid answer."))?;
    let waiting = super::queue::answering(&spec.dir, &target)?;
    let thread = read(&spec.dir)?;
    // The same answer sent again is this one, not a second.
    if thread.status_fold().cids.contains_key(&cid) || waiting.as_ref() == Some(&cid) {
        return Ok(json!({"ok":true,"cid":cid,"dup":true}));
    }
    if waiting.is_some() {
        return Err(io::Error::other(answer::ANSWERED));
    }
    let text = (thread.check_answer(&parts, None)?).unwrap_or_else(|| "Skipped".into());
    let submitted = &parts[draw::KEY];
    let row = draw::target(submitted).and_then(|id| thread.drawing(id));
    let words = draw::words(row.unwrap_or(&Value::Null), submitted);
    parts["parts"] = json!([words]);
    parts["attachmentIds"] = json!([]);
    let mut send: Vec<String> = vec![
        "send".into(),
        spec.id.clone(),
        text,
        "--parts".into(),
        parts.to_string(),
        "--cid".into(),
        cid,
    ];
    // Into the turn that runs; with none, or one that can't take it now, as any message goes.
    let turn = thread.status_fold().turn.as_ref();
    if turn.is_some_and(|turn| !turn.stopping) {
        send.push("--steer".into());
    }
    super::send::message(data, &send, false)
}

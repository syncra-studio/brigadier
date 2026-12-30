//! An answer's images and files, on their way with it.

use super::refused;
use crate::owner;
use brigadier_core as core;
use brigadier_core::message::answers::Answers;
use serde_json::{Value, json};
use std::io;
use std::path::Path;

/// `req` with `control` and the answer's files, in the log beside its words.
pub(super) fn with(mut req: Value, control: &mut Value, given: &Answers) -> Value {
    if given.filed() {
        control["files"] = given.files.clone().into();
        req["parts"] = given.parts.clone();
    }
    req["control"] = control.clone();
    req
}

/// The answer's images, as a steer to what `asked`, just before it: no CLI's own answer carries one,
/// and an agent reads them straight after the answer that lets its turn go on. None, Null.
pub(super) fn beside(given: &Answers, asked: &Value) -> Value {
    if given.images.is_empty() {
        return Value::Null;
    }
    let text = given.beside(&asked["items"]);
    json!({"kind": "steer", "text": text, "images": given.images, "request": asked})
}

/// One command id for the answer to `request`, so it's never sent twice.
fn once(request: &str, asked: &Value) -> String {
    let plain = request.chars().filter(char::is_ascii_alphanumeric).take(80);
    format!(
        "{}{}-{}",
        crate::queue::LATE,
        asked["left"],
        plain.collect::<String>()
    )
}

/// The answers (`raw` as the card sent them) to a question a limit left up, as the user's own
/// message with each question they answer: into the turn that runs, else as the next one, behind
/// what carries the chat on. Its card closes once that's taken. None for any other request.
/// `behind`: the daemon's switch of its limit is due, and goes first.
pub(super) fn late(
    data: &Path,
    id: &str,
    request: &str,
    raw: &[Value],
    given: &Answers,
    behind: bool,
) -> io::Result<Option<Value>> {
    let spec = core::load(data, id)?;
    let f = core::fold(&spec.dir, true)?.fold;
    let Some(asked) = f.kept.get(request).filter(|r| r["left"].is_u64()) else {
        return Ok(None);
    };
    let items = asked["items"].as_array().cloned().unwrap_or_default();
    if raw.len() != items.len()
        || raw
            .iter()
            .any(|a| !a.is_string() && !a.is_null() && !a.is_object())
    {
        return Ok(Some(refused("invalid", "answers".into())));
    }
    let (mut text, mut parts, mut files) = (String::new(), vec![], vec![]);
    for ((q, a), said) in items.iter().zip(raw).zip(&given.said) {
        if a.is_null() {
            continue;
        }
        let gap = if text.is_empty() { "" } else { "\n\n" };
        let ask = format!("{gap}{}\n", q["text"].as_str().unwrap_or(""));
        text += &format!("{ask}{}", said.as_str().unwrap_or(""));
        parts.push(ask.into());
        match a["parts"].as_array() {
            Some(p) => parts.extend(p.iter().cloned()),
            None => parts.push(a.clone()),
        }
        files.extend(a["attachmentIds"].as_array().into_iter().flatten().cloned());
    }
    let cid = once(request, asked);
    if !text.is_empty() {
        let mut args = ["send", id, &text, "--cid", &cid]
            .map(String::from)
            .to_vec();
        if raw.iter().any(Value::is_object) {
            let draft = json!({"parts": parts, "attachmentIds": files});
            args.extend(["--parts".into(), draft.to_string()]);
        }
        let go = |how: Option<&str>| {
            let mut args = args.clone();
            args.extend(how.map(String::from));
            crate::send::send(data, &args)
        };
        // Its limit still holds: behind what carries it on, which `queue::late` then gives it to.
        let worker = crate::workers::link(data, id).is_some();
        let waits = behind
            || f.limit.is_some()
                && (worker
                    || core::overnight::load(&spec.dir).night()
                    || crate::accounts::reset::row(&spec, &f, false)
                        .is_some_and(|r| r["cid"].is_string() || r["held"] == "unknown"));
        let mut reply = go(match (f.turn.is_some(), waits) {
            (true, _) => Some("--steer"),
            (false, true) => Some("--behind"),
            (false, false) => None,
        })?;
        // An agent that takes nothing mid-turn gets it when its turn ends.
        if f.turn.is_some() && reply["result"] == "refused" {
            reply = go(None)?;
        }
        let result = reply["result"].as_str();
        if reply["ok"] != true && !matches!(result, Some("delivered" | "logged")) {
            return Ok(Some(reply));
        }
    }
    let mut control = json!({"answers": given.said});
    if given.filed() {
        control["files"] = given.files.clone().into();
    }
    close(data, id, request, &cid, control)?;
    Ok(Some(json!({"ok": true, "result": "delivered", "cid": cid})))
}

/// A lead's answer to `request` of its worker's, its own or the user's (`by`), one a limit left up,
/// as its message to it.
pub(super) fn lead(
    data: &Path,
    id: &str,
    request: &str,
    text: &str,
    by: &str,
) -> io::Result<Option<Value>> {
    let dir = core::session_dir(data, id);
    let f = core::fold(&dir, true)?.fold;
    let asked = f.kept.get(request).filter(|r| r["left"].is_u64());
    let (Some(asked), Some(l)) = (asked, crate::workers::link(data, id)) else {
        return Ok(None);
    };
    let cid = once(request, asked);
    let q = asked["items"][0]["text"].as_str().unwrap_or("");
    let said = format!("{text}\n\n(In answer to your question: {q})");
    let origin = format!("peer:{}", l.parent);
    crate::queue::add_peer(&dir, &cid, &origin, &said, |_| Ok(None))?;
    close(data, id, request, &cid, json!({"reply": text, "by": by}))?;
    if f.turn.is_some() {
        crate::queue::late(data, id);
    }
    Ok(Some(json!({"ok": true, "result": "queued", "cid": cid})))
}

/// Its card closes, its row showing the answer.
fn close(data: &Path, id: &str, request: &str, cid: &str, mut control: Value) -> io::Result<()> {
    (control["kind"], control["request"]) = ("answer".into(), request.into());
    let item = json!({"kind": "resolved", "id": request, "decision": "answered", "cid": cid, "control": control});
    owner::ensure(data, &core::load(data, id)?)?;
    let note = json!({"op": "note", "data": {"event": "question", "item": item}});
    owner::call(data, id, note).map(|_| ())
}

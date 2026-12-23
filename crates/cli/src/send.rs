//! `send`: the composer's message, and the queue it waits in when it can't go now.

use crate::{arg, control, flag, has, owner, parts, queue, unsent, workers};
use brigadier_core as core;
use serde_json::{Value, json};
use std::io;
use std::path::Path;

/// `send`: a message from the composer, at once or steered [D30, D54]. It never answers a card: `answer` does, by its id.
pub(crate) fn send(data: &Path, args: &[String]) -> io::Result<Value> {
    let reply = go(data, args);
    // Its comments on designs go on the board with it, a lost reply's too; queued, the queue does it.
    if let Some(cid) = flag(args, "--cid") {
        let dir = core::session_dir(data, arg(args, 1)?);
        crate::relay::mockup::comment(&dir, None, &parts(args)?, cid);
    }
    reply
}

fn go(data: &Path, args: &[String]) -> io::Result<Value> {
    let (id, text, parts) = (arg(args, 1)?, arg(args, 2)?, parts(args)?);
    // An edited message sent from the field (`--edited <qid>`): its held copy leaves the queue in this command, so its
    // row never shows there again; one sent or deleted elsewhere meanwhile isn't sent again, but this one's retry is [D75 T2, D363].
    if let Some(qid) = flag(args, "--edited") {
        let cid = flag(args, "--cid").ok_or_else(|| io::Error::other(crate::USAGE))?;
        if !queue::claim(data, id, qid, cid).map_err(unsent)? {
            return Ok(json!({"ok": true, "gone": true}));
        }
    }
    let cid = flag(args, "--cid").map_or_else(control::new_cid, String::from);
    // A command typed out in full never steers in: it waits for the turn's end, as a picked one does [D54, D219].
    let typed = || core::message::typed_in(&core::load(data, id)?, text, &parts);
    if has(args, "--steer") && !has(args, "--behind") && !typed().map_err(unsent)? {
        // A worker's message from its parent's composer brings the parent's files [D3013].
        if let Some(from) = flag(args, "--from") {
            let dir = core::load(data, id).map_err(unsent)?.dir;
            core::message::take(data, &dir, &parts, Some(from)).map_err(unsent)?;
        }
        let dir = core::session_dir(data, id);
        let stops = queue::push::stops(&dir).map_err(unsent)?;
        let reply = control::steer_as(data, id, text, &parts, Some(&cid), "user", false)?;
        // A summary turn takes no steer: as a message, it waits in the queue [rev 3 §2.2]. A turn
        // whose host died takes none either: as a message, it starts the host again.
        let gone = reply["error"] == "not_running" && reply["answered"] != false;
        // Nor does an agent that can't be steered: it waits there for the turn's end.
        let waits = matches!(reply["error"].as_str(), Some("busy" | "unsupported"));
        if !waits && !gone {
            let kept = queue::push::steered(&dir, &cid, text, &parts, stops).unwrap_or(false);
            // Its agent's reply is waited for here, with no lock held [D66].
            let reply = core::applied(&dir, &cid, reply);
            // Refused unread: its row waits in the queue again.
            let back = kept && reply["error"] == "agent";
            let queued = || json!({"ok": true, "result": "queued", "cid": cid});
            return Ok(if back { queued() } else { reply });
        }
    }
    let spec = core::load(data, id).map_err(unsent)?;
    core::message::take(data, &spec.dir, &parts, flag(args, "--from")).map_err(unsent)?;
    owner::ensure(data, &spec).map_err(unsent)?;
    let kept = (!parts.is_null()).then(|| parts.to_string());
    // A block only held open takes it at once, as the next turn in it, as the queue's drain would
    // a beat later: queued, it would show there first for nothing [D521]. Under the queue's lock,
    // an older message the drain sends next goes first, and this one waits behind it.
    let lock = crate::rewind::hold(&spec).map_err(unsent)?;
    let dealt = core::fold(&spec.dir, true).map_err(unsent)?.fold.dealt;
    let held = workers::holding(data, id).then_some(dealt);
    // `--behind`: the daemon's switch of its limit is due, and goes first.
    // Nor does what waits after a cut-off run go by itself: this message carries the chat on.
    let stuck = || Ok(queue::cut_off(data, id)? && !queue::goes_on(data, id));
    let behind =
        has(args, "--behind") || queue::takes(&spec.dir, held) && !stuck().map_err(unsent)?;
    let reply = match !has(args, "--retry-of") && behind {
        true => json!({"ok": false, "error": "busy: a turn is running"}),
        false => control::send(
            data,
            &spec,
            text,
            parts,
            Some(&cid),
            flag(args, "--backend"),
            // A failed turn's message again, after its rewind: it replaces that attempt [D492].
            flag(args, "--retry-of"),
            true,
        )?,
    };
    drop(lock);
    // A command after a pick's hand-off waits for that turn's end too, a retry's as well [D210, D219].
    let handed = reply["handed_off"] == true;
    let busy = reply["error"] == "busy: a turn is running" || handed;
    if !busy || (has(args, "--retry-of") && !handed) {
        return Ok(core::applied(&spec.dir, &cid, reply));
    }
    queued(
        data,
        id,
        text,
        &cid,
        kept.as_deref(),
        flag(args, "--retry-of"),
    )
}

/// A message that waits in the queue under its command id: one sent into a turn, or a command
/// behind its hand-off [D210, D219].
pub(crate) fn queued(
    data: &Path,
    id: &str,
    text: &str,
    cid: &str,
    parts: Option<&str>,
    retry_of: Option<&str>,
) -> io::Result<Value> {
    let mut queued = vec!["queue".into(), id.into(), "add".into(), text.into()];
    queued.extend(["--qid".into(), cid.into()]);
    for (f, v) in [("--parts", parts), ("--retry-of", retry_of)] {
        queued.extend(v.map(|v| [f.into(), v.into()]).into_iter().flatten());
    }
    // Refused for the agent the next turn goes to: said, not reported as queued [D175].
    let added = queue::run(data, &queued)?;
    if added["result"] == "refused" {
        return Ok(added);
    }
    Ok(json!({"ok": true, "result": "queued", "cid": cid}))
}

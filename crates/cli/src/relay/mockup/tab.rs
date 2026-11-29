//! A mockup's ops from its variants' tabs [D2055, D2070]: the mockup as the tabs and its row draw
//! it, Send, which steers a note on one variant into its own worker's turn as one message and starts
//! that variant's next round [D300], a worker the user stopped taking none [D96]; and Use, which has
//! the picked variant's worker wire it in and merge it [D2059, D2068, D97].

use super::{WRITING, file, members, state};
use crate::{owner, workers};
use brigadier_core as core;
use serde_json::{Value, json};
use std::io;
use std::path::Path;

/// `mockup <wid> [send '<note>' [<cid>] | use ['<note>'] | open <session>]`, `wid` any of its
/// variants' workers.
pub(crate) fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    let wid = args.get(1).map_or("", String::as_str);
    let text = |at: usize| args.get(at).map_or("", |t| t.trim());
    match args.get(2).map(String::as_str) {
        None => shown(data, wid),
        Some("send") => send(data, wid, text(3), args.get(4).map(String::as_str)),
        Some("use") => pick(data, wid, text(3)),
        // The user's Open: the group comes to the front, its closed tabs back.
        Some("open") => {
            state(data, wid).ok_or_else(none)?;
            super::open(data, text(3), &members(data, wid), true);
            Ok(json!({"ok": true}))
        }
        Some(other) => Err(io::Error::other(format!("unknown mockup op {other}"))),
    }
}

fn none() -> io::Error {
    io::Error::other("No mockup here.")
}

fn stopped(data: &Path, wid: &str) -> bool {
    workers::link(data, wid).is_some_and(|l| l.last["how"] == "stopped")
}

/// A turn runs, or its brief hasn't gone yet; a dev server it left running isn't drawing.
fn working(data: &Path, wid: &str) -> bool {
    core::fold(&core::session_dir(data, wid), true)
        .is_ok_and(|f| !f.fold.turns.is_empty() || f.fold.cids.is_empty())
}

/// The mockup as its tabs and row draw it (`app/shared/mockup.ts`): each variant drawing while its
/// worker works, the pick building while its worker does.
fn shown(data: &Path, wid: &str) -> io::Result<Value> {
    // A worker its start named, whose own thread hasn't written its `mockup.json` yet, is drawing.
    let _one = WRITING.lock().unwrap();
    let state = |data, w| state(data, w).or_else(|| super::start::early(w));
    let me = state(data, wid).ok_or_else(none)?;
    let all = members(data, wid);
    let mut variants = Vec::new();
    let (mut picked, mut real, mut building, mut news) = (Value::Null, Value::Null, false, 0);
    for w in &all {
        let Some(m) = state(data, w) else {
            continue;
        };
        let (busy, stop) = (working(data, w), stopped(data, w));
        if m["picked"].is_string() {
            picked = m["picked"].clone();
        }
        if m["real"].is_string() {
            real = m["real"].clone();
        }
        building |= busy && m["picked"] == m["letter"] && m["real"].is_null();
        news = news.max(m["news"].as_u64().unwrap_or(0));
        let drawing = busy && !super::all_in(&m) && m["picked"].is_null();
        variants.push(json!({"worker": w, "letter": m["letter"], "name": m["name"], "why": m["why"],
            "url": m["url"], "shot": m["shot"], "round": m["round"], "drawn": m["drawn"],
            "drawing": drawing, "doing": if busy { m["doing"].clone() } else { Value::Null }, "stopped": stop}));
    }
    let lead = workers::link(data, wid).map(|l| l.parent);
    Ok(
        json!({"ok": true, "title": me["title"], "count": me["count"], "group": all[0], "lead": lead,
        "variants": variants, "picked": picked, "real": real, "building": building, "news": news}),
    )
}

/// Send: the note on worker `wid`'s variant goes to it as the user's one message, steered into a
/// turn that runs [D300], and its next round starts; only that variant redraws. A send that fails
/// leaves it as it was, the note still the tab's to retry.
fn send(data: &Path, wid: &str, note: &str, cid: Option<&str>) -> io::Result<Value> {
    let no =
        |error: &str, message: &str| Ok(json!({"ok": false, "error": error, "message": message}));
    let _one = WRITING.lock().unwrap();
    let was = state(data, wid).ok_or_else(none)?;
    if stopped(data, wid) {
        return no(
            "ended",
            "This variant's worker was stopped. Notes can't be sent.",
        );
    }
    if let Some(p) = members(data, wid)
        .iter()
        .find_map(|w| state(data, w)?["picked"].as_str().map(String::from))
    {
        return no(
            "picked",
            &format!("{p} is picked: the mockup takes no more notes."),
        );
    }
    // A retry keeps its id: a send its worker took, whose reply was lost, counts as sent, not twice.
    let took = || {
        cid.is_some_and(|c| {
            core::fold(&core::session_dir(data, wid), true)
                .is_ok_and(|f| f.fold.cids.contains_key(c))
        })
    };
    let round = was["round"].as_u64().unwrap_or(1);
    if took() {
        return Ok(json!({"ok": true, "round": round}));
    }
    if note.is_empty() {
        return no("empty", "There's no note to send.");
    }
    // A note while it still draws folds into the round it draws.
    let next = if super::all_in(&was) {
        round + 1
    } else {
        round
    };
    let letter = was["letter"].as_str().unwrap_or("A");
    let text = format!(
        "The user's note on your variant {letter} (round {round}):\n{note}\n\nRedraw it as asked, in its page, and report it again."
    );
    let mut m = was.clone();
    (m["round"], m["drawn"], m["doing"]) = (next.into(), false.into(), Value::Null);
    workers::write_json(&file(data, wid), &m)?;
    let mut call: Vec<String> = ["send", wid, &text, "--steer"].map(String::from).into();
    call.extend(
        cid.map(|c| ["--cid".into(), c.into()])
            .into_iter()
            .flatten(),
    );
    let reply =
        crate::run(data, &call).unwrap_or_else(|e| json!({"ok": false, "error": e.to_string()}));
    // A reply lost after the worker logged it went all the same [D54].
    if reply["ok"] != true && reply["result"] != "logged" {
        workers::write_json(&file(data, wid), &was)?;
        let why = reply["message"]
            .as_str()
            .or(reply["error"].as_str())
            .unwrap_or("");
        let error = if reply["result"] == "refused" {
            "refused"
        } else {
            "failed"
        };
        return no(error, &format!("Couldn't send the note: {why}"));
    }
    // The lead's chat records it: "You → mockup · 1 note on B · round 2 drawing".
    if let Some(l) = workers::link(data, wid) {
        let all = members(data, wid);
        let note = json!({"event": "mockup", "phase": "notes", "id": all[0], "workers": all, "count": 1, "on": [letter], "round": next});
        let _ = owner::call(data, &l.parent, json!({"op": "note", "data": note}));
    }
    Ok(json!({"ok": true, "round": next}))
}

/// Use: the pick goes to its worker as one message, after any turn it's in: wire its fixture code
/// into the real screen, no redraw, report the real screen and merge [D2059, D2068, D97]; that
/// turn's end reports to the parent as any task's [D560]. The other variants' code stays on their
/// own branches, never merged. A note not sent goes with it. A worker the user stopped can't: the
/// pick goes to the lead, with the branch its code is on [D560].
pub(super) fn pick(data: &Path, wid: &str, note: &str) -> io::Result<Value> {
    let no =
        |error: &str, message: &str| Ok(json!({"ok": false, "error": error, "message": message}));
    let _one = WRITING.lock().unwrap();
    let m = state(data, wid).ok_or_else(none)?;
    let all = members(data, wid);
    if let Some(p) = all
        .iter()
        .find_map(|w| state(data, w)?["picked"].as_str().map(String::from))
    {
        return no("picked", &format!("{p} is already picked."));
    }
    let letter = m["letter"].as_str().unwrap_or("A").to_string();
    let Some(name) = m["name"]
        .as_str()
        .filter(|_| m["url"].is_string() || m["shot"].is_string())
    else {
        return no("missing", &format!("{letter} isn't drawn yet."));
    };
    // A redraw not in yet isn't the user's to pick; a stopped worker's last drawn round is.
    let stop = stopped(data, wid);
    if !super::all_in(&m) && !stop {
        return no(
            "missing",
            &format!("{letter} is still redrawing: use it once it's in."),
        );
    }
    let mut link = workers::link(data, wid).ok_or_else(none)?;
    let dir = core::session_dir(data, wid);
    let branch = core::worktrees::branch(&dir)?;
    let with = match note {
        "" => String::new(),
        n => format!("\n\nThe user's note with it:\n{n}"),
    };
    let round = (m["round"].as_u64().unwrap_or(1))
        .saturating_sub(u64::from(!super::all_in(&m)))
        .max(1);
    let picked = format!("The user picked variant {letter} ({name}), round {round}, of the mockup");
    let keep = "its fixture code into the app's real screen as it is, without redrawing it";
    let (to, text) = if stop {
        let title = m["title"].as_str().unwrap_or("");
        let from = branch
            .as_deref()
            .map_or(String::new(), |b| format!(", from its branch {b}"));
        (
            link.parent.clone(),
            format!(
                "{picked} {title} that worker {wid} drew. The user stopped that worker, so it's yours to build: wire {keep}{from}.{with}"
            ),
        )
    } else {
        let into = core::load(data, &link.parent)?.cwd;
        // A folder project's worker has no branch of its own to merge, as at its start.
        let base = core::worktrees::base(&dir);
        let merge =
            (branch.as_deref().zip(base.as_deref())).map(|(b, base)| (into.as_str(), b, base));
        // With no project, the pick lands in the family's folder now, as a branch merges now [D560, C70].
        let into = (core::load(data, wid)?.project.is_none())
            .then(|| workers::brief::edits(data, &link.root))
            .flatten();
        let folder = into.as_ref().map(|(d, of)| (d.as_str(), of.as_str()));
        let merge = workers::brief::land_line(merge, !link.review.is_null(), folder);
        (
            wid.to_string(),
            format!(
                "{picked}: yours. Wire {keep}; keep its own fixture page working at its address, for the compare. Once the real screen works in the dev server, report its address with `brigadier mockup --real <url>`. {merge}{with}"
            ),
        )
    };
    // The worker's turn for it reports back when it ends, as a brief's does [D560].
    let cid = crate::control::new_cid();
    let was = link.report.clone();
    if to == wid {
        link.report.push(cid.clone());
        workers::write_json(&dir.join("worker.json"), &link)?;
    }
    let reply = crate::run(data, &["send", &to, &text, "--cid", &cid].map(String::from))
        .unwrap_or_else(|e| json!({"ok": false, "error": e.to_string()}));
    if reply["ok"] != true && reply["result"] != "logged" {
        if to == wid {
            link.report = was;
            workers::write_json(&dir.join("worker.json"), &link)?;
        }
        let why = reply["message"]
            .as_str()
            .or(reply["error"].as_str())
            .unwrap_or("");
        return no("failed", &format!("Couldn't send the pick: {why}"));
    }
    // Every variant knows the pick: the others take no more notes.
    for w in &all {
        let mut v = if w == wid {
            m.clone()
        } else if let Some(v) = state(data, w) {
            v
        } else {
            continue;
        };
        (v["picked"], v["doing"]) = (letter.as_str().into(), Value::Null);
        workers::write_json(&file(data, w), &v)?;
    }
    let message = (to != wid)
        .then(|| format!("{letter} went to the lead to build, as its worker was stopped."));
    Ok(json!({"ok": true, "message": message}))
}

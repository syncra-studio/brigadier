//! A connector's kept helper [D215]: one per chat and server, reused for its later calls one at a
//! time, drawn as its caller's tool row, never a worker; closed as the chat's background work is.

use super::super::{
    Link, Record, at_work, end, family_lock, link, place, record, records, refuse, relink,
    relinked, save,
};
use super::{CALL, Here, Rows, after};
use brigadier_frames::procs;
use serde_json::{Value, json};
use std::path::Path;

/// The most of its context a kept helper fills before the next call starts a fresh one: each call
/// adds its whole result.
const HELPER_CAP: u64 = 100_000;

/// Held while a chat's call to one connector runs; `wait` false: None while another holds it.
pub(super) fn helper_lock(
    data: &Path,
    me: &str,
    server: &str,
    wait: bool,
) -> std::io::Result<std::fs::File> {
    let name: String = (server.chars())
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect();
    let path = brigadier_core::session_dir(data, me).join(format!("connector-{name}.lock"));
    let file = (std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true))
    .open(path)?;
    match wait {
        true => file.lock()?,
        false => file.try_lock().map_err(std::io::Error::other)?,
    }
    Ok(file)
}

/// The chat's kept helper for `server` on `agent`: started on `account`, else the account a new
/// one would run on now (the caller's own), in the caller's conversation `conv`, its last call
/// ended well, not paused, not retired.
pub(super) fn helper(
    data: &Path,
    me: &str,
    agent: &str,
    account: Option<&str>,
    server: &str,
    conv: Option<&str>,
) -> Option<String> {
    let spec = brigadier_core::load(data, me).ok()?;
    let f = brigadier_core::fold(&spec.dir, true).ok()?.fold;
    let account = (account.map(String::from))
        .unwrap_or_else(|| crate::routing::account_for(data, &spec, &f, agent));
    let all = procs::all();
    (records(data, me).into_iter())
        .filter(|r| r.asked["skill"]["connector"] == server && r.state == "started")
        .filter(|r| r.asked["agent"] == agent)
        .filter(|r| r.asked["skill"]["retired"] != true && r.asked["skill"]["conv"] == json!(conv))
        // Its live account, which a switch at a limit moves, not the one it started on.
        .filter(|r| {
            let now = brigadier_core::fold(&brigadier_core::session_dir(data, &r.wid), true);
            let now = now.ok().and_then(|f| f.fold.accounts.get(agent).cloned());
            now.or_else(|| r.account.clone()).unwrap_or_default() == account
        })
        .filter(|r| {
            link(data, &r.wid).is_some_and(|l| {
                let bad = ["stopped", "failed", "refused", "limit", "context"];
                !l.paused && !bad.iter().any(|b| l.last["how"] == *b)
            })
        })
        // One still on a call its caller stopped waiting for would take this one into that turn.
        .filter(|r| {
            unsent(data, &r.wid);
            !at_work(data, &r.wid, &all)
        })
        .max_by_key(|r| r.at)
        .map(|r| r.wid)
}

/// Under the chat's lock: a call saved for helper `wid` but never sent (its daemon died between)
/// isn't waited on. Looked for first without its queue lock, which a send holds: the / menu asks too.
fn unsent(data: &Path, wid: &str) {
    let dir = brigadier_core::session_dir(data, wid);
    let lost = |l: &Link| -> Vec<String> {
        let Ok(f) = brigadier_core::fold(&dir, true) else {
            return vec![];
        };
        let went = |t: &String| {
            f.fold.cids.contains_key(t)
                || crate::queue::pending(&dir, t)
                || dir.join("peers/in").join(format!("{t}.json")).exists()
        };
        l.report.iter().filter(|t| !went(t)).cloned().collect()
    };
    if link(data, wid).is_some_and(|l| !lost(&l).is_empty()) {
        let _ = relink(data, wid, |l| {
            let lost = lost(l);
            l.report.retain(|t| !lost.contains(t));
            !lost.is_empty()
        });
    }
}

/// The next call on kept helper `wid`, as the lead's message its result reports to: its reply, or
/// None where it couldn't be sent (a fresh helper takes it). One that died starts again on its
/// own conversation, as any worker's next message does.
pub(super) fn again(
    data: &Path,
    me: &str,
    wid: &str,
    server: &str,
    ask: &str,
    rows: Rows,
    here: Here,
) -> Option<(Value, Option<String>)> {
    let cid = crate::control::new_cid();
    let dir = brigadier_core::session_dir(data, wid);
    let root = place(data, me).0;
    let (was, had) = {
        let _family = family_lock(data, &root).ok()?;
        let mut r = record(data, me, wid)?;
        let _queue = crate::queue::hold(&dir).ok()?;
        let had = link(data, wid)?;
        let was = std::mem::replace(&mut r.cid, cid.clone());
        save(data, me, &r).ok()?;
        relinked(data, wid, |l| {
            l.report.push(cid.clone());
            l.last = Value::Null;
            true
        })
        .ok()?;
        (was, had)
    };
    let sent = crate::run(data, &["send", wid, ask, "--cid", &cid].map(String::from));
    // Queued behind a call its caller stopped waiting for goes next, never twice. One not sent
    // leaves the helper as it was, and a fresh one takes the call.
    let took = |v: &Value| {
        matches!(
            v["result"].as_str(),
            Some("delivered" | "logged" | "sent" | "queued")
        )
    };
    // Its host never answered: it may still run, so it's neither rolled back nor sent again.
    if sent.as_ref().is_ok_and(|v| v["answered"] == false) {
        let why = "This call may not have reached the connector. Check before calling it again.";
        return Some((refuse(why), Some(wid.into())));
    }
    if !sent.as_ref().is_ok_and(took) {
        // Only this call's own change: another's since stays.
        if let Ok(_family) = family_lock(data, &root)
            && let Some(mut r) = record(data, me, wid).filter(|r| r.cid == cid)
        {
            r.cid = was;
            let _ = save(data, me, &r);
        }
        let _ = relink(data, wid, |l| {
            l.report.retain(|t| t != &cid);
            if l.last.is_null() {
                l.last = had.last;
            }
            true
        });
        return None;
    }
    Some((
        after(data, me, wid, server, CALL, rows, here),
        Some(wid.into()),
    ))
}

/// A kept helper whose context passed the cap ends, so the next call starts a fresh one.
pub(super) fn refresh(data: &Path, me: &str, wid: &str) {
    let f = brigadier_core::fold(&brigadier_core::session_dir(data, wid), true);
    let used = f.ok().and_then(|f| f.fold.context?["used"].as_u64());
    if used.is_some_and(|u| u > HELPER_CAP) && !at_work(data, wid, &procs::all()) {
        retire(data, me, wid);
        let _ = end(data, me, wid, "user");
    }
}

/// Never reused again: the next call starts a fresh helper.
pub(super) fn retire(data: &Path, me: &str, wid: &str) {
    if let Ok(_family) = family_lock(data, &place(data, me).0) {
        retired(data, me, wid);
    }
}

/// Under the family's lock.
fn retired(data: &Path, me: &str, wid: &str) {
    if let Some(mut r) = record(data, me, wid) {
        r.asked["skill"]["retired"] = true.into();
        let _ = save(data, me, &r);
    }
}

/// Its parent's "started working" row, but a connector's helper's: the caller's tool row draws it.
/// Nor a mockup designer's: the board draws it.
pub(in crate::workers) fn started(data: &Path, me: &str, r: &Record, receipt: &str) {
    if !r.asked["skill"]["connector"].is_string() && r.asked["board"] != "designer" {
        let note = json!({"event": "worker", "phase": "started", "id": r.wid, "title": r.title, "on": receipt, "of": r.review["of"]});
        let _ = crate::owner::call(data, me, json!({"op": "note", "data": note}));
    }
}

/// Whether worker `wid` of `pid` is a connector's helper or a mockup designer: no worker row or note
/// draws it [D215].
pub(crate) fn helper_of(data: &Path, pid: &str, wid: &str) -> bool {
    record(data, pid, wid).is_some_and(|r| {
        r.asked["skill"]["connector"].is_string() || r.asked["board"] == "designer"
    })
}

/// The chat ends, as what its turns left running does [D100]: its kept helpers close, the next
/// call starting a fresh one; one in a call now is left to finish it.
pub(crate) fn close_helpers(data: &Path, id: &str) {
    for r in records(data, id) {
        let Some(server) = r.asked["skill"]["connector"].as_str() else {
            continue;
        };
        // One still on a call its caller stopped waiting for finishes it; its idle close ends it.
        if let Ok(_one) = helper_lock(data, id, server, false)
            && !at_work(data, &r.wid, &procs::all())
        {
            // Never waited for: a renewal holds the chat's fence here, which an archive takes after
            // this lock. Unmarked, it still closes, and a fresh conversation never picks it.
            let family = brigadier_core::session_dir(data, &place(data, id).0).join("family.lock");
            if let Ok(Some(_family)) = brigadier_frames::take_lock(&family) {
                retired(data, id, &r.wid);
            }
            let _ = crate::owner::call(data, &r.wid, json!({"op": "stop", "by": "idle"}));
        }
    }
}

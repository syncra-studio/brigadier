//! The parent's own `wait` takes its worker's result or ask, so it isn't sent again [D3034]; its
//! next message takes those held for it [D329].

use super::{Res, all, fresh, holds, path_of, unsaid, unsent, woken, write, write_ended};
use crate::workers::{Link, Record, link, read_json, record, write_json};
use crate::{owner, queue};
use brigadier_core::{self as core, fold::Fold, message::Message};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// The parent's own `wait` on its worker takes the result it returns, so it isn't sent again; any
/// other session's wait never does [D3034]. Its text, when there's one to take.
/// `turn` names the exact report turn waited on (a `send --wait`); none takes its latest. Taken
/// under the parent's queue lock, which a delivery holds while it sends [D3006, D3034].
/// `cut`: its host died, so a turn it left open ended too, failed.
pub fn take(data: &Path, me: &str, wid: &str, turn: Option<&str>, cut: bool) -> Option<String> {
    let _ = write_ended(data, wid, cut);
    take_if(data, me, wid, |r| turn.is_none_or(|t| r.turn == t))
}

/// The parent's own `wait` takes its worker's ask as soon as it's written, while the worker still
/// works [D131].
pub fn take_ask(data: &Path, me: &str, wid: &str) -> Option<String> {
    take_if(data, me, wid, |r| r.how == "asks")
}

fn take_if(data: &Path, me: &str, wid: &str, pick: impl Fn(&Res) -> bool) -> Option<String> {
    let l = link(data, wid).filter(|l| l.parent == me)?;
    let _ = crate::workers::asks::asked(data, wid);
    let (_lock, _) = queue::hold(&core::session_dir(data, me)).ok()?;
    let results = all(data, &l.parent);
    // One its parent's log already took went another way: never twice [D3034].
    let f = core::fold(&core::session_dir(data, me), true).ok()?.fold;
    let due = |r: &Res| r.wid == wid && r.state == "written" && !went(&f, r);
    let at = (results.iter()).rposition(|(_, r)| due(r) && pick(r) && fresh(data, r))?;
    let (path, mut res) = results[at].clone();
    res.state = "taken".into();
    // A refused one: the wait gave it, not a message an earlier try named [C26].
    if !res.refused.is_empty() {
        res.going.clear();
    }
    write_json(&path, &res).ok()?;
    if res.how == "asks" {
        return Some(res.text);
    }
    // Its earlier results go with it, oldest first, so none wakes the parent after it [D151].
    let mut took = vec![];
    for (path, mut r) in results.into_iter().take(at) {
        if due(&r) && r.how != "asks" {
            r.state = "taken".into();
            if !r.refused.is_empty() {
                r.going.clear();
            }
            if write_json(&path, &r).is_ok() {
                took.push(r);
            }
        }
    }
    took.push(res);
    // A connector's helper is the caller's tool row, never a worker's result row [D215].
    for r in took
        .iter()
        .filter(|r| !crate::workers::skill::helper_of(data, me, &r.wid))
    {
        let note = json!({"event": "worker", "phase": "result", "result": said(data, me, r), "took": true});
        let _ = owner::call(data, me, json!({"op": "note", "data": note}));
    }
    let others = super::standing::others(data, me, &took.iter().collect::<Vec<_>>());
    let texts = took.into_iter().map(|r| r.text).chain([others]);
    let texts: Vec<String> = texts.filter(|t| !t.is_empty()).collect();
    Some(texts.join("\n\n"))
}

/// The results held for the parent's next message, or waiting to wake it, go with that message,
/// after its text: one turn, one answer, never a wake per worker [D95, D314, D329]. Ones the user
/// or the parent ended come last, the agent told to mention them only if something matters [D330]. Call under
/// the parent's queue lock; `went_with` once the message is in.
/// `cid`: the message's own id, which what the user told its workers goes with first, as it came
/// first [D303]; a Resume's, unknown here, takes none. Its input says it took one but those ended [D84].
pub fn with_next(data: &Path, pid: &str, cid: Option<&str>, msg: &mut Message) -> Vec<PathBuf> {
    let agent = &mut msg.agent;
    if let Some(cid) = cid {
        super::told::with(data, pid, cid, agent);
    }
    // One its parent's log already took is on its way by its own id: never twice.
    let f = core::fold(&core::session_dir(data, pid), true).map(|f| f.fold);
    let logged = |r: &Res| f.as_ref().is_ok_and(|f| went(f, r));
    let mut due: Vec<(PathBuf, Res)> = (all(data, pid).into_iter())
        .filter(|(_, r)| {
            matches!(r.state.as_str(), "held" | "written") && r.how != "asks" && fresh(data, r)
        })
        .filter(|(_, r)| !logged(r))
        .collect();
    due.sort_by_key(|(_, r)| r.ended);
    // Marked first: a crash mid-send neither loses nor repeats one [D54], and one that waited on a
    // refusal says delivered once this message is proven taken.
    for (path, r) in due.iter_mut() {
        r.going = cid.unwrap_or_default().into();
        let _ = write_json(path, r);
    }
    let sent: Vec<&Res> = due.iter().map(|(_, r)| r).collect();
    msg.took |= sent.iter().any(|r| !r.ended);
    let others = match msg.took {
        true => super::standing::others(data, pid, &sent),
        false => String::new(),
    };
    let ended = "\n\nThese workers were ended; each one's first line says by whom. Mention them only if something matters (say, a file one left uncommitted), in one short line of your reply:";
    let ends = sent.iter().any(|r| r.ended);
    let beside = others.len() + if ends { ended.len() } else { 0 };
    let texts = super::deliver::capped(&sent, beside);
    for (_, text) in sent.iter().zip(&texts).filter(|(r, _)| !r.ended) {
        *agent += &format!("\n\n{text}");
    }
    if ends {
        *agent += ended;
        for (_, text) in sent.iter().zip(&texts).filter(|(r, _)| r.ended) {
            *agent += &format!("\n\n{text}");
        }
    }
    if !others.is_empty() {
        *agent += &format!("\n\n{others}");
    }
    due.into_iter().map(|(path, _)| path).collect()
}

/// Whether the parent's log already took `r`: by its own id, or with the input it was marked with.
pub(super) fn went(f: &Fold, r: &Res) -> bool {
    let unread = |id: &str| {
        (f.replies.get(id)).is_some_and(|x| x["error"].is_string() && x["how"].is_null())
    };
    f.cids.contains_key(&r.id) || (f.cids.contains_key(&r.going) && !unread(&r.going))
}

/// The other results due, which go in result `id`'s message, asks last: marked with it first.
/// Call under the parent's queue lock; `went_with` once it's in.
pub(super) fn carry(data: &Path, pid: &str, id: &str) -> std::io::Result<Vec<(PathBuf, Res)>> {
    let mut rest = all(data, pid);
    rest.retain(|(_, r)| r.state == "written" && r.id != id && fresh(data, r));
    rest.sort_by_key(|(_, r)| r.how == "asks");
    for (path, r) in rest.iter_mut() {
        r.going = id.into();
        write_json(path, r)?;
    }
    Ok(rest)
}

/// What went in result `id`'s message, which its agent never read, waits again. `asks`: that isn't
/// sure, so only the asks do, as no worker may hang on one.
pub(super) fn back(data: &Path, pid: &str, id: &str, asks: bool) -> std::io::Result<()> {
    for (path, mut r) in all(data, pid) {
        if r.state == "taken" && r.going == id && (!asks || r.how == "asks") {
            r.state = "written".into();
            r.going.clear();
            write_json(&path, &r)?;
        }
    }
    Ok(())
}

/// The message they went with is in: taken, each with its sentence but one the user ended,
/// whose "You ended" line already says it [D97, D330].
pub fn went_with(data: &Path, pid: &str, taken: Vec<PathBuf>) {
    let mut results = vec![];
    for (path, mut r) in taken
        .into_iter()
        .filter_map(|p| Some((p.clone(), read_json::<Res>(&p)?)))
    {
        r.state = "taken".into();
        if !r.refused.is_empty() {
            // A Resume's input is unknown here: on its way is all its row says, said again next
            // pass if its host didn't take the note.
            match (unsent::on_way(data, pid, &r).is_ok(), r.going.is_empty()) {
                (true, true) => r.refused.clear(),
                (false, true) => r.going = unsent::RESUMED.into(),
                _ => {}
            }
        }
        let _ = write_json(&path, &r);
        results.push(r);
    }
    let row = |r: &&Res| !r.ended && !matches!(r.how.as_str(), "board" | "asks");
    for r in results.iter().filter(row) {
        let note = json!({"event": "worker", "phase": "result", "result": said(data, pid, r)});
        let _ = owner::call(data, pid, json!({"op": "note", "data": note}));
    }
}

/// How a result ended, as its parent's thread reads it: `<how>:<worker>[:merged=<base>|:unmerged=<base>]`,
/// then `:open` while a later task of that worker is open, so this one doesn't end the wait on it,
/// or `:wakes` while work it left running can wake it, which its parent waits on again.
pub(super) fn said(data: &Path, pid: &str, r: &Res) -> String {
    let wakes = || {
        core::fold(&core::session_dir(data, &r.wid), true).is_ok_and(|f| super::wakes(&f.fold))
            && !super::gone(data, &r.wid)
    };
    // One its host's death ended has nothing left to wait on.
    let l = link(data, &r.wid);
    let more = r.how != "asks" && r.end != u64::MAX && l.as_ref().is_some_and(|l| !l.paused);
    // Brigadier cut it, not its work, as its row says: its own record, of this very run (#929).
    let cut = l.is_some_and(|l| l.last["cut"] == true && l.last["at"] == r.at);
    let how = if r.how == "failed" && cut {
        "cut"
    } else {
        &r.how
    };
    let tail = match more {
        true if !crate::workers::over_but(data, pid, &r.wid, &r.id) => ":open",
        true if wakes() => ":wakes",
        _ => "",
    };
    let merge = match r.merge.as_str() {
        "" => String::new(),
        m => format!(":{m}"),
    };
    format!("{how}:{}{merge}{tail}", r.wid)
}

/// The hop and timestamp a result carries, by its command id in the parent.
pub fn hop(data: &Path, pid: &str, id: &str) -> Option<(u64, u64)> {
    all(data, pid)
        .into_iter()
        .find(|(_, r)| r.id == id)
        .map(|(_, r)| (r.hop, r.at))
}

/// The turns a worker reports, each followed on as its log says (`on`) [D2041]: what a crash
/// before `worker.json` moved can't lose. The board's word that joined a turn is in that turn's.
pub fn reported(l: &Link, f: &Fold) -> Vec<String> {
    let joined = |t: &str| t.starts_with(BOARD) && f.cids.contains_key(t) && !own(f, t);
    (l.report.iter().filter(|t| !joined(t)))
        .map(|t| on(f, t))
        .collect()
}

/// Takes `turn` off what `l` reports, for another turn to report instead. False: it reported none.
pub(crate) fn hands_on(l: &mut Link, f: &Fold, turn: &str) -> bool {
    let was = l.report.len();
    l.report.retain(|r| on(f, r) != turn);
    l.report.len() != was
}

/// How the id of a board's word to its builder starts.
const BOARD: &str = "board-";

/// A new id for the board's word to builder `wid`, set before it's sent: a turn it starts reports
/// to the lead as the brief's does, and it's no message of the user's own to the worker.
pub(crate) fn board_word(data: &Path, wid: &str) -> std::io::Result<String> {
    let cid = format!("{BOARD}{}", crate::control::new_cid());
    relink(data, wid, |l| {
        l.report.push(cid.clone());
        true
    })?;
    Ok(cid)
}

/// The board's word `cid` never got in: nothing waits on it.
pub(crate) fn board_unsent(data: &Path, wid: &str, cid: &str) -> std::io::Result<()> {
    if core::fold(&core::session_dir(data, wid), true)?
        .fold
        .cids
        .contains_key(cid)
    {
        return Ok(());
    }
    relink(data, wid, |l| {
        l.report.retain(|r| r != cid);
        true
    })
}

/// One step forward from `turn`: to the input of a limit switch/reconnect that carried it on
/// [D2041], or to the user's steer sent while it ran that its agent ran as a turn of its own.
pub(crate) fn step(f: &Fold, turn: &str) -> Option<String> {
    let steer = || {
        let e = f.end(turn)?;
        let into = |d: &&Value| {
            d["steer"] == true
                && d["ts"]
                    .as_u64()
                    .is_some_and(|ts| ts > e.began && ts <= e.at)
                && d["cid"].as_str().is_some_and(|c| own(f, c))
        };
        f.direct.iter().find(into)?["cid"]
            .as_str()
            .map(String::from)
    };
    f.carried.get(turn).cloned().or_else(steer)
}

/// Where `turn`'s report goes on: to the input of each limit switch that carried it on [D2041],
/// and to the user's steer sent while it ran that its agent ran as a turn of its own instead.
pub(super) fn on(f: &Fold, turn: &str) -> String {
    let mut t = turn.to_string();
    // Each switch's input, and each such steer, is newer than the turn it carries on: this ends.
    while let Some(next) = step(f, &t) {
        t = next;
    }
    t
}

/// Whether input `cid` ran (or is queued to run) as a turn of its own, not in another's.
pub(super) fn own(f: &Fold, cid: &str) -> bool {
    f.ends.contains_key(cid)
        || f.turn.as_ref().is_some_and(|t| t.id == cid)
        || f.waiting.iter().any(|t| t.id == cid)
}

/// The turn of `wid` its usage limit cut with no result written: a routed worker's limit isn't its
/// end, so none was; a reviewer's and a fix turn's were [D2041, D3026]. A wake's is the turn it
/// carried on. None at no limit.
pub fn cut_short(data: &Path, wid: &str, f: &Fold) -> Option<String> {
    let l = link(data, wid)?;
    let last = f.last.as_ref().filter(|_| f.limit.is_some())?;
    let turn = last[if last["origin"] == "agent" {
        "of"
    } else {
        "id"
    }]
    .as_str()?;
    (!path_of(data, &l.parent, wid, turn).exists()).then(|| turn.to_string())
}

/// The turns of `wid` it reports that ended done with no result written yet.
pub fn unreported(data: &Path, wid: &str, f: &Fold) -> Vec<String> {
    let Some(l) = link(data, wid) else {
        return vec![];
    };
    let mut turns = reported(&l, f);
    turns.retain(|t| {
        f.cids.contains_key(t)
            && !f.turns().any(|o| &o.id == t)
            && f.end(t).is_none_or(|e| e.how == "done")
            && !path_of(data, &l.parent, wid, t).exists()
    });
    turns
}

/// The message `cid` goes after `turn`'s limit reset, or its wait, to finish it too: its own turn
/// reports for both, one result, as a rebirth's fresh turn reports for the one it cut. At a limit
/// it's moved before it's sent, as a rebirth's is, so the message never goes with the report left
/// behind.
pub fn carry_cut(data: &Path, wid: &str, f: &Fold, turn: &str, cid: &str) -> std::io::Result<()> {
    let Some(mut l) = link(data, wid) else {
        return Ok(());
    };
    if !hands_on(&mut l, f, turn) {
        return Ok(());
    }
    if !l.report.iter().any(|r| r == cid) {
        l.report.push(cid.into());
    }
    if l.review["state"] == "sent" && crate::workers::review::is_fix(&l.review, f, turn) {
        let mut on = l.review["fix_on"].as_array().cloned().unwrap_or_default();
        if !on.iter().any(|x| x == cid) {
            on.push(cid.into());
        }
        l.review["fix_on"] = on.into();
    }
    write_json(&core::session_dir(data, wid).join("worker.json"), &l)
}

/// A switch of `wid` at its fix turn's limit hands over to the message sent since (`fix`), or
/// carries the fix turn on (none): marked once its fence found the log as read, by a caller holding
/// the queue lock a parent's message is added in.
pub fn handing(data: &Path, wid: &str, fix: Option<&str>) -> std::io::Result<()> {
    relinked(data, wid, |l| {
        let was = l.review["handed"].as_str() == fix;
        l.review["handed"] = fix.into();
        !was
    })
}

/// The fix turn whose limit reported, handed over to the message sent since: that message reports
/// alone once the hand-over ended done; one that failed reports as the fix turn's [D3026].
pub(super) fn handed(data: &Path, wid: &str, l: &Link, f: &Fold) -> std::io::Result<bool> {
    let fix = l.review["handed"]
        .as_str()
        .filter(|h| l.review["fix"] == *h);
    let Some(fix) = fix.filter(|h| l.report.iter().any(|r| r == h)) else {
        return Ok(false);
    };
    // Only a switch's hand-over: one marked whose switch never launched leaves no such turn.
    let Some(on) = f.carried.get(fix).filter(|on| on.starts_with("sw-")) else {
        return Ok(false);
    };
    let done = (f.ends.get(on).and_then(|e| e.last())).is_some_and(|e| e.how == "done");
    if !done || f.turns().any(|t| &t.id == on) || !path_of(data, &l.parent, wid, fix).exists() {
        return Ok(false);
    }
    relink(data, wid, |l| {
        let was = l.report.len();
        l.report.retain(|r| r != fix);
        l.report.len() != was
    })?;
    Ok(true)
}

/// Changes `wid`'s link under its queue lock, as a parent's message adds its report there.
fn relink(data: &Path, wid: &str, f: impl FnOnce(&mut Link) -> bool) -> std::io::Result<()> {
    let _lock = queue::hold(&core::session_dir(data, wid))?.0;
    relinked(data, wid, f)
}

/// The same, for a caller that holds the lock.
fn relinked(data: &Path, wid: &str, f: impl FnOnce(&mut Link) -> bool) -> std::io::Result<()> {
    let dir = core::session_dir(data, wid);
    let Some(mut l) = link(data, wid) else {
        return Ok(());
    };
    match f(&mut l) {
        true => write_json(&dir.join("worker.json"), &l),
        false => Ok(()),
    }
}

/// Whether a turn `wid` reports is still on its way or running, or ended with its result held
/// for its background work, or a wake carries it on. `direct`: or one the user started in it has.
pub fn going(data: &Path, wid: &str, l: &Link, f: &Fold, direct: bool) -> bool {
    let held =
        |t: &String| holds(f, t) && (woken(f, t) || !path_of(data, &l.parent, wid, t).exists());
    (reported(l, f).iter()).any(|t| match f.cids.contains_key(t) {
        true => f.turns().any(|x| &x.id == t) || held(t),
        false => !off(data, &l.parent, wid, t),
    }) || (direct && super::told::turns(f).iter().any(held))
}

/// Whether `wid` is between a reported turn's end and its result: being written, or a turn ended
/// with its result, or a later end's, still unwritten. A routed worker's limit, which moves on in
/// its row and is never written, isn't one [D2041].
pub(crate) fn finishing(data: &Path, wid: &str, l: &Link, f: &Fold) -> bool {
    let cut = crate::workers::rewound::cut_off(data, wid);
    if l.paused || cut || !core::session_dir(data, &l.parent).exists() {
        return false;
    }
    let moves = !l.ran["label"].is_null() && super::review::moves(l);
    let ended_stop = |t: &str| {
        l.last["how"] == "stopped"
            && f.end(t)
                .is_some_and(|e| l.last["at"].as_u64().is_some_and(|at| at >= e.at))
    };
    let limited = |t: &str| moves && !ended_stop(t) && f.end(t).is_some_and(|e| e.how == "limited");
    let unwritten = |t: &String| {
        !path_of(data, &l.parent, wid, t).exists()
            || !unsaid(data, l, wid, f, t, false, false).is_empty()
    };
    // Written and on its link, what's left of the writing is notes: it has ended.
    let on_link = l.last["at"].as_u64().is_some_and(|at| at >= f.finished);
    super::writing(wid) && !on_link
        || (reported(l, f).iter()).any(|t| f.cids.contains_key(t) && !limited(t) && unwritten(t))
}

/// Whether each turn it reports has its result written, and each wake that carried one on.
pub fn told(data: &Path, pid: &str, wid: &str, l: &Link) -> bool {
    let f = core::fold(&core::session_dir(data, wid), true).map(|f| f.fold);
    let told = |f: &Fold, t: &String| match f.cids.contains_key(t) {
        true => {
            path_of(data, pid, wid, t).exists()
                && unsaid(data, l, wid, f, t, false, false).is_empty()
        }
        false => off(data, pid, wid, t),
    };
    f.is_ok_and(|f| reported(l, &f).iter().all(|t| told(&f, t)))
}

/// Whether the message a turn would start with isn't on its way: removed from the worker's queue,
/// waiting in one the user's Stop holds, or the brief of a start that failed or was stopped before
/// it went. Nothing waits on it till it goes.
fn off(data: &Path, pid: &str, wid: &str, turn: &str) -> bool {
    let dir = core::session_dir(data, wid);
    let held = || queue::pending(&dir, turn) && queue::row(&dir)["paused"] == true;
    let rec = dir.join("peers/in").join(format!("{turn}.json"));
    let unsent = |r: Record| r.cid == turn && matches!(&*r.state, "failed" | "stopped");
    held()
        || read_json::<Value>(&rec).is_some_and(|r| r["state"] == "dropped")
        || record(data, pid, wid).is_some_and(unsent)
}

/// A held worker the user ended before it ever ran: its one result, quiet as any the user ended,
/// with the parent's next turn [D364, D314, D330].
pub fn unrun(data: &Path, wid: &str) -> std::io::Result<()> {
    let Some(l) = link(data, wid).filter(|l| l.last["by"] == "user") else {
        return Ok(());
    };
    match l.report.first() {
        Some(turn) if !path_of(data, &l.parent, wid, turn).exists() => {
            let e = Some("the user ended it while it was held.");
            write(data, &l, wid, turn, "stopped", e)
        }
        _ => Ok(()),
    }
}

/// A temporary failure's line in its result: the parent may run it again [D340] (proposed words).
pub(super) fn retry(wid: &str, why: &str) -> String {
    format!(
        "It failed for a temporary reason ({why}): `brigadier start --retry {wid} \"<what failed>\"` runs it again on the same pick.\n"
    )
}

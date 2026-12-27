//! What the parent hears of the user's own messages to its worker [D293, D294, D303, D304]: one
//! line per message (its first 200 characters, at most 5 a worker at a time) and, when a turn the
//! user started ends, a result of at most 1 KB. Neither wakes the parent: they go with its next
//! input (the user's message, a worker's result) or its own `wait` on that worker, oldest first,
//! never the worker's thread. Each is a record in the parent's `results/`, `quiet` till it goes,
//! found from the worker's own log, so no way of sending misses one. One that went names the
//! parent's input it went with, and is taken once the parent's log has that input: a crash
//! mid-send neither loses nor repeats it [D54].

use super::{Res, all, dir_of, path_of};
use crate::workers::{Link, link, row::clock, write_json};
use crate::{owner, queue};
use brigadier_core::{self as core};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::Mutex;

/// The most of one worker's messages a note lists; the rest are counted.
const MOST: usize = 5;

/// Each worker's row last looked at, so a pass folds only one whose log changed.
static SEEN: Mutex<Option<HashMap<String, Value>>> = Mutex::new(None);

/// The daemon's pass for a worker: each direct message its log has gets its record, once, and
/// its "You messaged ‹name›" row in the parent's thread [D303].
pub(super) fn scan(data: &Path, wid: &str, row: &Value) {
    let at = json!([row["updated"], row["items"]]);
    if SEEN
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get_or_insert_with(HashMap::new)
        .insert(wid.into(), at.clone())
        == Some(at)
    {
        return;
    }
    // A mockup designer's are the board's: neither in its parent's thread nor with its next input.
    let Some(l) = link(data, wid).filter(|l| l.asked["board"] != "designer") else {
        return;
    };
    if !super::parent_exists(data, &l.parent) {
        return;
    }
    let Ok(f) = core::fold(&core::session_dir(data, wid), true) else {
        return;
    };
    for d in &f.fold.direct {
        let cid = d["cid"].as_str().unwrap_or_default();
        let path = path_of(data, &l.parent, wid, &format!("m{cid}"));
        if cid.is_empty() || path.exists() {
            continue;
        }
        let text = d["text"].as_str().unwrap_or_default().to_string();
        let res = Res {
            wid: wid.into(),
            turn: format!("m{cid}"),
            how: "told".into(),
            text: text.clone(),
            at: d["ts"].as_u64().unwrap_or_default(),
            state: "quiet".into(),
            ..Default::default()
        };
        // Its row first, the parent's host started for it; the record once the row is in, so a
        // crash between repeats the row at worst, never the parent's line. Not in: next pass.
        let note = json!({"event": "worker", "phase": "messaged", "ids": [wid], "text": text});
        let shown = core::load(data, &l.parent)
            .and_then(|spec| owner::ensure(data, &spec))
            .and_then(|_| owner::call(data, &l.parent, json!({"op": "note", "data": note})));
        let kept = shown.and_then(|_| fs::create_dir_all(dir_of(data, &l.parent)));
        if kept.and_then(|()| write_json(&path, &res)).is_err() {
            SEEN.lock()
                .unwrap_or_else(|e| e.into_inner())
                .as_mut()
                .map(|s| s.remove(wid));
        }
    }
}

/// The turns the user started in the worker, a steer its agent ran as a turn of its own too, each
/// followed on as `reported` does: their ends report quietly.
pub(super) fn turns(f: &core::fold::Fold) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for d in &f.direct {
        let Some(cid) = d["cid"].as_str() else {
            continue;
        };
        let t = super::take::on(f, cid);
        if (d["steer"] != true || super::take::own(f, cid)) && !out.contains(&t) {
            out.push(t);
        }
    }
    out
}

/// Whether the turn open now is the user's own: they started it, a steer of theirs went into it, or
/// it carries such a turn on. An earlier message of theirs says nothing of a later task.
pub(in crate::workers) fn asking(f: &core::fold::Fold) -> bool {
    let Some(t) = &f.turn else {
        return false;
    };
    let now = super::take::on(f, if t.of.is_empty() { &t.id } else { &t.of });
    let steered = |ts: u64| {
        ts >= t.delivered.unwrap_or(t.ts)
            || f.ends.iter().any(|(id, ends)| {
                ends.iter().any(|e| ts > e.began && ts <= e.at) && super::take::on(f, id) == now
            })
    };
    turns(f).contains(&now)
        || (f.direct.iter()).any(|d| d["steer"] == true && d["ts"].as_u64().is_some_and(steered))
}

/// The records still to go to `pid` (of `wid` alone, when named): one that went with an input the
/// parent's log now has is taken, and an overlap both of whose workers' work is in is dropped.
fn due(data: &Path, pid: &str, wid: Option<&str>) -> Vec<(std::path::PathBuf, Res)> {
    let mut due = all(data, pid);
    due.retain(|(_, r)| r.state == "quiet" && wid.is_none_or(|w| r.wid == w));
    if due.iter().any(|(_, r)| !r.going.is_empty()) {
        let f = core::fold(&core::session_dir(data, pid), true)
            .map(|f| f.fold)
            .unwrap_or_default();
        due.retain_mut(|(path, r)| {
            let unread = f
                .replies
                .get(&r.going)
                .is_some_and(|x| x["error"].is_string() && x["how"].is_null());
            let took = f.cids.contains_key(&r.going) && !unread;
            if took {
                r.state = "taken".into();
                let _ = write_json(path, r);
            }
            !took
        });
    }
    due.retain_mut(|(path, r)| {
        let past = pair(r).is_some_and(|other| landed(data, other) && landed(data, &r.wid));
        if past {
            r.state = "dropped".into();
            let _ = write_json(path, r);
        }
        !past
    });
    due
}

/// The other worker of a lead's overlap notice (`overlap::tell`), which is under one of the pair and
/// keyed by the other; a worker's own is keyed by the one it's under.
fn pair(r: &Res) -> Option<&str> {
    let (other, _) = r.turn.strip_prefix("overlap-")?.rsplit_once('-')?;
    (r.how == "notice" && other != r.wid).then_some(other)
}

/// Whether worker `wid` ended with nothing left to merge or commit, or is gone.
fn landed(data: &Path, wid: &str) -> bool {
    link(data, wid).is_none_or(|l| {
        l.last["landed"] == true
            && !crate::workers::merge::working(data, wid)
            && crate::workers::overlap::now(data, wid).is_none_or(|t| t.dirty == 0)
    })
}

/// The words for the parent: per worker, its messages then its turns' ends, oldest worker first.
fn words(data: &Path, due: &[(std::path::PathBuf, Res)]) -> String {
    let mut wids: Vec<&str> = Vec::new();
    for (_, r) in due.iter().filter(|(_, r)| r.how != "shell") {
        if !wids.contains(&r.wid.as_str()) {
            wids.push(&r.wid);
        }
    }
    let mut out = String::new();
    for wid in wids {
        let title = link(data, wid)
            .map(|l: Link| l.title)
            .unwrap_or_else(|| wid.into());
        let said: Vec<&Res> = due
            .iter()
            .map(|(_, r)| r)
            .filter(|r| r.wid == wid && r.how == "told")
            .collect();
        if !said.is_empty() {
            out += &format!(
                "\n\nThe user messaged your worker {title} ({wid}) directly, in its tab. Not addressed to you; no action unless it changes your plan:"
            );
            for r in said.iter().take(MOST) {
                let cut = if r.text.chars().count() >= 200 {
                    "…"
                } else {
                    ""
                };
                out += &format!("\n- {} \"{}{cut}\"", clock(r.at), r.text.trim());
            }
            if said.len() > MOST {
                out += &format!(
                    "\n- …and {} more: `brigadier read {wid}`",
                    said.len() - MOST
                );
            }
        }
        for r in due
            .iter()
            .map(|(_, r)| r)
            .filter(|r| r.wid == wid && r.how != "told")
        {
            out += &format!("\n\n{}", r.text);
        }
    }
    out
}

/// What goes with the parent's input `cid` (its user's message, a worker's result): each record
/// marked with it first, then the words, after `agent`'s. Call under the parent's queue lock.
pub fn with(data: &Path, pid: &str, cid: &str, agent: &mut String) {
    let mut due = due(data, pid, None);
    let shell = shell_words(data, pid, &due);
    for (path, r) in due.iter_mut() {
        r.going = cid.into();
        let _ = write_json(path, r);
    }
    *agent += &words(data, &due);
    *agent += &shell;
    *agent += &crate::routing::jobs_updated(data, pid, cid);
}

/// A `!` command the user started in `pid` [D316], told with its next input if it still runs then.
/// Call under the parent's queue lock.
pub fn shell(data: &Path, pid: &str, cmd: &str) -> std::io::Result<()> {
    let res = Res {
        wid: cmd.into(),
        turn: "run".into(),
        how: "shell".into(),
        state: "quiet".into(),
        at: brigadier_frames::log::now_ms(),
        ..Default::default()
    };
    fs::create_dir_all(dir_of(data, pid))?;
    write_json(&path_of(data, pid, cmd, "run"), &res)
}

/// A short word to `pid` from its worker `wid`, once per `key`: quiet as a message's line, it
/// goes with the parent's next input or its `wait` on that worker, never waking it [D560]. Says
/// whether it's new.
pub fn notice(data: &Path, pid: &str, wid: &str, key: &str, text: &str) -> std::io::Result<bool> {
    let (_lock, _) = queue::hold(&core::session_dir(data, pid))?;
    let path = path_of(data, pid, wid, key);
    if path.exists() {
        return Ok(false);
    }
    let res = Res {
        wid: wid.into(),
        turn: key.into(),
        how: "notice".into(),
        text: text.into(),
        at: brigadier_frames::log::now_ms(),
        state: "quiet".into(),
        ..Default::default()
    };
    fs::create_dir_all(dir_of(data, pid))?;
    write_json(&path, &res).map(|()| true)
}

/// The words for the `!` commands due that still run, and the terminal tabs that printed more.
fn shell_words(data: &Path, pid: &str, due: &[(std::path::PathBuf, Res)]) -> String {
    let cmds = due.iter().filter(|(_, r)| r.how == "shell");
    let cmds: Vec<String> = cmds.map(|(_, r)| r.wid.clone()).collect();
    crate::tabs::terminal::notes::running(data, pid, &cmds)
        + &crate::tabs::terminal::notes::tabs(data, pid)
}

/// The lead's own `wait` takes what waits of its user's terminals, once, under its queue lock as
/// a delivery sends [D304, D316].
pub fn take_shell(data: &Path, me: &str) -> Option<String> {
    let (_lock, _) = queue::hold(&core::session_dir(data, me)).ok()?;
    let mut due = due(data, me, None);
    due.retain(|(_, r)| r.how == "shell");
    let text = shell_words(data, me, &due);
    for (path, r) in due.iter_mut() {
        r.state = "taken".into();
        write_json(path, r).ok()?;
    }
    (!text.is_empty()).then(|| text.trim_start().to_string())
}

/// The parent's own `wait` on worker `wid` takes what waits from it at once, though it still
/// works [D304]; under the parent's queue lock, as a delivery sends. An overlap ends no wait: it goes
/// with the parent's next input.
pub fn take(data: &Path, me: &str, wid: &str) -> Option<String> {
    link(data, wid).filter(|l| l.parent == me)?;
    let (_lock, _) = queue::hold(&core::session_dir(data, me)).ok()?;
    let mut due = due(data, me, Some(wid));
    due.retain(|(_, r)| pair(r).is_none());
    if due.is_empty() {
        return None;
    }
    for (path, mut r) in due.iter().cloned() {
        r.state = "taken".into();
        write_json(&path, &r).ok()?;
    }
    Some(words(data, &due).trim_start().to_string())
}

/// Resume's continue reports what a Pause stopped: each turn the user started that ended without
/// a result is dropped, so it never reads later as finished [D3041].
pub(in crate::workers) fn paused(data: &Path, l: &Link, wid: &str) -> std::io::Result<()> {
    let f = core::fold(&core::session_dir(data, wid), true)?.fold;
    let ended = |t: &String| f.cids.contains_key(t) && !f.turns().any(|x| &x.id == t);
    for turn in turns(&f).iter().filter(|t| ended(t)) {
        let path = path_of(data, &l.parent, wid, turn);
        if path.exists() {
            continue;
        }
        let (how, state, at) = (
            "stopped".into(),
            "dropped".into(),
            brigadier_frames::log::now_ms(),
        );
        let res = Res {
            wid: wid.into(),
            turn: turn.clone(),
            how,
            state,
            at,
            ..Default::default()
        };
        core::mkdir_in(data, &l.parent, "results")?;
        write_json(&path, &res)?;
    }
    Ok(())
}

/// The most a turn the user started in a worker tells its parent, all of it [D303].
const DIRECT: usize = 1 << 10;

/// A turn the user started, told in at most 1 KB: how it ended, its merge, its last message cut to what's left, its `read` [D303].
pub(super) fn compact(
    wid: &str,
    head: &str,
    merge: &str,
    commits: usize,
    last: Option<&str>,
    mut whole: bool,
) -> String {
    let merge = match merge.split_once('=') {
        Some(("merged", base)) => format!("Merged into {base}: yes, {commits} commits.\n"),
        Some((_, base)) => format!("Merged into {base}: no, {commits} commits of its own.\n"),
        None => String::new(),
    };
    let tail = super::standing::rest(wid, false);
    // The head carries the Checks lines: half the budget at most, so the message keeps the rest.
    let end = head.floor_char_boundary(head.len().min(DIRECT / 2));
    let cut = if end < head.len() { "…\n" } else { "" };
    let mut text = format!("{}{cut}{merge}", &head[..end]);
    if let Some(last) = last.map(|l| l.trim().to_string()).filter(|l| !l.is_empty()) {
        let lead = "Its words:\n";
        let room = DIRECT.saturating_sub(text.len() + lead.len() + tail.len() + 6);
        let at = last.floor_char_boundary(room.min(last.len()));
        let cut = if at < last.len() { "…" } else { "" };
        whole &= cut.is_empty() && end == head.len();
        text += &format!("{lead}{}{cut}\n", &last[..at]);
    }
    text + &super::standing::rest(wid, whole)
}

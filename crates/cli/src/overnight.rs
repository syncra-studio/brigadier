//! Overnight's acts: the user's own (`run`), its agent's (`agent`), the daemon's pass over each
//! night (`night`) and its end (`handover`). Only the user turns it on or off; the night starts
//! once they have answered, and its morning is written from what an agent that used the result saw.

pub(crate) mod agent;
mod away;
mod handover;
mod night;
pub(crate) mod png;
pub use night::pass;
pub(crate) use night::{BEGIN_MS, JOBS_MS, SILENT_MS, halt};

use crate::{arg, control, flag, owner, queue, workers};
use brigadier_core::overnight::{Before, Item, Morning, Overnight, change, load};
use brigadier_core::{self as core, adapters, session};
use brigadier_frames::log;
use serde_json::{Value, json};
use std::io;
use std::path::Path;
use std::sync::{Mutex, PoisonError};

fn no(why: &str) -> io::Error {
    io::Error::other(why)
}

/// What an agent said, closed as a sentence: the morning puts others after it.
fn sentence(said: &str) -> String {
    let closed = (said.trim_end_matches(['"', '”', '’', ')'])).ends_with(['.', '!', '?', '…']);
    format!("{said}{}", if closed { "" } else { "." })
}

/// `overnight <id> on|off [--op OP]`, the app's alone.
pub fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    let (id, act, op) = (arg(args, 1)?, arg(args, 2)?, flag(args, "--op"));
    let spec = core::load(data, id)?;
    match act {
        "on" => on(data, &spec, op)?,
        // An older phone's Start night: the night starts by itself once its agent is answered.
        "start" => change(&spec.dir, |o| {
            o.op = op.map(String::from);
            Ok(())
        })?,
        "off" => {
            change(&spec.dir, |o| {
                o.op = op.map(String::from);
                match o.night() {
                    true => end(data, id, o, true, None),
                    false => o.state.clear(),
                }
                Ok(())
            })?;
            queue::wake::now();
            settle(data, id)?;
        }
        _ => return Err(no(crate::USAGE)),
    }
    queue::wake::now();
    Ok(json!({"ok": true, "overnight": load(&spec.dir).row(), "op": op}))
}

/// Whether a session on `agent` can go overnight, said as it's turned on: nobody is there to read
/// it later.
pub(crate) fn can(data: &Path, spec: &core::Spec, agent: &str) -> io::Result<()> {
    if core::projects::held(data, spec) {
        return Err(no(
            "This folder isn’t trusted, so a night can’t run on Full access. Change it in the project’s settings.",
        ));
    }
    if !adapters::get(agent).is_some_and(|a| a.can().levels.contains(&"full")) {
        return Err(no(
            "This agent has no Full access, so it can’t go overnight.",
        ));
    }
    Ok(())
}

/// On, its agent not told yet; on already, it stays as it is.
pub(crate) fn on(data: &Path, spec: &core::Spec, op: Option<&str>) -> io::Result<()> {
    if workers::link(data, &spec.id).is_some() {
        return Err(no(
            "Overnight is for the chat you talk to, not one it started.",
        ));
    }
    if session::lifecycle(&spec.dir) != (None, Value::Null) {
        return Err(no("This chat is archived."));
    }
    let f = core::fold(&spec.dir, true)?.fold;
    can(data, spec, crate::models::next_agent(spec, &f))?;
    change(&spec.dir, |o| {
        if !o.on() {
            let old = std::mem::take(o);
            *o = Overnight {
                state: "asking".into(),
                on: log::now_ms(),
                // What the last night still has to give back or say, and what its morning told.
                before: old.before,
                stop: old.stop,
                notes: old.notes,
                morning: old.morning,
                ..Overnight::default()
            };
        }
        o.op = op.map(String::from);
        Ok(())
    })
}

/// The night begins, as its agent says its parts: from here it is `night`'s. Its Full access comes
/// with the daemon's next pass, as the turn this is said in has to go on.
fn start(data: &Path, spec: &core::Spec, items: Vec<String>, may: Vec<String>) -> io::Result<()> {
    let f = core::fold(&spec.dir, true)?.fold;
    can(data, spec, crate::models::next_agent(spec, &f))?;
    let now = log::now_ms();
    let _one = control::held_level(&spec.dir)?;
    let level = core::load(data, &spec.id)?.level;
    let o = load(&spec.dir);
    if o.on() && !o.night() {
        core::rewind::night_starts(data, spec, now);
    }
    change(&spec.dir, |o| {
        if !o.on() {
            return Err(no("Overnight is off: only the user turns it on."));
        }
        if o.night() {
            return Err(no("The parts were fixed when the night started."));
        }
        (o.state, o.since, o.told, o.full, o.may) = ("night".into(), now, true, true, may);
        o.items = (items.into_iter())
            .map(|title| Item {
                title,
                ..Item::default()
            })
            .collect();
        o.before.get_or_insert(Before { level });
        o.head = workers::git(&spec.cwd, &["rev-parse", "HEAD"]);
        o.notes
            .push(json!({"id": format!("started:{now}"), "row": {"moment": "started", "at": now}}));
        Ok(())
    })
}

/// Full access, unless the user picked a level meanwhile.
fn grant(data: &Path, id: &str) -> io::Result<()> {
    let dir = core::session_dir(data, id);
    let _one = control::held_level(&dir)?;
    let o = load(&dir);
    if !o.night() || !o.full {
        return Ok(());
    }
    control::relevel(data, id, Some("full".into()))?;
    change(&dir, |o| {
        o.full = false;
        Ok(())
    })
}

/// The level the night took over, given back.
fn give_back(data: &Path, id: &str) -> io::Result<()> {
    let dir = core::session_dir(data, id);
    let _one = control::held_level(&dir)?;
    let (spec, o) = (core::load(data, id)?, load(&dir));
    let Some(before) = o.before.filter(|_| o.state != "night") else {
        return Ok(());
    };
    let full = |level: &Option<String>| level.as_deref() == Some("full");
    if full(&spec.level) {
        control::relevel(data, id, before.level.clone())?;
    }
    // What it started in the night has its Full access too.
    for w in workers::below(data, id).iter().filter(|w| w.at >= o.since) {
        let theirs = core::load(data, &w.wid).is_ok_and(|s| full(&s.level));
        if theirs && !full(&before.level) {
            let _ = control::relevel(data, &w.wid, before.level.clone());
        }
    }
    change(&dir, |o| {
        // Started again meanwhile, it is that night's.
        if !o.night() {
            (o.before, o.full) = (None, false);
        }
        Ok(())
    })
}

/// Its own workers still at something, a paused one aside.
fn at_work(data: &Path, me: &str) -> Vec<workers::Record> {
    let mut all = workers::records(data, me);
    all.retain(|r| {
        !workers::over(data, me, &r.wid) && workers::link(data, &r.wid).is_none_or(|l| !l.paused)
    });
    all
}

/// Its agent's own running page: where the result is tried, and the morning's Try it.
fn page(dir: &Path) -> Option<String> {
    let all = crate::preview::hold(dir, &[]).ok()?;
    let url = |p: &Value| p["url"].as_str().map(String::from);
    (all["previews"].as_array()?.iter())
        .filter(|p| p["owner"] == "yours")
        .find_map(url)
}

/// The night is over: its morning is written to its thread from what was seen, never from what its
/// agent says of itself, and its level is marked to give back.
fn end(data: &Path, id: &str, o: &mut Overnight, user: bool, why: Option<&str>) {
    let (now, since) = (log::now_ms(), o.since);
    let over = o.over.take();
    let (mut pictures, mut done, mut left) = (vec![], vec![], vec![]);
    let any = o.items.iter().any(|i| i.tried.is_some());
    for i in &o.items {
        let tried = i.tried.as_ref();
        if let Some((t, mut picture)) = tried.and_then(|t| Some((t, t.picture.clone()?))) {
            picture["caption"] = json!(if t.how == "works" { &i.title } else { &t.text });
            pictures.push(picture);
        }
        let mut put =
            |how: &str, why: &str| left.push(json!({"title": i.title, "how": how, "why": why}));
        match (&i.left, tried, &over) {
            (_, Some(t), _) if t.how == "works" => {
                done.push(json!({"title": i.title, "proof": t.text}));
            }
            (Some(l), ..) => put("left", &l.why),
            (_, Some(t), Some(v)) if t.how == "broken" && t.round < v.round => {
                put(&t.how, &(t.text.clone() + handover::LATER));
            }
            (_, Some(t), _) => put(&t.how, &t.text),
            (_, None, _) if any && user => put("couldnt", "you came back before it was tried."),
            (_, None, _) if any => put("couldnt", "the agent that used the rest never got to it."),
            // None was: the summary says so of all of them at once.
            (_, None, _) => {}
        }
    }
    for (check, _) in (over.iter()).filter_map(|v| v.failed.as_ref()).flatten() {
        left.push(json!({"title": format!("{check} fails"), "how": "check", "why": ""}));
    }
    let seen = |i: &&Item| i.tried.as_ref().is_some_and(|t| t.how != "couldnt");
    let said = match &over {
        Some(v) if !v.words.is_empty() => v.words.clone(),
        Some(_) if o.items.iter().any(|i| seen(&i)) => {
            format!("{} of {} parts work.", done.len(), o.items.len())
        }
        Some(v) if v.said.is_empty() => "Nobody has used it yet.".into(),
        Some(v) => format!("Nobody has used it yet. To try it yourself: {}", v.said),
        None if user => "It wasn’t finished when you came back, so nobody has used it yet.".into(),
        None => "It isn’t finished, so nobody has used it yet.".into(),
    };
    let summary = why.map_or(said.clone(), |why| format!("{why} {said}"));
    let decided: Vec<Value> = (o.decided.iter())
        .map(|d| json!({"title": d.title, "why": d.why, "other": d.other}))
        .collect();
    let url = page(&core::session_dir(data, id));
    // `facts` is for a phone not updated yet, which reads it unasked.
    o.notes.push(
        json!({"id": format!("report:{since}"), "row": {"moment": "report", "at": now,
        "ms": now.saturating_sub(since), "back": user, "summary": summary, "url": url, "facts": [],
        "pictures": pictures, "done": done, "left": left, "decided": decided}}),
    );
    o.morning = Some(Morning {
        since,
        at: now,
        summary: (!user).then_some(summary),
    });
    // Cut short, it leaves no worker at work after it.
    o.stop = user || why.is_some();
    o.state.clear();
}

/// What a night still owes: its Full access, its agent and workers stopped, its level given back, its thread told.
/// Each is marked done only once it is, so whatever cut it short, the next pass goes on.
pub(crate) fn settle(data: &Path, id: &str) -> io::Result<()> {
    let spec = core::load(data, id)?;
    let o = load(&spec.dir);
    if o.full && o.night() {
        grant(data, id)?;
    }
    if o.stop {
        if !core::fold(&spec.dir, true)?.fold.turn.is_none() {
            queue::stop(data, id, "user", None)?;
        }
        workers::end_all(data, id, "user")?;
        change(&spec.dir, |o| {
            o.stop = false;
            Ok(())
        })?;
    }
    // Before its thread shows it: what comes after isn't the night's.
    if let Some(m) = &o.morning
        && (o.notes.iter()).any(|n| n["id"] == format!("report:{}", m.since))
    {
        core::rewind::night_ends(data, &spec, m.since, m.at);
    }
    if o.before.is_some() && !o.night() {
        give_back(data, id)?;
    }
    // An archived session gets no host: its thread is told once it's back.
    if o.notes.is_empty() || session::lifecycle(&spec.dir) != (None, Value::Null) {
        return Ok(());
    }
    owner::ensure(data, &spec)?;
    // The daemon's pass and whoever ended the night both come here: each note is told once.
    static TELLS: Mutex<()> = Mutex::new(());
    let _one = TELLS.lock().unwrap_or_else(PoisonError::into_inner);
    for note in &load(&spec.dir).notes {
        let mut said = note.clone();
        said["event"] = "overnight".into();
        if owner::call(data, id, json!({"op": "note", "data": said}))?["ok"] != true {
            return Ok(());
        }
        change(&spec.dir, |o| {
            o.notes.retain(|n| n["id"] != note["id"]);
            Ok(())
        })?;
    }
    Ok(())
}

/// The user picked a level by hand: a night has none to give back.
pub(crate) fn picked(dir: &Path) -> io::Result<()> {
    match load(dir).before {
        None => Ok(()),
        Some(_) => change(dir, |o| {
            (o.before, o.full) = (None, false);
            Ok(())
        }),
    }
}

/// Before a session is archived: its night ends as the user's own end does.
pub(crate) fn archived(data: &Path, id: &str) -> io::Result<()> {
    let dir = core::session_dir(data, id);
    let o = load(&dir);
    if !o.on() {
        return Ok(());
    }
    change(&dir, |o| {
        match o.night() {
            true => end(data, id, o, true, None),
            false => o.state.clear(),
        }
        Ok(())
    })?;
    settle(data, id)
}

/// The session in its night that `id` is, or works for.
pub(crate) fn of(data: &Path, id: &str) -> Option<String> {
    let mut at = Some(id.to_string());
    while let Some(id) = at {
        if load(&core::session_dir(data, &id)).night() {
            return Some(id);
        }
        at = workers::link(data, &id).map(|l| l.parent);
    }
    None
}

/// Whether `id` is the fresh agent that uses a night's result.
pub(crate) fn tries(data: &Path, id: &str) -> bool {
    workers::link(data, id).is_some_and(|l| l.asked["skill"]["tries"].is_string())
}

/// What a row says of it: its own fields, and in the night only its morning as news, its workers' too.
pub(crate) fn row(data: &Path, row: &mut Value, o: &Overnight, finished: u64) {
    row["overnight"] = o.row();
    row["overnight_op"] = json!(o.op);
    row["overnight_due"] = o.due().into();
    // Only the user can sign in; what else asks, the night answers.
    if row["notice"]["kind"] == "sign_in" {
        return;
    }
    let asks = matches!(
        row["notice"]["kind"].as_str(),
        Some("question" | "approval" | "pick")
    );
    let told = |o: &Overnight| !asks && o.morning.as_ref().is_some_and(|m| m.at >= finished);
    if o.night() {
        row["notice"] = Value::Null;
    } else if let Some(m) = o.morning.as_ref().filter(|_| told(o)) {
        let id = format!("overnight:{}", m.since);
        row["notice"] = (m.summary.as_ref()).map_or(
            Value::Null,
            |said| json!({"id": id, "kind": "done", "text": said}),
        );
    } else if row["notice"].is_object() {
        // A worker's, under a session in its night, or of what its morning told already.
        let above = |id: &str| workers::link(data, id).map(|l| l.parent);
        let mut lead = row["id"].as_str().and_then(above);
        while let Some(id) = lead {
            let o = load(&core::session_dir(data, &id));
            if o.night() || told(&o) {
                row["notice"] = Value::Null;
                return;
            }
            lead = above(&id);
        }
    }
}

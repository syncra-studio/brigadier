//! A set's rounds: a draw starts one, its worker's looks fill it, and it ends with that turn, a stop
//! or the next draw. What one that ended shows never changes.

use super::checks::{Checked, address};
use super::pages::{self, alike};
use super::step::slug;
use super::{cmd, designers};
use brigadier_core::board::{self, Board, Frame, Round};
use brigadier_core::{self as core};
use brigadier_frames::log::now_ms;
use serde_json::json;
use std::fs;
use std::path::Path;

/// A design a draw asks for.
#[derive(Clone, PartialEq)]
pub(super) struct Want {
    /// Empty: its worker names it.
    pub name: String,
    pub why: String,
    /// The earlier design it's drawn from.
    from: Option<String>,
}

/// What a draw did to its set's rounds.
pub(super) struct Started {
    pub round: u32,
    /// Each of its designs' idea, in their order.
    pub whys: Vec<String>,
    /// The round it ended, which was still being drawn.
    pub ended: Option<u32>,
    /// It's no new round: nothing of the one being drawn could be seen, so that changed.
    pub same: bool,
    /// It's no new round: the newest goes on with the designs it hasn't.
    pub again: bool,
}

/// The designs a draw is about: those named, else the one it's `on`, then new ones up to `count`.
fn wants(b: &Board, on: Option<&str>, named: &[(&str, &str)], count: Option<u32>) -> Vec<Want> {
    let mut out: Vec<Want> = Vec::new();
    let one = on.filter(|_| named.is_empty()).map(|on| (on, ""));
    for (q, why) in named.iter().copied().chain(one) {
        // An id is that very design, of another set too; a name the newest called so.
        let f = (b.all().find_map(|b| b.frame(q)))
            .filter(|f| f.kind == "direction")
            .or_else(|| b.design(q, 0));
        // One still to come is drawn from what it was to be.
        let from = f.and_then(|f| match f.seen() {
            false => f.from.clone(),
            true => Some(f.id.clone()).filter(|id| b.has(id)),
        });
        let want = Want {
            name: f.map_or(q, |f| &f.name).into(),
            why: why.into(),
            from,
        };
        let twin = |w: &Want| alike(&w.name, &want.name) && w.from == want.from;
        if want.name.is_empty() || !out.iter().any(twin) {
            out.push(want);
        }
    }
    let all = match (count, out.is_empty()) {
        (Some(n), _) => n,
        (None, true) => b.count.max(1),
        (None, false) => 0,
    };
    while out.len() < all as usize {
        out.push(Want {
            name: String::new(),
            why: String::new(),
            from: None,
        });
    }
    // Two of one name, from two rounds: a design is known by its name in its round.
    for i in 1..out.len() {
        let (name, mut n) = (out[i].name.clone(), 1);
        while !name.is_empty() && out[..i].iter().any(|w| alike(&w.name, &out[i].name)) {
            n += 1;
            out[i].name = format!("{name} {n}");
        }
    }
    out
}

/// A draw on set `b`: the next round, of the designs it names. While one is drawn of which nothing
/// can be seen yet, that one changes instead, and keeps its designs when the draw says none.
pub(super) fn start(
    dir: &Path,
    b: &mut Board,
    on: Option<&str>,
    named: &[(&str, &str)],
    count: Option<u32>,
) -> Started {
    let wants = wants(b, on, named, count);
    if let Some(n) = count {
        b.count = n;
    }
    let going = b.going().map(|r| r.round);
    let seen = |n: u32| b.round_designs(n).any(Frame::seen);
    let (round, ended, same) = match going {
        Some(n) if !seen(n) => {
            if on.is_none() && named.is_empty() && count.is_none() {
                return Started {
                    round: n,
                    whys: vec![],
                    ended: None,
                    same: true,
                    again: false,
                };
            }
            // Its worker hears again those that are still asked for.
            b.answered(|_| false);
            b.clear(n);
            if let Some(r) = b.rounds.iter_mut().find(|r| r.round == n) {
                (r.at, r.free) = (now_ms(), false);
            }
            (n, None, true)
        }
        _ => {
            let ended = b.end("ready").map(|r| r.round);
            sources(dir, b);
            (b.begin(now_ms(), false), ended, false)
        }
    };
    for w in &wants {
        let id = b.add_design(round, &w.name, w.from.as_deref());
        if let Some(f) = b.frame_mut(&id).filter(|_| !w.why.is_empty()) {
            f.why = Some(w.why.clone());
        }
    }
    Started {
        round,
        whys: wants.into_iter().map(|w| w.why).collect(),
        ended,
        same,
        again: false,
    }
}

/// Set `b`'s newest round, stopped or failed, goes on with the designs it hasn't.
pub(super) fn resume(b: &mut Board) -> Result<Started, String> {
    let round = b.resume(now_ms())?;
    let left = b.round_designs(round).filter(|f| f.state == "drawing");
    Ok(Started {
        round,
        whys: left.map(|f| f.why.clone().unwrap_or_default()).collect(),
        ended: None,
        same: true,
        again: true,
    })
}

/// Err: `b` isn't set `id`, or its round was stopped.
pub(super) fn going(b: &Board, id: u32) -> Result<(), String> {
    if b.id != id {
        return Err("That set is gone.".into());
    }
    b.going()
        .map(drop)
        .ok_or_else(|| "The round was stopped.".into())
}

/// A round's one row in the chat. The board says the rest.
pub(super) fn row(data: &Path, owner: &str, b: &Board, round: u32) {
    let screen = match b.screen.as_str() {
        "phone" => "phone",
        _ => "desktop",
    };
    super::note(
        data,
        owner,
        json!({"event": "board", "card": "round", "feature": b.id, "round": round,
            "title": b.title, "screen": screen}),
    );
}

/// The designs of a page `me` just checked join the round being drawn, which began `at`. What to tell
/// its agent of each that didn't.
pub(super) fn join(
    dir: &Path,
    owner: &str,
    me: &str,
    b: &mut Board,
    c: &Checked,
    at: Option<u64>,
) -> Result<Vec<String>, String> {
    if b.going().map(|r| r.at).filter(|_| at.is_some()) != at {
        return Ok(vec!["The user has moved on since this look began, so it isn't shown. Read their newest message, then look again.".into()]);
    }
    // Asked to its face, its worker draws a round nobody started.
    let its = |a: &board::Agent| a.id == me && matches!(a.state.as_str(), "working" | "idle");
    if b.going().is_none() && !c.kept && b.on("", "designer").is_some_and(its) {
        b.begin(now_ms(), true);
        // At work again, so a Stop reaches it.
        if let Some(a) = b.agent_mut(me) {
            (a.state, a.line) = ("working".into(), "Drawing".into());
        }
    }
    let Some(r) = b.going().cloned() else {
        return Ok(vec![
            "No round is being drawn, so the user doesn't see it.".into(),
        ]);
    };
    let plain = |s: &str| slug(s).replace('-', "");
    let mut out = Vec::new();
    for d in &c.designs {
        let its: Vec<Frame> = b.round_designs(r.round).cloned().collect();
        let mine = |f: &&Frame| alike(&f.name, &d.name);
        if c.kept {
            match its.iter().find(mine) {
                Some(f) if pages::page(&f.url) == c.url => {}
                Some(_) => out.push(format!("{} looks as it does in an earlier round, so the user doesn't see it here: change it first.", d.name)),
                None => out.push(format!("{} is as an earlier round shows it.", d.name)),
            }
            continue;
        }
        let own =
            c.designs.len() > 1 || alike(&c.file, "index") || plain(&d.name) == plain(&c.file);
        let old = b.design(&d.name, 0).map(|f| f.id.clone());
        let fid = match its.iter().find(mine) {
            // Drawn before its round was stopped or failed, and went on.
            Some(f) if f.state == "ready" => {
                out.push(format!("{} was finished before this, so the user still sees it as it was: draw only what is left.", d.name));
                continue;
            }
            Some(f) => f.id.clone(),
            None if !own => {
                out.push(format!("{}.html isn't one of the round's designs, so the user never sees it. A design's page is named as the design is.", c.file));
                continue;
            }
            None if r.free => b.add_design(r.round, &d.name, old.as_deref()),
            None => match (its.iter().find(|f| f.name.is_empty()), old) {
                (Some(f), None) => f.id.clone(),
                (Some(_), Some(_)) => {
                    out.push(format!("{} is a design of an earlier round, so the user doesn't see this one: give a new design a name of its own.", d.name));
                    continue;
                }
                (None, _) => {
                    out.push(format!(
                        "{} isn't one of the designs of round {}, so the user doesn't see it.",
                        d.name, r.round
                    ));
                    continue;
                }
            },
        };
        let att = format!("board-{fid}-p{}", c.n);
        let (shot, small) = cmd::keep_both(dir, owner, &att, &fid, &d.png)?;
        let was = b.frame(&fid).cloned().unwrap_or_default();
        let f = b.frame_mut(&fid).ok_or("That design is gone.")?;
        (f.name, f.url) = (d.name.clone(), address(&c.url, &d.name));
        (f.shot, f.small, f.h) = (Some(shot), small, d.h);
        // Seen, but `drawing` till its round ends: only then can it be built.
        (f.good, f.drawn, f.error) = (true, 1, None);
        f.at = now_ms();
        // Its look before this one was never final: it goes.
        for old in [was.shot, was.small].into_iter().flatten() {
            if let Some(a) = old.split('?').next().and_then(|a| a.rsplit('/').next()) {
                let _ = fs::remove_dir_all(dir.join("attachments").join(a));
            }
        }
        pages::unused(dir, b, &was.url);
    }
    b.reflow();
    Ok(out)
}

/// Keeps the source of the designs whose round has ended.
pub(super) fn sources(dir: &Path, b: &mut Board) {
    let going = b.going().map(|r| r.round);
    let bare = |f: &Frame| {
        f.kind == "direction"
            && f.path.is_none()
            && f.url.starts_with("mockup://")
            && Some(f.nth_round()) != going
    };
    if b.folder.is_empty() || !b.frames.iter().any(bare) {
        return;
    }
    match pages::keep(dir, &[Path::new(&b.folder).join("index.html")]) {
        Ok(src) => {
            let src = src.to_string_lossy().into_owned();
            for f in b.frames.iter_mut().filter(|f| bare(f)) {
                f.path = Some(src.clone());
            }
        }
        Err(e) => eprintln!("brigadierd: source of \"{}\": {e}", b.title),
    }
}

/// Once no set is being drawn, the pictures its worker took for itself go.
pub(super) fn clear_looks(dir: &Path, b: &Board) {
    if b.all().any(|b| b.going().is_some()) {
        return;
    }
    let looks = board::dir(dir).join("looks");
    let all = fs::read_dir(&looks).into_iter().flatten().flatten();
    let name = |e: &fs::DirEntry| e.file_name().to_string_lossy().into_owned();
    let nth = |e: &fs::DirEntry| name(e).strip_prefix('p')?.parse::<u32>().ok();
    let all: Vec<_> = all.collect();
    // The last page's stays, empty: no later page gets its number.
    let last = all.iter().filter_map(nth).max();
    for e in &all {
        if name(e).starts_with("comments-") {
            let _ = fs::remove_file(e.path());
        } else if let Some(n) = nth(e) {
            let _ = fs::remove_dir_all(e.path());
            if Some(n) == last {
                let _ = fs::create_dir(e.path());
            }
        }
    }
}

/// The round set `id` is being drawn for ends in `state`: the chat's agent hears it in one line, with
/// `why` when nothing came of it.
pub(super) fn close(data: &Path, owner: &str, id: u32, state: &str, tell: bool, why: &str) {
    let dir = core::session_dir(data, owner);
    let done = board::update_on(
        &dir,
        |b| b.id == id,
        |b| {
            // Nothing new is no `ready` round.
            let ended = b.end(match state {
                "ready" if !b.drew() => "failed",
                state => state,
            });
            sources(&dir, b);
            clear_looks(&dir, b);
            super::designed(b);
            Ok(ended)
        },
    );
    let (b, r) = match done {
        Ok((b, Some(r))) => (b, r),
        Ok(_) => return,
        Err(e) => return eprintln!("brigadierd: round in {owner}: {e}"),
    };
    if !tell || r.state == "stopped" {
        return;
    }
    let text = said(&b, &r, why);
    // One that went on ends again.
    let key = format!("round-{}-{}-{}", b.id, r.round, r.at);
    designers::tell_chat(data, owner, "", &key, text);
}

/// A round that ended, as the chat's agent hears it.
fn said(b: &Board, r: &Round, why: &str) -> String {
    let head = format!("Mockups: round {} of \"{}\"", r.round, b.title);
    let why = why.split_whitespace().collect::<Vec<_>>().join(" ");
    let why = &why[..why.floor_char_boundary(240)];
    let names = names(b, r.round);
    match (r.state.as_str(), names.is_empty()) {
        ("ready", _) => format!(
            "{head} is ready: {names}. Tell the user in one or two short sentences that round {} is ready and what they can do now: open a design to try it, comment on it, or build the one they like. The card shows the designs, so don't describe them, name their ids or repeat what you said before, and add nothing about checks or the app's code.",
            r.round
        ),
        (_, true) => format!("{head} failed, with nothing to show: {why}"),
        _ => format!("{head} failed, with only {names} to show: {why}"),
    }
}

/// A round's designs that can be seen, each with its id.
pub(super) fn names(b: &Board, round: u32) -> String {
    let its = b.round_designs(round).filter(|f| f.seen());
    let its: Vec<_> = its.map(|f| format!("{} ({})", f.name, f.id)).collect();
    its.join(", ")
}

/// Set of the chat `owner` whose round nobody draws any more, now that the chat rests: its own agent
/// drew it, or its worker is gone.
pub(super) fn left(data: &Path, owner: &str) {
    let dir = core::session_dir(data, owner);
    let Some(b) = board::read(&dir) else { return };
    let nobody = |b: &&Board| {
        b.going().is_some()
            && b.on("", "designer").is_none_or(|a| {
                matches!(a.state.as_str(), "failed" | "stopped")
                    // Its record is there from its start, its link only once its session is.
                    || crate::workers::record(data, owner, &a.id).is_none()
            })
    };
    if !b.all().any(|b| nobody(&b)) {
        return;
    }
    // A draw that runs is about to give it one.
    let Ok(_one) = designers::DRAWING.try_lock() else {
        return;
    };
    for b in board::read(&dir).iter().flat_map(Board::all).filter(nobody) {
        close(data, owner, b.id, "ready", false, "");
    }
}

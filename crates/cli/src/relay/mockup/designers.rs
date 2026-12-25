//! The one worker that draws a set: all its designs, and every later change to them. Flagged
//! `board`, so it's the board's, not the chat's team: its results never wake the chat, a new card
//! does. The chat's own agent draws only where no worker can start.

use super::cmd::{Args, named};
use super::rounds::Take;
use super::{comments, drafts, old, pages, rounds, setup, talk, words};
use crate::workers;
use brigadier_core::board::{self, Board, Frame};
use brigadier_core::{self as core};
use brigadier_frames::log::now_ms;
use serde_json::{Value, json};
use std::path::Path;
use std::sync::Mutex;

/// Past this much context, or half its window, a worker is slow and dear and forgets: the next
/// change goes to a new one, from the kept source.
const HEAVY: u64 = 100_000;
const HELD: &str =
    "Its worker is held at its usage limit: it waits till the user answers its card.";

/// `draw "<set or design>" "<the user's words>"`: a new set, or a change to one that is there.
pub(super) fn draw(
    data: &Path,
    owner: &str,
    to: &str,
    said: &str,
    a: &Args,
) -> Result<String, String> {
    // One at a time: two changes at once would start two workers on one set.
    static DRAWING: Mutex<()> = Mutex::new(());
    let _one = DRAWING.lock().unwrap_or_else(|e| e.into_inner());
    let dir = core::session_dir(data, owner);
    let old = board::read(&dir);
    let titled = |b: &&Board| b.title.to_lowercase() == to.to_lowercase();
    let set = old.as_ref().and_then(|b| b.all().find(titled));
    if let Some(b) = set {
        return change(data, owner, b.id, None, said, a);
    }
    if let Some(level) = a.value("--level") {
        let b = new(&dir, owner, to, said, level, a)?;
        return begin(data, owner, b.id, None, &Take::first(&named(a)), a);
    }
    let design = old.as_ref().and_then(|b| b.find_frame(to).map(|f| (b, f)));
    if let Some((b, f)) = design {
        let id = b.all().find(|b| b.has(&f.id)).map_or(b.id, |b| b.id);
        let said = format!("On {}: {said}", f.name);
        return change(data, owner, id, Some(f), &said, a);
    }
    let there: Vec<String> = (old.iter().flat_map(Board::all))
        .map(|b| format!("\"{}\"", b.title))
        .collect();
    Err(match there.is_empty() {
        true => words::ASK.into(),
        false => format!(
            "{} To change a set that is there, use its title: {}.",
            words::ASK,
            there.join(", ")
        ),
    })
}

/// A new set, on top of the others.
fn new(
    dir: &Path,
    owner: &str,
    title: &str,
    said: &str,
    level: &str,
    a: &Args,
) -> Result<Board, String> {
    let level: u8 = (level.parse().ok())
        .filter(|l| *l <= 2)
        .ok_or("--level is 0, 1 or 2.")?;
    let screen = match a.value("--screen") {
        None => "desktop",
        Some(s @ ("desktop" | "phone")) => s,
        Some(_) => return Err("--screen is desktop or phone.".into()),
    };
    let mut brief = said.to_string();
    let designs = named(a);
    let count: u32 = match a.value("--count") {
        Some(n) => n.parse().ok().filter(|n| *n > 0),
        None => u32::try_from(designs.len()).ok().filter(|n| *n > 0),
    }
    .ok_or("--count is how many directions to draw, 1 or more.")?;
    brief += &format!("\n\nDirections to draw: {count}");
    for (i, (name, why)) in designs.iter().enumerate() {
        if name.is_empty()
            || (designs[..i].iter()).any(|(n, _)| n.to_lowercase() == name.to_lowercase())
        {
            return Err(format!(
                "Two designs are named \"{name}\", or one has no name. Give each its own."
            ));
        }
        brief += if i == 0 {
            "\n\nThe designs, by these names:\n- "
        } else {
            "\n- "
        };
        brief += name;
        if !why.is_empty() {
            brief += &format!(": {why}");
        }
    }
    board::start(dir, |old| {
        let mut more = Vec::new();
        if let Some(mut b) = old {
            more.append(&mut b.more);
            more.insert(0, b);
        }
        Ok(Board {
            id: more.iter().map(|b| b.id).max().unwrap_or(0) + 1,
            session: owner.into(),
            title: title.into(),
            phase: "designing".into(),
            level,
            screen: screen.into(),
            count,
            started_at: now_ms(),
            brief: brief.clone(),
            more,
            ..Board::default()
        })
    })
}

fn read(data: &Path, owner: &str, id: u32) -> Result<Board, String> {
    let b = board::read_on(&core::session_dir(data, owner), |b| b.id == id);
    b.filter(|b| b.id == id)
        .ok_or_else(|| "That set is gone.".into())
}

/// The worker that draws set `b`, while it can hear.
pub(super) fn drawer(data: &Path, b: &Board) -> Option<String> {
    let a = b.on("", "designer")?;
    let hears =
        matches!(a.state.as_str(), "working" | "idle") && workers::link(data, &a.id).is_some();
    hears.then(|| a.id.clone())
}

fn heavy(data: &Path, wid: &str) -> bool {
    let f = core::fold(&core::session_dir(data, wid), true);
    let Some(c) = f.ok().and_then(|f| f.fold.context) else {
        return false;
    };
    let used = c["used"].as_u64().unwrap_or(0);
    used >= HEAVY || c["window"].as_u64().is_some_and(|w| used > w / 2)
}

/// Set `id`, or its design `on`, changes as the user `said`: its worker hears it, else a new one
/// starts with it.
fn change(
    data: &Path,
    owner: &str,
    id: u32,
    on: Option<&Frame>,
    said: &str,
    a: &Args,
) -> Result<String, String> {
    let was = read(data, owner, id)?;
    if was.on("", "designer").is_some_and(|a| a.state == "waiting") {
        return Err(HELD.into());
    }
    let asked = a.value("--round");
    // A draft's id goes with its round's end: its name stays.
    let draft = |q: &str| was.drafts().find(|d| d.id == q).map(|d| d.name.as_str());
    let designs = named(a).into_iter();
    let designs: Vec<_> = designs
        .map(|(q, why)| (draft(q).unwrap_or(q), why))
        .collect();
    let closed = rounds::close(data, owner, &was, asked);
    let b = read(data, owner, id)?;
    let now = on.filter(|_| closed.is_some());
    let on = (now.and_then(|f| b.design(&f.name, f.nth_round()))).or(on);
    let take = &Take::of(&b, on, &designs, asked)?;
    let said = &format!("{said}{}{}", closed.as_deref().unwrap_or(""), take.said);
    let working = |w: &str| b.agent(w).is_some_and(|a| a.state == "working");
    let Some(wid) = drawer(data, &b).filter(|w| working(w) || !heavy(data, w)) else {
        return begin(data, owner, id, Some(said), take, a);
    };
    let going = working(&wid);
    let (b, _) = board::update_on(
        &core::session_dir(data, owner),
        |b| b.id == id,
        |b| {
            if let Some(a) = b.agent_mut(&wid) {
                (a.state, a.line) = ("working".into(), "Drawing".into());
            }
            if b.phase == "designed" {
                b.phase = "designing".into();
            }
            Ok(())
        },
    )?;
    drafts::start(data, owner, id, Some(&wid), take, going && closed.is_none());
    let dir = core::session_dir(data, owner);
    let (marked, all) = comments::marked(&dir, &b, |f| take.hears(f, on));
    match heard(data, &wid, &format!("{said}{marked}")) {
        true => {
            comments::told(&dir, id, &all);
            Ok(told(&b.title))
        }
        false => begin(data, owner, id, Some(said), take, a),
    }
}

/// Whether worker `wid` took `said`, as the user's own message: into the turn that runs, else a turn.
fn heard(data: &Path, wid: &str, said: &str) -> bool {
    let args = ["send", wid, said, "--steer"].map(String::from);
    match crate::send::send(data, &args) {
        // Taken, or in its log or queue.
        Ok(v) => {
            let r = v["result"].as_str();
            v["ok"] == true || matches!(r, Some("delivered" | "logged" | "sent" | "queued"))
        }
        Err(e) => {
            eprintln!("brigadierd: board message to {wid}: {e}");
            false
        }
    }
}

fn told(title: &str) -> String {
    format!(
        "A worker is drawing \"{title}\". End your turn: you hear when the designs are in the chat."
    )
}

/// Starts set `id`'s worker, in the set's folder with its newest source, for `said` or for all of it.
fn begin(
    data: &Path,
    owner: &str,
    id: u32,
    said: Option<&str>,
    take: &Take,
    a: &Args,
) -> Result<String, String> {
    // Designs from before packed pages get their source kept the same way.
    let before: Vec<String> = (read(data, owner, id)?.frames.iter())
        .map(|f| f.id.clone())
        .collect();
    for f in &before {
        if let Err(e) = old::renew(data, owner, f) {
            eprintln!("brigadierd: old design {f} of {owner}: {e}");
        }
    }
    let b = read(data, owner, id)?;
    let spec = core::load(data, owner).map_err(|_| "Could not load your session.")?;
    let name = format!("{owner}-{id}");
    let (folder, app) = setup::folder(Path::new(&spec.cwd), a.value("--dir"), &name)?;
    let newest = pages::newest(&b);
    if let Some(from) = newest
        .as_ref()
        .filter(|_| super::checks::inside(&folder).is_empty())
    {
        pages::copy(from, &folder).map_err(|e| format!("Could not bring its source back: {e}"))?;
    }
    let mut there = take.there(&b, newest.as_deref());
    let its = |f: &Frame| take.hears(f, None);
    let (marked, all) = comments::marked(&core::session_dir(data, owner), &b, its);
    there += &marked;
    comments::told(&core::session_dir(data, owner), id, &all);
    let folder = folder.to_string_lossy();
    board::update_on(
        &core::session_dir(data, owner),
        |b| b.id == id,
        |b| {
            b.folder = folder.clone().into_owned();
            Ok(())
        },
    )?;
    let brief = words::designer(&b, &folder, &app, &there, said);
    let flags = |k: &str| match k {
        "--title" => Some(b.title.clone()),
        // A design needs a strong model that thinks: the Write code job, at high.
        "--job" => Some("Write code".into()),
        "--effort" => Some("high".into()),
        "board" => Some("designer".into()),
        // In the chat's own folder: it writes only what git ignores.
        "here" => Some("1".into()),
        _ => None,
    };
    let reply = workers::ours(data, owner, &brief, &flags);
    let Some(wid) = reply["id"].as_str().filter(|_| reply["ok"] == true) else {
        drafts::start(data, owner, id, None, take, false);
        let why = reply["error"].as_str().unwrap_or("no reason given");
        return Ok(format!(
            "No worker could start ({why}), so draw it yourself this time:\n\n{brief}"
        ));
    };
    let held = held_at_start(data, owner, wid, &reply);
    let added = board::update_on(
        &core::session_dir(data, owner),
        |b| b.id == id,
        |b| {
            if b.id != id {
                return Err("That set is gone.".into());
            }
            let title = b.title.clone();
            b.add_agent(wid, "designer", "", &title, "");
            if let (Some(line), Some(a)) = (held, b.agent_mut(wid)) {
                (a.state, a.line) = ("waiting".into(), line);
            }
            if b.phase == "designed" {
                b.phase = "designing".into();
            }
            Ok(())
        },
    );
    match added {
        Ok((b, ())) => {
            drafts::start(data, owner, id, Some(wid), take, false);
            Ok(told(&b.title))
        }
        Err(e) => {
            super::stop::stop(data, owner, &[wid.to_string()]);
            Err(e)
        }
    }
}

/// A board agent held at its usage limit, on the user's call or the reset: it waits, its line
/// saying so, with the reset when known, till its turn goes on.
pub(crate) fn held(data: &Path, wid: &str, resets: Option<u64>) {
    let Some(l) = workers::link(data, wid) else {
        return;
    };
    let dir = core::session_dir(data, &l.parent);
    if board::read(&dir).is_none_or(|b| b.having(wid).is_none()) {
        return;
    }
    let line = waits(resets);
    let _ = board::update_on(
        &dir,
        |b| b.agent(wid).is_some(),
        |b| {
            let a = (b.agent_mut(wid))
                .filter(|a| match a.state.as_str() {
                    "working" | "idle" => true,
                    // Its reset, once its card knows it.
                    "waiting" => resets.is_some(),
                    _ => false,
                })
                .ok_or("")?;
            (a.state, a.line) = ("waiting".into(), line);
            Ok(())
        },
    );
}

/// A board agent whose job was out of quota from the start: its waiting line, as one held mid-turn
/// has, its reset from its record, set before `ours` returns.
pub(super) fn held_at_start(data: &Path, owner: &str, wid: &str, reply: &Value) -> Option<String> {
    (reply["held"].is_string())
        .then(|| waits(workers::record(data, owner, wid).and_then(|r| r.hold["resets"].as_u64())))
}

/// A Built frame whose builder didn't start says why; one no longer drawing or already owned stays so.
pub(super) fn unstarted(data: &Path, owner: &str, frame: &str, e: &str) {
    let failed = board::update_on(
        &core::session_dir(data, owner),
        |b| b.has(frame),
        |b| {
            if talk::live_on(b, frame).is_some() {
                return Err(String::new());
            }
            let f = (b.frame_mut(frame))
                .filter(|f| f.state == "drawing")
                .ok_or("")?;
            (f.state, f.step, f.at) = (
                "failed".into(),
                Some(format!("Didn't start: {e}")),
                now_ms(),
            );
            Ok(f.name.clone())
        },
    );
    if let Ok((_, name)) = failed {
        let text = format!("Mockups: {name} didn't start: {e}");
        tell_chat(
            data,
            owner,
            frame,
            &format!("unstarted-{frame}-{}", now_ms()),
            text,
        );
    }
}

/// One line the chat's agent hears of a set.
pub(super) fn tell_chat(data: &Path, owner: &str, frame: &str, key: &str, text: String) {
    if let Err(e) = workers::board_notice(data, owner, frame, key, text) {
        eprintln!("brigadierd: board notice in {owner}: {e}");
    }
}

/// A held agent's line, with its reset when known.
fn waits(resets: Option<u64>) -> String {
    match resets {
        Some(at) => format!(
            "Waiting for a usage limit · resets {}",
            workers::row::clock(at)
        ),
        None => "Waiting for a usage limit".into(),
    }
}

/// A board agent's turn ended: its state, and its set's. The chat hears once, in a line, of a
/// worker that ended with nothing shown; one the user stopped says nothing.
pub(crate) fn ended(data: &Path, parent: &str, wid: &str, how: &str, last: Option<&str>) {
    let dir = core::session_dir(data, parent);
    if board::read(&dir).is_none_or(|b| b.having(wid).is_none()) {
        return;
    }
    let done = board::update_on(
        &dir,
        |b| b.agent(wid).is_some(),
        |b| {
            let a = b.agent_mut(wid).ok_or("")?;
            let (state, line) = match how {
                "finished" => ("idle", None),
                "stopped" => ("stopped", Some("Stopped")),
                _ => ("failed", Some("Failed")),
            };
            let shown = a.line == "Ready";
            if a.state != "stopped" {
                a.state = state.into();
            }
            if let Some(line) = line {
                a.line = line.into();
            }
            let (designs, frame) = (a.role == "designer", a.frame.clone());
            if designs && how == "finished" {
                a.line = "Ready".into();
            }
            if designs {
                super::designed(b);
            } else if let Some(f) = b.frame_mut(&frame).filter(|f| f.state == "drawing") {
                let (state, why) = match how {
                    "stopped" => ("stopped", None),
                    "finished" => ("failed", Some("It ended before the build was done")),
                    _ => ("failed", last.and_then(|l| l.trim().lines().next())),
                };
                (f.state, f.step) = (state.into(), why.map(String::from));
            }
            Ok((designs, shown))
        },
    );
    let Ok((b, (designs, shown))) = done else {
        return;
    };
    let last = last.unwrap_or("").trim();
    // What worked before it ended is the user's to keep.
    let kept = designs && super::pages::settle(data, parent, b.id, false);
    if designs {
        super::note(
            data,
            parent,
            json!({"event": "board", "card": "stage", "feature": b.id, "over": true, "stopped": how == "stopped"}),
        );
        drafts::end(data, parent, b.id);
    }
    if designs && !shown && how != "stopped" {
        let mut why = last.split_whitespace().collect::<Vec<_>>().join(" ");
        if why.len() > 240 {
            why.truncate(why.floor_char_boundary(240));
            why += "…";
        }
        let ended = if how == "finished" { "ended" } else { "failed" };
        let showed = match kept {
            true => "before it was done; the designs that worked by then are in the chat",
            false => "and showed nothing new",
        };
        let text = format!(
            "Mockups: the worker on \"{}\" {ended} {showed}. Its last words: {why}",
            b.title
        );
        tell_chat(
            data,
            parent,
            "",
            &format!("ended-{}-{}", b.id, now_ms()),
            text,
        );
    }
    if !matches!(how, "finished" | "stopped")
        && let Some(a) = b.agent(wid)
    {
        super::line(data, parent, a, last);
    }
}

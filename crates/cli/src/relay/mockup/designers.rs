//! The one worker that draws a set, round after round. Flagged `board`, so it's the board's, not the
//! chat's team: its results never wake the chat, a round's end does. The chat's own agent draws only
//! where no worker can start.

use super::cmd::{Args, named};
use super::{comments, old, pages, rounds, setup, talk, words};
use crate::workers;
use brigadier_core::board::{self, Board, Frame};
use brigadier_core::{self as core};
use brigadier_frames::log::now_ms;
use serde_json::Value;
use std::path::Path;
use std::sync::Mutex;

/// Past this much context, or half its window, a worker is slow and dear and forgets: the next
/// change goes to a new one, from the kept source.
const HEAVY: u64 = 100_000;
/// One draw at a time: two at once would start two workers on one set. A turn's end waits for it too.
pub(super) static DRAWING: Mutex<()> = Mutex::new(());

/// `draw "<set or design>" "<the user's words>"`: a new set, or the next round of one that is there.
pub(super) fn draw(
    data: &Path,
    owner: &str,
    to: &str,
    said: &str,
    a: &Args,
) -> Result<String, String> {
    let _one = DRAWING.lock().unwrap_or_else(|e| e.into_inner());
    setup::check(data, owner, a.value("--dir"))?;
    let dir = core::session_dir(data, owner);
    let old = board::read(&dir);
    let titled = |b: &&Board| b.title.to_lowercase() == to.to_lowercase();
    let set = old.as_ref().and_then(|b| b.all().find(titled));
    if let Some(b) = set {
        return next(data, owner, b.id, None, Some(said), a);
    }
    if let Some(level) = a.value("--level") {
        let b = new(&dir, owner, to, said, level, a)?;
        return next(data, owner, b.id, None, None, a);
    }
    let design = old.as_ref().and_then(|b| b.find_frame(to).map(|f| (b, f)));
    if let Some((b, f)) = design {
        let id = b.all().find(|b| b.has(&f.id)).map_or(b.id, |b| b.id);
        let said = format!("On {}: {said}", f.name);
        return next(data, owner, id, Some(&f.id), Some(&said), a);
    }
    let there: Vec<String> = (old.iter().flat_map(Board::all))
        .map(|b| format!("\"{}\"", b.title))
        .collect();
    Err(match there.is_empty() {
        true => words::ASK.into(),
        false => format!(
            "{} For another round of a set that is there, use its title: {}.",
            words::ASK,
            there.join(", ")
        ),
    })
}

const COUNT: &str = "--count is how many designs to draw, from 1 to 20.";

fn count(a: &Args) -> Result<Option<u32>, String> {
    let n = a.value("--count").map(|n| n.parse().ok());
    n.map(|n| n.filter(|n| (1..=20).contains(n)).ok_or(COUNT.into()))
        .transpose()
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
    let designs = u32::try_from(named(a).len()).ok().filter(|n| *n > 0);
    let count = (count(a)?.or(designs)).ok_or(COUNT)?;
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
            brief: said.into(),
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
    let hears = talk::live(&a.state) && workers::link(data, &a.id).is_some();
    hears.then(|| a.id.clone())
}

pub(super) fn heavy(data: &Path, wid: &str) -> bool {
    let f = core::fold(&core::session_dir(data, wid), true);
    let Some(c) = f.ok().and_then(|f| f.fold.context) else {
        return false;
    };
    let used = c["used"].as_u64().unwrap_or(0);
    used >= HEAVY || c["window"].as_u64().is_some_and(|w| used > w / 2)
}

/// Set `id`'s next round, or the one that nothing can be seen of yet, as the user `said`: its worker
/// hears it, else a new one starts. A new set's words are its brief.
fn next(
    data: &Path,
    owner: &str,
    id: u32,
    on: Option<&str>,
    said: Option<&str>,
    a: &Args,
) -> Result<String, String> {
    let dir = core::session_dir(data, owner);
    let (count, names) = (count(a)?, named(a));
    let (b, now) = board::update_on(
        &dir,
        |b| b.id == id,
        |b| {
            if b.id != id {
                return Err("That set is gone.".into());
            }
            let now = rounds::start(&dir, b, on, &names, count);
            // One that changed in place was asked for in all of these words.
            if let (Some(said), Some(r)) = (said, b.rounds.last_mut()) {
                r.said = format!("{}\n{said}", r.said).trim().into();
            }
            Ok(now)
        },
    )?;
    // Its row comes right after the ask, whatever its worker's start takes.
    if !now.same {
        rounds::row(data, owner, &b, now.round);
    }
    let working = |w: &str| (b.agent(w)).is_some_and(|a| a.state != "idle");
    let to = said.and(drawer(data, &b));
    let to = to.filter(|w| working(w) || !heavy(data, w));
    let told = words::told(&b, &now);
    let dir = a.value("--dir");
    let began = hand(data, owner, &b, &now, to, said.unwrap_or(""), said, dir);
    // Nobody draws it, and the chat's agent reads why here.
    if let Err(e) = &began {
        rounds::close(data, owner, id, "failed", false, e);
    }
    began.map(|own| own.map_or(told, |(why, brief)| yourself(&why, &brief)))
}

/// No worker could start, so the chat's own agent draws from `brief`.
pub(super) fn yourself(why: &str, brief: &str) -> String {
    format!("No worker could start ({why}), so draw it yourself this time:\n\n{brief}")
}

/// Has the round `now` of set `b` drawn: by worker `to`, which hears `say`, else by a new one, which
/// reads what the user `said`. Some: as `begin`.
#[allow(clippy::too_many_arguments)]
pub(super) fn hand(
    data: &Path,
    owner: &str,
    b: &Board,
    now: &rounds::Started,
    to: Option<String>,
    say: &str,
    said: Option<&str>,
    folder: Option<&str>,
) -> Result<Option<(String, String)>, String> {
    let (dir, id) = (core::session_dir(data, owner), b.id);
    let of = words::round(b, now, said.unwrap_or(&b.brief));
    let designs = || (b.round_designs(now.round)).filter(|f| f.state == "drawing");
    // A fresh round answers every comment there is.
    let fresh = designs().all(|f| f.name.is_empty());
    let its = |f: &Frame| fresh || designs().any(|d| d.from.as_ref() == Some(&f.id));
    if let Some(wid) = to {
        let (marked, all) = comments::marked(&dir, b, its);
        // Those pictures take a while: a Stop meanwhile holds.
        rounds::going(&read(data, owner, id)?, id)?;
        if heard(data, &wid, &format!("{say}{of}{marked}")) {
            let went = board::update_on(
                &dir,
                |b| b.id == id,
                |b| {
                    rounds::going(b, id)?;
                    if let Some(a) = b.agent_mut(&wid).filter(|a| a.state == "idle") {
                        (a.state, a.line) = ("working".into(), "Drawing".into());
                    }
                    Ok(())
                },
            );
            // Stopped just as it heard: the turn that began ends too.
            if let Err(e) = went {
                super::stop::stop(data, owner, &[wid]);
                return Err(e);
            }
            comments::told(&dir, id, &all);
            return Ok(None);
        }
    }
    begin(data, owner, id, said, &of, its, folder)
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

/// Starts set `id`'s worker, in the set's folder with its newest source, for the round `of`, whose
/// comments `its` holds for. Some: none could, why, and the brief for the chat's own agent.
fn begin(
    data: &Path,
    owner: &str,
    id: u32,
    said: Option<&str>,
    of: &str,
    its: impl Fn(&Frame) -> bool,
    folder: Option<&str>,
) -> Result<Option<(String, String)>, String> {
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
    let cwd = Path::new(&spec.cwd);
    // The app it was drawn in, where that is still there.
    let app = Path::new(&b.folder).ancestors().nth(2);
    let app = app.filter(|_| folder.is_none()).and_then(Path::to_str);
    let kept = app.and_then(|a| setup::folder(cwd, Some(a), &name).ok());
    let (folder, app) = kept.map_or_else(|| setup::folder(cwd, folder, &name), Ok)?;
    let newest = pages::newest(&b);
    if let Some(from) = newest
        .as_ref()
        .filter(|_| super::checks::inside(&folder).is_empty())
    {
        pages::copy(from, &folder).map_err(|e| format!("Could not bring its source back: {e}"))?;
    }
    let (marked, all) = comments::marked(&core::session_dir(data, owner), &b, its);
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
    let on = core::standing::extensions::on(data);
    let brief = words::designer(&b, &folder, &app, said, &format!("{of}{marked}"), &on);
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
        // An earlier worker that can't hear any more draws nothing now.
        let _ = board::update_on(
            &core::session_dir(data, owner),
            |b| b.id == id,
            |b| {
                b.agents.retain(|a| a.role != "designer");
                Ok(())
            },
        );
        let why = reply["error"].as_str().unwrap_or("no reason given");
        return Ok(Some((why.into(), brief)));
    };
    let held = held_at_start(data, owner, wid, &reply);
    let added = board::update_on(
        &core::session_dir(data, owner),
        |b| b.id == id,
        |b| {
            rounds::going(b, id)?;
            let title = b.title.clone();
            b.add_agent(wid, "designer", "", &title, "");
            if let (Some(line), Some(a)) = (held, b.agent_mut(wid)) {
                (a.state, a.line) = ("waiting".into(), line);
            }
            Ok(())
        },
    );
    match added {
        Ok(_) => Ok(None),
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

/// One line the chat's agent hears of a set, while Mockups is on.
pub(super) fn tell_chat(data: &Path, owner: &str, frame: &str, key: &str, text: String) {
    if !crate::mods::mockups_on(data) {
        return;
    }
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

/// Whether worker `wid` goes on: a newer turn runs, or a message waits to start one.
fn goes_on(data: &Path, wid: &str, how: &str) -> bool {
    let dir = core::session_dir(data, wid);
    let turn = core::fold(&dir, true).is_ok_and(|f| f.fold.turn.is_some());
    // A Stop holds its queue.
    turn || how != "stopped" && !crate::queue::waiting(&dir).is_empty()
}

/// A board agent's turn ended: its state, and its build's or its round's.
pub(crate) fn ended(data: &Path, parent: &str, wid: &str, how: &str, last: Option<&str>) {
    let dir = core::session_dir(data, parent);
    let role = |b: Board| Some(b.having(wid)?.agent(wid)?.role.clone());
    let Some(role) = board::read(&dir).and_then(role) else {
        return;
    };
    let designs = role == "designer";
    // A draw that ran as its turn ended has told it by now, and it draws on.
    let _one = designs.then(|| DRAWING.lock().unwrap_or_else(|e| e.into_inner()));
    if designs && goes_on(data, wid, how) {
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
            if a.state != "stopped" {
                a.state = state.into();
            }
            if let Some(line) = line {
                a.line = line.into();
            }
            let frame = a.frame.clone();
            if designs && how == "finished" {
                a.line = "Ready".into();
            }
            if let Some(f) = b.frame_mut(&frame).filter(|f| f.state == "drawing") {
                let (state, why) = match how {
                    "stopped" => ("stopped", None),
                    "finished" => ("failed", Some("It ended before the build was done")),
                    _ => ("failed", last.and_then(|l| l.trim().lines().next())),
                };
                (f.state, f.step) = (state.into(), why.map(String::from));
            }
            Ok(())
        },
    );
    let Ok((b, ())) = done else {
        return;
    };
    let last = last.unwrap_or("").trim();
    if designs {
        let state = match how {
            "finished" => "ready",
            "stopped" => "stopped",
            _ => "failed",
        };
        rounds::close(data, parent, b.id, state, true, last);
    }
    if !matches!(how, "finished" | "stopped")
        && let Some(a) = b.agent(wid)
    {
        super::line(data, parent, a, last);
    }
}

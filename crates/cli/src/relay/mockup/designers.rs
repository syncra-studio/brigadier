//! The board's designers: one worker per direction, started by Rust for the lead, flagged `board`
//! so they're the board's, not the lead's team: a quiet line in its chat, results that never wake it.

use super::{talk, words};
use crate::workers;
use brigadier_core::board::{self, Board, Frame};
use brigadier_core::{self as core};
use serde_json::Value;
use std::path::Path;

/// Starts the designer of direction `frame`, and puts it on the board; with `change`, on its page
/// drawn already, to make that change. Err: why it didn't start.
pub(super) fn start(
    data: &Path,
    owner: &str,
    b: &Board,
    frame: &str,
    change: Option<&str>,
) -> Result<String, String> {
    let f = b.frame(frame).ok_or("That frame is gone.")?;
    if f.state != "drawing" {
        return Err(f.step.clone().unwrap_or_default());
    }
    if talk::live_on(b, frame).is_some() {
        return Err("Another designer is already on this frame.".into());
    }
    // With the board's own server it draws in the lead's tree: no worktree, no server to wait on.
    let shared = super::live::shared(data, owner);
    let folder =
        (shared.as_ref()).map(|s| super::live::folder(s, frame).to_string_lossy().into_owned());
    let mut brief = words::designer(
        &b.title,
        f.brief.as_deref().unwrap_or(&b.brief),
        (&f.name, f.why.as_deref()),
        f.level,
        frame,
        folder.as_deref(),
        (f.w, f.h),
    );
    if f.round > 1 {
        brief += &words::round(f.round);
    }
    brief += &change.map_or(String::new(), super::talk::redo);
    let title = format!("Design {}", f.name);
    let flags = |k: &str| match k {
        "--title" => Some(title.clone()),
        // A design needs a strong model: the Write code job.
        "--job" => Some("Write code".into()),
        "board" => Some("designer".into()),
        "here" => folder.as_ref().map(|_| "1".into()),
        _ => None,
    };
    let reply = workers::ours(data, owner, &brief, &flags);
    let Some(wid) = reply["id"].as_str().filter(|_| reply["ok"] == true) else {
        return Err(reply["error"]
            .as_str()
            .unwrap_or("no reason given")
            .to_string());
    };
    let model = reply["model"]
        .as_str()
        .or(reply["agent"].as_str())
        .unwrap_or("")
        .to_string();
    let dir = core::session_dir(data, owner);
    let name = f.name.clone();
    let held = held_at_start(data, owner, wid, &reply);
    let added = board::update_on(
        &dir,
        |b| b.has(frame),
        |b| {
            // Its frame went away, failed, was stopped, or went back to ready (Stop, or another
            // picked) while it started: it goes, as that one's did.
            let Some(f) = b.frame(frame) else {
                return Err(String::new());
            };
            if b.phase == "shipped" || f.state != "drawing" {
                return Err(f.step.clone().unwrap_or_default());
            }
            if talk::live_on(b, frame).is_some() {
                return Err("Another designer is already on this frame.".into());
            }
            b.add_agent(wid, "designer", frame, &name, &model);
            if let (Some(line), Some(a)) = (held, b.agent_mut(wid)) {
                (a.state, a.line) = ("waiting".into(), line);
            }
            Ok(())
        },
    );
    if let Err(e) = added {
        talk::stop(data, owner, &[wid.to_string()], Vec::new());
        return Err(e);
    }
    Ok(wid.to_string())
}

/// A direction stopped mid-draw: one whole before goes back to that page, ready; else it keeps
/// what it drew, stopped. True: its page is to be put back once its designer has stopped.
pub(super) fn halt(f: &mut Frame) -> bool {
    let state = if f.good { "ready" } else { "stopped" };
    (f.state, f.step) = (state.into(), None);
    f.good
}

/// A direction drawn again from its brief by a new designer, its last one gone, its page's server
/// up.
pub(super) fn retry(data: &Path, owner: &str, b: &Board, frame: &str) {
    // Still on its starter: the page server didn't start, so it starts again.
    if b.frame(frame)
        .is_some_and(|f| f.url.starts_with("mockup://"))
    {
        super::live::open(data, owner);
    }
    if let Err(e) = start(data, owner, b, frame, None) {
        unstarted(data, owner, frame, &e);
    }
}

/// Direction `frame`'s designer is gone: a new one starts on its page with `change`, off the
/// caller's thread; else its frame says why, with Retry.
pub(super) fn again(data: &Path, owner: &str, frame: &str, change: &str) {
    let (data, owner, frame, change) = (
        data.to_path_buf(),
        owner.to_string(),
        frame.to_string(),
        change.to_string(),
    );
    std::thread::spawn(move || {
        let b = board::read_on(&core::session_dir(&data, &owner), |b| b.has(&frame));
        let started = b.ok_or("The board is gone.".to_string());
        if let Err(e) = started.and_then(|b| start(&data, &owner, &b, &frame, Some(&change))) {
            unstarted(&data, &owner, &frame, &e);
        }
    });
}

/// A designer the board couldn't reach with `change`: it leaves its frame, and a new one starts
/// there with it.
pub(super) fn unheard(data: &Path, owner: &str, wid: &str, change: &str) {
    let dir = core::session_dir(data, owner);
    let gone = board::update_on(
        &dir,
        |b| b.agent(wid).is_some(),
        |b| {
            let a = (b.agent_mut(wid))
                .filter(|a| a.role == "designer" && a.state != "waiting")
                .ok_or("")?;
            (a.state, a.line) = ("failed".into(), "Couldn't be reached".into());
            Ok(a.frame.clone())
        },
    );
    if let Ok((_, frame)) = gone {
        again(data, owner, &frame, change);
    }
}

/// A frame whose designer didn't start says why; one no longer drawing or already owned stays so.
pub(super) fn unstarted(data: &Path, owner: &str, frame: &str, e: &str) {
    let dir = core::session_dir(data, owner);
    let _ = board::update_on(
        &dir,
        |b| b.has(frame),
        |b| {
            if talk::live_on(b, frame).is_none()
                && let Some(f) = b.frame_mut(frame).filter(|f| f.state == "drawing")
            {
                (f.state, f.step) = ("failed".into(), Some(format!("Didn't start: {e}")));
            }
            super::designed(b);
            Ok(())
        },
    );
}

/// The shared server didn't start: each direction still on its starter fails, saying why, and its
/// designer stops, as nothing it draws there could be seen.
pub(super) fn unserved(data: &Path, owner: &str, e: &str) {
    let dir = core::session_dir(data, owner);
    let why = format!("The page server didn't start: {e}");
    let stopped = board::update(&dir, |b| {
        let mut stopped = Vec::new();
        b.each(|b| {
            let mut failed = Vec::new();
            for f in (b.frames.iter_mut())
                .filter(|f| f.state == "drawing" && f.kind == "direction")
                .filter(|f| f.url.starts_with("mockup://"))
            {
                (f.state, f.step) = ("failed".into(), Some(why.clone()));
                failed.push(f.id.clone());
            }
            let live: Vec<String> = (failed.iter())
                .filter_map(|f| talk::live_on(b, f))
                .collect();
            for a in b.agents.iter_mut().filter(|a| live.contains(&a.id)) {
                (a.state, a.line) = ("stopped".into(), "Stopped".into());
            }
            super::designed(b);
            stopped.extend(live);
        });
        Ok(stopped)
    });
    if let Ok((_, live)) = stopped {
        talk::stop(data, owner, &live, Vec::new());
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

/// A board agent moved to another model, on a limit or the user's call: the model its board shows,
/// as its start named it.
pub(crate) fn moved(data: &Path, wid: &str, ran: &Value) {
    let (Some(model), Some(l)) = (
        ran["model"].as_str().or(ran["agent"].as_str()),
        workers::link(data, wid),
    ) else {
        return;
    };
    let dir = core::session_dir(data, &l.parent);
    let _ = board::update_on(
        &dir,
        |b| b.agent(wid).is_some(),
        |b| {
            let a = (b.agent_mut(wid)).filter(|a| a.model != model).ok_or("")?;
            a.model = model.into();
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

/// A held agent's line, with its reset when known.
pub(super) fn waits(resets: Option<u64>) -> String {
    match resets {
        Some(at) => format!(
            "Waiting for a usage limit · resets {}",
            workers::row::clock(at)
        ),
        None => "Waiting for a usage limit".into(),
    }
}

/// A board agent's turn ended: its state and line, its frame's if it never finished, and, when it
/// failed, its last words into the owner's chat.
pub(crate) fn ended(data: &Path, parent: &str, wid: &str, how: &str, last: Option<&str>) {
    let dir = core::session_dir(data, parent);
    if board::read(&dir).is_none_or(|b| b.having(wid).is_none()) {
        return;
    }
    let told = board::update_on(
        &dir,
        |b| b.agent(wid).is_some(),
        |b| {
            let Some(a) = b.agent_mut(wid) else {
                return Ok(None);
            };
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
            let (role, frame) = (a.role.clone(), a.frame.clone());
            let mut back = None;
            if role == "designer"
                && let Some(f) = b.frame_mut(&frame).filter(|f| f.state == "drawing")
            {
                // Only `done` makes a new page ready, its page checked; a change to a whole one that
                // ended without it leaves that page as it stands.
                let whole = how == "finished" && f.of.is_some_and(|of| of >= 3 && f.drawn >= of);
                if how == "stopped" && !whole {
                    back = halt(f).then(|| frame.clone());
                } else {
                    (f.state, f.step) = (if whole { "ready" } else { "failed" }.into(), None);
                }
            }
            // Its page ready, its row says so, not the last thing it was told.
            if role == "designer"
                && how == "finished"
                && b.frame(&frame).is_some_and(|f| f.state == "ready")
                && let Some(a) = b.agent_mut(wid)
            {
                a.line = "Ready".into();
            }
            // A builder that ended without `built` or `resolve`: its Built frame and the findings it
            // was fixing settle, for the user to act on.
            if role == "builder" {
                if let Some(f) = b.frame_mut(&frame).filter(|f| f.state == "drawing") {
                    let state = if how == "stopped" {
                        "stopped"
                    } else {
                        "failed"
                    };
                    (f.state, f.step) = (state.into(), None);
                }
                for p in (b.pins.iter_mut()).filter(|p| {
                    p.frame == frame
                        && p.kind == "finding"
                        && p.state == "working"
                        && p.fix.is_none()
                }) {
                    p.state = "open".into();
                }
            }
            if matches!(role.as_str(), "reviewer" | "builder") && b.phase == "reviewing" {
                super::build::reviewed(b);
            }
            super::designed(b);
            Ok(back)
        },
    );
    if let Ok((_, Some(frame))) = &told {
        super::kept::put_back(data, parent, std::slice::from_ref(frame));
    }
    if let (Ok((b, _)), Some(last)) = (told, last)
        && !matches!(how, "finished" | "stopped")
        && let Some(a) = b.agent(wid)
    {
        super::line(data, parent, a, last);
    }
}

//! What the app asks of a session's board (app/shared/mockup.ts `BoardAsk`):
//! `mockup <session> <verb> <json of the rest>`. Each changes the board under its lock and answers
//! at once; what it tells the board's agents goes off the caller's thread. `wake` alone waits: its
//! answer is a page's server up.

use super::talk;
use brigadier_core::board::{self, Board, El, Pin};
use brigadier_core::{self as core};
use brigadier_frames::log::now_ms;
use serde_json::{Value, json};
use std::io;
use std::path::Path;

/// One element from the app's JSON.
fn el(v: &Value) -> Option<El> {
    serde_json::from_value(v.clone())
        .ok()
        .filter(|e: &El| !e.frame.is_empty())
}

fn num(v: &Value, k: &str) -> Result<f64, String> {
    v[k].as_f64()
        .filter(|n| n.is_finite())
        .ok_or_else(|| format!("{k} must be a number."))
}

fn frame_of(v: &Value) -> Result<String, String> {
    v["frame"]
        .as_str()
        .filter(|f| !f.is_empty())
        .map(String::from)
        .ok_or_else(|| "Name a frame.".into())
}

/// What a verb does once the board is saved, beyond its steers.
enum Then {
    Nothing,
    /// The user's click as the thread shows it, and the lead's brief.
    Lead(String, String),
    Build(String, Vec<String>),
    Stop(Vec<String>),
    Retry(Vec<String>),
    Again(String, String),
    End,
}

pub(super) fn run(data: &Path, session: &str, verb: &str, v: &Value) -> io::Result<Value> {
    let dir = core::session_dir(data, session);
    // In every phase: a finished board's pages play too. Not under the board's lock, as it waits.
    if verb == "wake" {
        (frame_of(v).and_then(|f| super::live::wake(data, session, &f)))
            .map_err(io::Error::other)?;
        return Ok(json!({"ok": true, "board": board::read(&dir)}));
    }
    let at = now_ms();
    let gone = || "That frame is gone.".to_string();
    // What to tell whom once the board is saved: (agent ids, words).
    let mut tell: Vec<(Vec<String>, String)> = Vec::new();
    let changed = board::update(&dir, |b| {
        let mut then = Then::Nothing;
        match verb {
            "level" => {
                let level = v["level"]
                    .as_u64()
                    .filter(|l| *l <= 2)
                    .ok_or("level is 0, 1 or 2.")? as u8;
                if b.picked.is_some() {
                    return Err("A direction is picked: the level only changes how they're drawn.".into());
                }
                if level == b.level {
                    return Ok(Then::Nothing);
                }
                // Set with the first ask, then only between rounds: never under a designer mid-drawing.
                if b.phase == "designing" {
                    return Err("The designers are still drawing: change it when they finish.".into());
                }
                b.level = level;
                // Each direction drawn again from the start at the new level, once: its live designer
                // told, any other started afresh.
                let dirs: Vec<(String, Option<String>)> = (b.frames.iter())
                    .filter(|f| f.kind == "direction")
                    .map(|f| (f.id.clone(), talk::live_on(b, &f.id)))
                    .collect();
                let (mut told, mut again) = (Vec::new(), Vec::new());
                for (id, agent) in dirs {
                    let f = b.frame_mut(&id).ok_or_else(gone)?;
                    f.level = level;
                    match agent {
                        Some(a) => told.push(a),
                        None => again.push(id),
                    }
                    (f.state, f.step, f.drawn, f.of, f.error, f.at) =
                        ("drawing".into(), None, 0, None, None, at);
                }
                if !(told.is_empty() && again.is_empty()) {
                    b.phase = "designing".into();
                }
                if !told.is_empty() {
                    tell.push((told, talk::level(level)));
                }
                if !again.is_empty() {
                    then = Then::Retry(again);
                }
            }
            "pin" => {
                if b.phase == "shipped" {
                    return Err("The board is finished: comments are closed.".into());
                }
                let frame = frame_of(v)?;
                let f = b.frame(&frame).ok_or_else(gone)?.clone();
                let text = v["text"]
                    .as_str()
                    .map(str::trim)
                    .filter(|t| !t.is_empty())
                    .ok_or("A comment needs words.")?;
                let pin = Pin {
                    n: b.next_pin(),
                    frame: frame.clone(),
                    x: num(v, "x")?,
                    y: num(v, "y")?,
                    el: el(&v["el"]),
                    text: text.into(),
                    kind: "comment".into(),
                    state: "open".into(),
                };
                let words = talk::comment(&pin);
                match talk::live_on(b, &frame) {
                    Some(a) if a != b.session => {
                        talk::redraw(b, &frame);
                        tell.push((vec![a], words));
                    }
                    _ if talk::redraw(b, &frame) => {
                        then = Then::Again(frame.clone(), words);
                    }
                    _ => {
                        let said = format!("Comment {} on {}: {}", pin.n, f.name, pin.text);
                        then = Then::Lead(said, words);
                    }
                }
                b.pins.push(pin);
            }
            "build" => {
                let (line, stop) = super::build::pick(b, &frame_of(v)?, at, &dir)?;
                return Ok(Then::Build(line, stop));
            }
            "fix" | "keep" => {
                let n = v["n"].as_u64().ok_or("n must be a finding's number.")? as u32;
                if b.phase == "shipped" {
                    return Err("The review is finished: the board can't change now.".into());
                }
                // Its builder while it can still hear (not held at its limit); else the lead.
                let builder = (b.agents.iter().rev())
                    .find(|a| {
                        a.role == "builder"
                            && a.id != b.session
                            && matches!(a.state.as_str(), "working" | "idle")
                    })
                    .map(|a| a.id.clone());
                let pin = (b.pins.iter_mut())
                    .find(|p| p.n == n && p.kind == "finding")
                    .ok_or("No such finding.")?;
                // A second click on one already decided does nothing.
                if pin.state != "open" {
                    return Ok(Then::Nothing);
                }
                if verb == "keep" {
                    pin.state = "kept".into();
                } else {
                    pin.state = "working".into();
                    let line = talk::fix(pin);
                    match builder {
                        Some(w) => tell.push((vec![w], line)),
                        None => return Ok(Then::Lead(format!("Fix finding {n}"), line)),
                    }
                }
                super::build::reviewed(b);
            }
            "retry" => {
                let frame = frame_of(v)?;
                let f = b.frame_mut(&frame).ok_or_else(gone)?;
                if f.kind != "direction" {
                    return Err("Only a direction is drawn again.".into());
                }
                // Already drawing again: a second click starts no second designer.
                if f.state == "drawing" {
                    return Ok(Then::Nothing);
                }
                (f.state, f.step, f.drawn, f.of, f.error, f.at) =
                    ("drawing".into(), None, 0, None, None, at);
                if b.phase == "designed" {
                    b.phase = "designing".into();
                }
                match talk::live_on(b, &frame) {
                    Some(a) => tell.push((vec![a], talk::retry())),
                    None => return Ok(Then::Retry(vec![frame])),
                }
            }
            "stop" => {
                let live: Vec<String> = (b.agents.iter())
                    .filter(|a| matches!(a.state.as_str(), "working" | "idle" | "waiting"))
                    .map(|a| a.id.clone())
                    .collect();
                for a in b.agents.iter_mut().filter(|a| live.contains(&a.id)) {
                    (a.state, a.line) = ("stopped".into(), "Stopped".into());
                }
                for f in b.frames.iter_mut().filter(|f| f.state == "drawing") {
                    (f.state, f.step) = ("stopped".into(), None);
                }
                return Ok(Then::Stop(live));
            }
            // Finish review: the board done, its live previews and their workers let go. Nothing at
            // work is ended: it waits for the review to be over.
            "ship" => {
                if b.phase == "shipped" {
                    return Ok(Then::Nothing);
                }
                let busy = (b.agents.iter()).any(|a| matches!(a.state.as_str(), "working" | "waiting"))
                    || (b.frames.iter()).any(|f| f.kind == "built" && f.state == "drawing")
                    || (b.pins.iter()).any(|p| {
                        p.kind == "finding" && matches!(p.state.as_str(), "open" | "working")
                    });
                if b.phase != "reviewed" || busy {
                    return Err("The review isn't over yet: finish it once every finding is fixed or kept and nothing is working.".into());
                }
                (b.phase, b.ended_at) = ("shipped".into(), Some(at));
                return Ok(Then::End);
            }
            _ => return Err(format!("Unknown mockup verb: {verb}")),
        }
        // A steer starts its agent's turn, or joins the one it's in.
        // One held at its limit takes no message till its card is answered: it stays waiting.
        for id in tell.iter().flat_map(|(to, _)| to) {
            if let Some(a) = b.agent_mut(id).filter(|a| a.state != "waiting") {
                (a.state, a.line) = ("working".into(), "Reading your message".into());
            }
        }
        Ok(then)
    })
    .map_err(io::Error::other)?;
    let (mut b, then) = changed;
    for (to, words) in tell {
        talk::steer_as(data, Some(session), &to, &words, None);
    }
    match then {
        Then::Build(line, stop) => {
            talk::stop(data, session, &stop);
            let name = (b.picked.as_deref()).and_then(|p| b.frame(p));
            let said = name.map_or("Build this".into(), |f| format!("Build {}", f.name));
            talk::lead(data, session, &said, &line);
        }
        Then::Lead(said, line) => talk::lead(data, session, &said, &line),
        Then::Stop(live) => talk::stop(data, session, &live),
        Then::Retry(frames) => {
            for frame in &frames {
                b = board::read(&dir).unwrap_or(b);
                super::designers::retry(data, session, &b, frame);
            }
            b = board::read(&dir).unwrap_or(b);
        }
        Then::Again(frame, words) => super::designers::again(data, session, &frame, &words),
        // The directions' pages are pictures from here on.
        Then::End => {
            std::thread::spawn(move || super::live::end(&dir));
        }
        Then::Nothing => {}
    }
    Ok(json!({"ok": true, "board": b}))
}

/// The empty board a lead's start writes, before any agent is up.
pub(super) fn new_board(session: &str, title: &str, brief: &str, level: u8, at: u64) -> Board {
    Board {
        session: session.into(),
        title: title.into(),
        phase: "designing".into(),
        level,
        started_at: at,
        brief: brief.into(),
        ..Board::default()
    }
}

//! What the app asks of a session's board (app/shared/mockup.ts `BoardAsk`):
//! `mockup <session> <verb> <json of the rest>`. Each changes the board under its lock and answers
//! at once; what it tells the board's agents goes off the caller's thread.

use super::talk;
use brigadier_core::board::{self, Board, El, Part, Pin};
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

fn parts(v: &Value) -> Vec<Part> {
    (v.as_array().into_iter().flatten())
        .filter_map(|p| match p {
            Value::String(s) if !s.is_empty() => Some(Part::Words(s.clone())),
            p => el(p).map(Part::El),
        })
        .collect()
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
    Lead(String),
    Build(String, Vec<String>),
    Stop(Vec<String>),
    Retry(String),
}

pub(super) fn run(data: &Path, session: &str, verb: &str, v: &Value) -> io::Result<Value> {
    let dir = core::session_dir(data, session);
    let at = now_ms();
    let gone = || "That frame is gone.".to_string();
    // What to tell whom once the board is saved: (agent ids, words).
    let mut tell: Vec<(Vec<String>, String)> = Vec::new();
    let changed = board::update(&dir, |b| {
        match verb {
            "say" => {
                let said = parts(&v["parts"]);
                if said.is_empty() {
                    return Err("Say something.".into());
                }
                let to = talk::addressed(b, &said);
                if to.is_empty() {
                    return Err("No agent is on the board to hear it.".into());
                }
                tell.push((to, talk::said(&said)));
                b.say("you", said, at);
            }
            "level" => {
                let level = v["level"]
                    .as_u64()
                    .filter(|l| *l <= 2)
                    .ok_or("level is 0, 1 or 2.")? as u8;
                b.level = level;
                // A redraw from the start, for each direction a designer still draws.
                let live: Vec<String> = (b.frames.iter())
                    .filter(|f| f.kind == "direction" && talk::live_on(b, &f.id).is_some())
                    .map(|f| f.id.clone())
                    .collect();
                for f in b.frames.iter_mut().filter(|f| live.contains(&f.id)) {
                    (f.state, f.step, f.drawn, f.of, f.level) =
                        ("drawing".into(), None, 0, None, level);
                }
                if b.phase == "designed" && !live.is_empty() {
                    b.phase = "designing".into();
                }
                tell.push((talk::designers(b), talk::level(level)));
                b.say("you", vec![Part::Words(talk::level_line(level).into())], at);
            }
            "pin" => {
                let frame = frame_of(v)?;
                b.frame(&frame).ok_or_else(gone)?;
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
                if let Some(a) = talk::live_on(b, &frame) {
                    tell.push((vec![a], talk::comment(&pin)));
                }
                b.say(
                    "you",
                    vec![Part::Words(format!("Comment {}: {text}", pin.n))],
                    at,
                );
                b.pins.push(pin);
            }
            "build" => {
                let (line, stop) = super::build::pick(b, &frame_of(v)?, at, &dir)?;
                return Ok(Then::Build(line, stop));
            }
            "fix" | "keep" => {
                let n = v["n"].as_u64().ok_or("n must be a finding's number.")? as u32;
                let builder = (b.agents.iter().rev())
                    .find(|a| a.role == "builder" && a.id != b.session)
                    .map(|a| a.id.clone());
                let pin = (b.pins.iter_mut())
                    .find(|p| p.n == n && p.kind == "finding")
                    .ok_or("No such finding.")?;
                if verb == "keep" {
                    pin.state = "kept".into();
                } else {
                    pin.state = "working".into();
                    let line = talk::fix(pin);
                    match builder {
                        Some(w) => tell.push((vec![w], line)),
                        None => return Ok(Then::Lead(line)),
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
                (f.state, f.step, f.drawn, f.of, f.at) = ("drawing".into(), None, 0, None, at);
                if b.phase == "designed" {
                    b.phase = "designing".into();
                }
                match talk::live_on(b, &frame) {
                    Some(a) => tell.push((vec![a], talk::retry())),
                    None => return Ok(Then::Retry(frame)),
                }
            }
            "stop" => {
                let live: Vec<String> = (b.agents.iter())
                    .filter(|a| a.state == "working" || a.state == "idle")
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
            "ship" => {
                (b.phase, b.ended_at) = ("shipped".into(), Some(at));
                // Shipped settles every agent; the board's own workers still going are stopped.
                let live: Vec<String> = (b.agents.iter())
                    .filter(|a| a.state == "working" && a.role != "builder")
                    .map(|a| a.id.clone())
                    .collect();
                for a in b.agents.iter_mut().filter(|a| a.state == "working") {
                    a.state = "idle".into();
                }
                return Ok(Then::Stop(live));
            }
            _ => return Err(format!("Unknown mockup verb: {verb}")),
        }
        // A steer starts its agent's turn, or joins the one it's in.
        for id in tell.iter().flat_map(|(to, _)| to) {
            if let Some(a) = b.agent_mut(id) {
                (a.state, a.line) = ("working".into(), "Reading your message".into());
            }
        }
        Ok(Then::Nothing)
    })
    .map_err(io::Error::other)?;
    let (mut b, then) = changed;
    if verb == "ship" {
        // The directions' pages are pictures from here on.
        let dir = dir.clone();
        std::thread::spawn(move || super::live::end(&dir));
    }
    for (to, words) in tell {
        talk::steer(data, &to, &words);
    }
    match then {
        Then::Build(line, stop) => {
            talk::stop(data, session, &stop);
            talk::lead(data, session, &line);
        }
        Then::Lead(line) => talk::lead(data, session, &line),
        Then::Stop(live) => talk::stop(data, session, &live),
        Then::Retry(frame) => {
            super::designers::retry(data, session, &b, &frame);
            b = board::read(&dir).unwrap_or(b);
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

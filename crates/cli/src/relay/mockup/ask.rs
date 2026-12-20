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

/// Same wording as `talk::tell` when a frame's agent is held at its usage limit.
const HELD: &str = "Held at its usage limit: it waits till the user answers its card.";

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
    /// A lead-assigned finding fix under its own message id so cleanup waits for that turn.
    LeadFix(String, String, String),
    /// The build's order, the agents to stop and the pages to put back once they have.
    Build(String, Vec<String>, Vec<String>),
    Stop(Vec<String>, Vec<String>),
    Retry(Vec<String>),
    Again(String, String),
    /// A new round's frames, each to get its designer.
    Round(Vec<String>),
    /// A stopped frame's agent told to go on: (frame, its agent, the words); none, a new designer.
    Go(String, Option<String>, String),
    /// A new reviewer, the stopped one never having had its brief: the builder's id.
    Review(String),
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
    let mut fix_cid: Option<String> = None;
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
                // Set with the first ask, then only between rounds: never under a designer mid-drawing.
                if b.phase == "designing" {
                    return Err("The designers are still drawing: change it when they finish.".into());
                }
                b.level = level;
                // A new round in a row of its own, the newest round's directions again at the new
                // level, by new designers, named with their round: the rounds before stay as they are.
                let round = b.round();
                let dirs: Vec<(String, Option<String>)> = (b.frames.iter())
                    .filter(|f| f.kind == "direction" && f.round.max(1) == round)
                    .map(|f| {
                        let name = f.name.rsplit_once(" · round ").map_or(&*f.name, |(n, _)| n);
                        (format!("{name} · round {}", round + 1), f.why.clone())
                    })
                    .collect();
                let frames: Vec<String> = (dirs.into_iter())
                    .map(|(name, why)| b.add_in(round + 1, &name, why, at))
                    .collect();
                if !frames.is_empty() {
                    b.phase = "designing".into();
                }
                then = Then::Round(frames);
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
                    fix: None,
                };
                let words = talk::comment(&pin);
                match talk::live_on(b, &frame) {
                    Some(a) if a != b.session => {
                        if b.agent(&a).is_some_and(|a| a.state == "waiting") {
                            return Err(HELD.into());
                        }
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
                let (line, stop, back) = super::build::pick(b, &frame_of(v)?, at, &dir)?;
                return Ok(Then::Build(line, stop, back));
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
                        None => {
                            let cid = crate::control::new_cid();
                            pin.fix = Some(cid.clone());
                            talk::begin_send(&cid);
                            fix_cid = Some(cid.clone());
                            return Ok(Then::LeadFix(cid, format!("Fix finding {n}"), line));
                        }
                    }
                }
                super::build::reviewed(b);
            }
            "retry" => {
                if b.phase == "shipped" {
                    return Err("The board is finished: directions can't be drawn again.".into());
                }
                if b.picked.is_some() {
                    return Err("A direction is picked: directions can't be drawn again.".into());
                }
                let frame = frame_of(v)?;
                let f = b.frame(&frame).ok_or_else(gone)?;
                if f.kind != "direction" {
                    return Err("Only a direction is drawn again.".into());
                }
                // Already drawing again: a second click starts no second designer.
                if f.state == "drawing" {
                    return Ok(Then::Nothing);
                }
                let live = talk::live_on(b, &frame);
                if live
                    .as_deref()
                    .and_then(|id| b.agent(id))
                    .is_some_and(|a| a.state == "waiting")
                {
                    return Err(HELD.into());
                }
                let f = b.frame_mut(&frame).ok_or_else(gone)?;
                (f.state, f.step, f.drawn, f.of, f.error, f.at) =
                    ("drawing".into(), None, 0, None, None, at);
                if b.phase == "designed" {
                    b.phase = "designing".into();
                }
                match live {
                    Some(a) => tell.push((vec![a], talk::retry())),
                    None => return Ok(Then::Retry(vec![frame])),
                }
            }
            // Ends the turns at work, nothing else: pages, their servers and idle agents stay. A
            // page whole before goes back to that, ready; one mid-draw keeps what it drew, with
            // Continue; a finding being fixed is open again.
            "stop" => {
                let live: Vec<String> = (b.agents.iter())
                    .filter(|a| matches!(a.state.as_str(), "working" | "waiting"))
                    .map(|a| a.id.clone())
                    .collect();
                for a in b.agents.iter_mut().filter(|a| live.contains(&a.id)) {
                    (a.state, a.line) = ("stopped".into(), "Stopped".into());
                }
                // A whole page its designer was changing, for a comment, goes back to that too.
                let editing: Vec<String> = (b.agents.iter())
                    .filter(|a| a.role == "designer" && live.contains(&a.id))
                    .map(|a| a.frame.clone())
                    .collect();
                let mut back = Vec::new();
                for f in b.frames.iter_mut() {
                    if f.state != "drawing" {
                        if f.kind == "direction" && f.good && editing.contains(&f.id) {
                            back.push(f.id.clone());
                        }
                    } else if f.kind == "built" {
                        (f.state, f.step) = ("stopped".into(), None);
                    } else if super::designers::halt(f) {
                        back.push(f.id.clone());
                    }
                }
                for p in (b.pins.iter_mut()).filter(|p| p.kind == "finding" && p.state == "working") {
                    (p.state, p.fix) = ("open".into(), None);
                }
                super::designed(b);
                super::build::reviewed(b);
                return Ok(Then::Stop(live, back));
            }
            // A stopped frame's work goes on where it stopped: a direction's designer, the build's
            // builder, or the review's reviewer.
            "continue" => {
                let frame = frame_of(v)?;
                let f = b.frame(&frame).ok_or_else(gone)?.clone();
                if (b.agents.iter()).any(|a| a.frame == frame && talk::stopping(&a.id)) {
                    return Err("It's still stopping: continue in a moment.".into());
                }
                // One stopped while held before its first turn never had its brief: a new one starts.
                let ran = |w: &String| {
                    core::fold(&core::session_dir(data, w), true).is_ok_and(|f| !f.fold.cids.is_empty())
                };
                let stopped = |b: &Board, role: &str| {
                    (b.on(&frame, role)).filter(|a| a.state == "stopped").map(|a| a.id.clone())
                };
                let (who, words) = match (f.kind.as_str(), f.state.as_str()) {
                    ("direction", "stopped") if b.picked.is_none() => {
                        b.phase = "designing".into();
                        (stopped(b, "designer").filter(ran), talk::go_on("designer"))
                    }
                    ("built", "stopped") if b.phase == "building" => {
                        match b.on(&frame, "builder").map(|a| a.id.clone()) {
                            // The lead built it itself, or its builder never ran: the lead goes on.
                            Some(w) if w != b.session && ran(&w) => {
                                (Some(w), talk::go_on("builder"))
                            }
                            w => {
                                let picked = (b.picked.as_deref()).and_then(|p| b.frame(p)).ok_or_else(gone)?;
                                let line = match w {
                                    Some(ref id) if id == &b.session => talk::go_on("builder"),
                                    _ => super::build::order(picked, None, &dir),
                                };
                                let said = format!("Continue building {}", picked.name);
                                let f = b.frame_mut(&frame).ok_or_else(gone)?;
                                (f.state, f.step, f.at) = ("drawing".into(), Some("Starting the build".into()), at);
                                if let Some(a) = b.agent_mut(&b.session.clone()) {
                                    (a.state, a.line) = ("working".into(), "Building".into());
                                }
                                return Ok(Then::Lead(said, line));
                            }
                        }
                    }
                    ("built", "ready") if stopped(b, "reviewer").is_some() && b.phase != "shipped" => {
                        b.phase = "reviewing".into();
                        if !stopped(b, "reviewer").is_some_and(|w| ran(&w)) {
                            let builder = b.on(&frame, "builder").map_or(b.session.clone(), |a| a.id.clone());
                            return Ok(Then::Review(builder));
                        }
                        (stopped(b, "reviewer"), talk::go_on("reviewer"))
                    }
                    _ => return Err("Nothing stopped there to continue.".into()),
                };
                if f.state == "stopped" {
                    let f = b.frame_mut(&frame).ok_or_else(gone)?;
                    (f.state, f.step, f.at) = ("drawing".into(), None, at);
                }
                if let Some(a) = who.as_deref().and_then(|w| b.agent_mut(w)) {
                    (a.state, a.line) = ("working".into(), "Going on".into());
                }
                return Ok(Then::Go(frame, who, words));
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
    });
    let (mut b, then) = match changed {
        Ok(ok) => ok,
        Err(e) => {
            if let Some(cid) = fix_cid {
                talk::end_send(&cid);
            }
            return Err(io::Error::other(e));
        }
    };
    for (to, words) in tell {
        talk::steer_as(data, Some(session), &to, &words, None);
    }
    match then {
        Then::Build(line, stop, back) => {
            talk::stop(data, session, &stop, back);
            let name = (b.picked.as_deref()).and_then(|p| b.frame(p));
            let said = name.map_or("Build this".into(), |f| format!("Build {}", f.name));
            talk::lead(data, session, &said, &line);
        }
        Then::Lead(said, line) => talk::lead(data, session, &said, &line),
        Then::LeadFix(cid, said, line) => talk::lead_fix(data, session, &cid, &said, &line),
        Then::Stop(live, back) => talk::stop(data, session, &live, back),
        Then::Round(frames) => {
            super::live::open(data, session);
            let (data, session) = (data.to_path_buf(), session.to_string());
            std::thread::spawn(move || {
                for frame in &frames {
                    // Not one stopped, or halted by a pick, since the round began.
                    let b = board::read(&core::session_dir(&data, &session)).filter(|b| {
                        b.picked.is_none() && b.frame(frame).is_some_and(|f| f.state == "drawing")
                    });
                    if let Some(b) = b {
                        super::designers::retry(&data, &session, &b, frame);
                    }
                }
            });
        }
        Then::Review(builder) => {
            let (data, session) = (data.to_path_buf(), session.to_string());
            std::thread::spawn(move || {
                if let Err(e) = super::build::review(&data, &session, &builder) {
                    eprintln!("brigadierd: board review: {e}");
                }
            });
        }
        Then::Go(frame, who, words) => match who {
            Some(w) => talk::steer_as(data, Some(session), &[w], &words, None),
            None => super::designers::again(data, session, &frame, &words),
        },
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

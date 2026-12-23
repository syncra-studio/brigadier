//! What the app asks of a session's board (app/shared/mockup.ts `BoardAsk`):
//! `mockup <session> <verb> <json of the rest>`. Each changes the board under its lock and answers
//! at once; what it tells the board's agents goes off the caller's thread. `wake` alone waits: its
//! answer is a page's server up.

use super::{stop, talk};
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

fn feature_of(v: &Value) -> Option<u64> {
    v["feature"]
        .as_u64()
        .or_else(|| v["feature"].as_str().and_then(|s| s.parse().ok()))
}

/// The feature currently shown in front on a Mockups tab, from `focus.json`.
fn focused_feature(dir: &Path) -> Option<u64> {
    let focus = core::message::context::focus(dir);
    let from_mockup = focus["mockup"]["feature"].as_u64().or_else(|| {
        focus["mockup"]["feature"]
            .as_str()
            .and_then(|s| s.parse().ok())
    });
    from_mockup.or_else(|| {
        (focus["tab"]["kind"] == "mockups")
            .then(|| focus["tab"]["target"].as_str()?.parse().ok())
            .flatten()
    })
}

/// What a verb does once the board is saved, beyond its steers.
enum Then {
    Nothing,
    /// The user's click as the thread shows it, and the lead's brief.
    Lead(String, String),
    /// The build's order, its command id, any superseded waiting build id, and agents to stop.
    Build {
        said: Option<String>,
        line: String,
        cid: String,
        old_cid: Option<String>,
        stop: Vec<String>,
    },
    Stop(Vec<String>, Vec<String>),
    Retry(Vec<String>),
    Again(String, String),
    /// A stopped frame's agent told to go on: (frame, its agent, the words); none, a new designer.
    Go(String, Option<String>, String),
    /// Verify a restored version through the ready check off the board lock.
    Check(String),
}

pub(super) fn run(data: &Path, session: &str, verb: &str, v: &Value) -> io::Result<Value> {
    let dir = core::session_dir(data, session);
    // In every phase: a finished board's pages play too. Not under the board's lock, as it waits.
    if verb == "wake" {
        (frame_of(v).and_then(|f| super::live::wake(data, session, &f, true)))
            .map_err(io::Error::other)?;
        let out = board::read(&dir).map(|b| super::kept::enrich_board(data, &b));
        return Ok(json!({"ok": true, "board": out}));
    }
    // Stopping a building frame stops its builder and drops unmerged work outside the board lock.
    // A change to one already built stops alone, below: the build stays.
    if verb == "stop"
        && let Some(fid) = v["frame"].as_str().filter(|f| !f.is_empty())
        && board::read_on(&dir, |b| b.has(fid)).is_some_and(|b| {
            b.picked.as_deref() == Some(fid)
                || b.frame(fid)
                    .is_some_and(|f| f.kind == "built" && f.state != "ready")
        })
    {
        let b = super::build::cancel(data, session, fid).map_err(io::Error::other)?;
        return Ok(json!({"ok": true, "board": super::kept::enrich_board(data, &b)}));
    }
    let at = now_ms();
    let gone = || "That frame is gone.".to_string();
    // What to tell whom once the board is saved: (agent ids, words).
    let mut tell: Vec<(Vec<String>, String)> = Vec::new();
    // The feature a comment draws a new version in: its card comes again in the thread.
    let mut renewed = None;
    let focused =
        (verb == "stop" && v["all"] != true && feature_of(v).is_none() && v["frame"].is_null())
            .then(|| focused_feature(&dir))
            .flatten();
    let target_feature = feature_of(v).or(focused);
    // The feature it's about: its frame's, its pin's, or the one named/focused; else the one worked on.
    let on = |b: &Board| match (v["frame"].as_str(), v["n"].as_u64(), target_feature) {
        (Some(f), ..) => b.has(f),
        (_, Some(n), _) => b.pins.iter().any(|p| u64::from(p.n) == n),
        (_, _, Some(id)) => u64::from(b.id) == id,
        _ => true,
    };
    let mut change = |b: &mut Board| {
        let mut then = Then::Nothing;
        match verb {
            "pin" => {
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
                renewed = talk::renews(b, &frame).then_some(b.id);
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
                let cid = crate::control::new_cid();
                let (line, stop, old_cid) =
                    super::build::pick(b, &frame_of(v)?, Some(cid.clone()), at, &dir)?;
                return Ok(Then::Build {
                    said: None,
                    line,
                    cid,
                    old_cid,
                    stop,
                });
            }
            "retry" => {
                let frame = frame_of(v)?;
                if b.picked.as_ref() == Some(&frame) {
                    return Err("This direction is picked: it can't be drawn again.".into());
                }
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
            // A single frame, a named/focused feature, or every feature when none is scoped.
            "stop" => {
                let (mut live, mut back) = (Vec::new(), Vec::new());
                if let Some(fid) = v["frame"].as_str().filter(|f| !f.is_empty()) {
                    if !b.has(fid) {
                        return Err(gone());
                    }
                    stop::mark_frame(b, fid, &mut live, &mut back);
                } else if let Some(id) = feature_of(v) {
                    if id != u64::from(b.id) {
                        return Err("That feature is gone.".into());
                    }
                    stop::mark(b, None, &mut live, &mut back);
                } else if focused == Some(u64::from(b.id)) {
                    stop::mark(b, None, &mut live, &mut back);
                } else {
                    b.each(|b| stop::mark(b, None, &mut live, &mut back));
                }
                return Ok(Then::Stop(live, back));
            }
            // Its tab came in front.
            "seen" => {
                b.unseen &= feature_of(v) != Some(u64::from(b.id));
                return Ok(Then::Nothing);
            }
            // Step to a kept version (1..=versions) and put its files back so the page reloads.
            "version" => {
                let frame = frame_of(v)?;
                let to = v["to"]
                    .as_u64()
                    .and_then(|n| u32::try_from(n).ok())
                    .filter(|&n| n >= 1)
                    .ok_or("Pick a version from 1.")?;
                let total = {
                    let f = b.frame(&frame).ok_or_else(gone)?;
                    if f.kind != "direction" {
                        return Err("Only a drawing has versions.".into());
                    }
                    if f.state == "drawing"
                        || (b.agents.iter()).any(|a| a.frame == frame && stop::stopping(&a.id))
                    {
                        return Err(
                            "Wait for this drawing to finish before switching versions.".into()
                        );
                    }
                    f.versions.max(u32::from(f.good))
                };
                if total == 0 || to > total {
                    return Err(format!(
                        "Version {to} isn't saved (this drawing has {total})."
                    ));
                }
                super::kept::restore_on_board(data, session, b, &frame, to)?;
                let f = b.frame_mut(&frame).ok_or_else(gone)?;
                (f.versions, f.version, f.state, f.step, f.error) =
                    (total, to, "ready".into(), None, None);
                return Ok(Then::Check(frame));
            }
            // Two more drawings beside the existing ones: shown pending at once, lead writes them.
            "ideas" => {
                if let Some(id) = feature_of(v)
                    && id != u64::from(b.id)
                {
                    return Err("That feature is gone.".into());
                }
                if b.phase == "designed" {
                    b.phase = "designing".into();
                }
                let count = b.frames.iter().filter(|f| f.kind == "direction").count();
                let f1 = b.add_direction(&format!("Idea {}", count + 1), None, at);
                let f2 = b.add_direction(&format!("Idea {}", count + 2), None, at);
                let said = match b.more.is_empty() {
                    true => "More ideas".into(),
                    false => format!("More ideas for {}", b.title),
                };
                let brief = format!(
                    "The user asked for two more ideas on \"{0}\" (feature {1}) beside the drawings already there. Pending frames {f1} and {f2} are waiting on the board for them. Draw two distinct new directions now by running `brigadier mockup add \"<name>|<why>\" --feature \"{0}\"` twice.",
                    b.title, b.id
                );
                return Ok(Then::Lead(said, brief));
            }
            // A stopped frame's work goes on where it stopped: a direction's designer, or the build's
            // builder, whose build may also have failed: only a new pick would start it otherwise.
            "continue" => {
                let frame = frame_of(v)?;
                let f = b.frame(&frame).ok_or_else(gone)?.clone();
                if (b.agents.iter()).any(|a| a.frame == frame && stop::stopping(&a.id)) {
                    return Err("It's still stopping: continue in a moment.".into());
                }
                // One stopped while held before its first turn never had its brief: a new one starts.
                let ran = |w: &String| {
                    core::fold(&core::session_dir(data, w), true)
                        .is_ok_and(|f| !f.fold.cids.is_empty())
                };
                let stopped = |b: &Board, role: &str| {
                    (b.on(&frame, role))
                        .filter(|a| a.state == "stopped")
                        .map(|a| a.id.clone())
                };
                let (who, words) = match (f.kind.as_str(), f.state.as_str()) {
                    ("direction", "stopped") => {
                        if b.phase == "designed" {
                            b.phase = "designing".into();
                        }
                        (
                            stopped(b, "designer").filter(ran),
                            talk::go_on("designer", &f.state),
                        )
                    }
                    ("built", "stopped" | "failed") if b.phase == "building" => {
                        match b.on(&frame, "builder").map(|a| a.id.clone()) {
                            // The lead built it itself, or its builder never ran: the lead goes on.
                            Some(w) if w != b.session && ran(&w) => {
                                (Some(w), talk::go_on("builder", &f.state))
                            }
                            w => {
                                let picked = (b.picked.as_deref())
                                    .and_then(|p| b.frame(p))
                                    .ok_or_else(gone)?;
                                let line = match w {
                                    Some(ref id) if id == &b.session => {
                                        talk::go_on("builder", &f.state)
                                    }
                                    _ => super::build::order(picked, None, &dir),
                                };
                                let said = format!("Continue building {}", picked.name);
                                let cid = crate::control::new_cid();
                                let old_cid = b.build_cid.replace(cid.clone());
                                let f = b.frame_mut(&frame).ok_or_else(gone)?;
                                (f.state, f.step, f.error, f.at) =
                                    ("drawing".into(), None, None, at);
                                if let Some(a) = b.agent_mut(&b.session.clone()) {
                                    (a.state, a.line) = ("working".into(), "Building".into());
                                }
                                return Ok(Then::Build {
                                    said: Some(said),
                                    line,
                                    cid,
                                    old_cid,
                                    stop: Vec::new(),
                                });
                            }
                        }
                    }
                    _ => return Err("Nothing stopped or failed there to continue.".into()),
                };
                let f = b.frame_mut(&frame).ok_or_else(gone)?;
                (f.state, f.step, f.error, f.at) = ("drawing".into(), None, None, at);
                if let Some(a) = who.as_deref().and_then(|w| b.agent_mut(w)) {
                    let line = if a.role == "builder" {
                        "Building"
                    } else {
                        "Drawing"
                    };
                    (a.state, a.line) = ("working".into(), line.into());
                }
                return Ok(Then::Go(frame, who, words));
            }
            _ => return Err(format!("Unknown mockup verb: {verb}")),
        }
        // A steer starts its agent's turn, or joins the one it's in.
        // One held at its limit takes no message till its card is answered: it stays waiting.
        for id in tell.iter().flat_map(|(to, _)| to) {
            if let Some(a) = b.agent_mut(id).filter(|a| a.state != "waiting") {
                let line = if a.role == "builder" {
                    "Building"
                } else {
                    "Drawing"
                };
                (a.state, a.line) = ("working".into(), line.into());
            }
        }
        Ok(then)
    };
    let changed = board::update(&dir, |b| {
        let at = b.bring(on);
        let then = change(b)?;
        // The one being worked on stays so, but a build makes its own that.
        if let Some(i) = at.filter(|_| verb != "build") {
            b.swap(i);
        }
        Ok(then)
    });
    let (mut b, then) = changed.map_err(io::Error::other)?;
    if let Some(feature) = renewed {
        let (data, session) = (data.to_path_buf(), session.to_string());
        std::thread::spawn(move || super::card(&data, &session, feature));
    }
    for (to, words) in tell {
        talk::steer_as(data, Some(session), &to, &words, None);
    }
    match then {
        Then::Build {
            said,
            line,
            cid,
            old_cid,
            stop,
        } => {
            if let Some(old) = old_cid {
                super::build::unqueue(data, session, &old);
            }
            stop::stop(data, session, &stop, Vec::new());
            let said = said.unwrap_or_else(|| {
                let name = (b.picked.as_deref()).and_then(|p| b.frame(p));
                name.map_or("Build this".into(), |f| format!("Build {}", f.name))
            });
            talk::lead_build(data, session, &said, &line, &cid);
        }
        Then::Lead(said, line) => talk::lead(data, session, &said, &line),
        Then::Stop(live, back) => stop::stop(data, session, &live, back),
        Then::Go(frame, who, words) => match who {
            Some(w) => talk::steer_as(data, Some(session), &[w], &words, None),
            None => super::designers::again(data, session, &frame, &words),
        },
        Then::Retry(frames) => {
            for frame in &frames {
                if let Some(b) = board::read_on(&dir, |b| b.has(frame)) {
                    super::designers::retry(data, session, &b, frame);
                }
            }
            b = board::read(&dir).unwrap_or(b);
        }
        Then::Again(frame, words) => super::designers::again(data, session, &frame, &words),
        Then::Check(frame) => super::kept::check(data, session, &frame, true),
        Then::Nothing => {}
    }
    Ok(json!({"ok": true, "board": super::kept::enrich_board(data, &b)}))
}

/// The empty feature a lead's start writes, before any agent is up.
pub(super) fn new_board(session: &str, title: &str, brief: &str, level: u8, at: u64) -> Board {
    Board {
        id: 1,
        session: session.into(),
        title: title.into(),
        phase: "designing".into(),
        level,
        started_at: at,
        brief: brief.into(),
        ..Board::default()
    }
}

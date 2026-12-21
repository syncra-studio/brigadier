//! What the board says to its agents, and how: the user's words steered into the turn that runs, as
//! the user's own message to that worker, off the caller's thread.

use crate::attach::book::present;
use brigadier_core::board::{self, Board, Frame, Pin};
use brigadier_core::{self as core};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::path::Path;
use std::sync::Mutex;

/// How a designer ends every change.
const CHECKED: &str = "Then run `brigadier mockup look`, read the picture, fix what is off, and run `brigadier mockup done`.";

/// Whether an agent can still hear: working, between turns or held at its limit.
fn live(state: &str) -> bool {
    matches!(state, "working" | "idle" | "waiting")
}

/// The live agent drawing or building frame `frame`.
pub(super) fn live_on(b: &Board, frame: &str) -> Option<String> {
    (b.agents.iter().rev())
        .find(|a| a.frame == frame && a.role != "reviewer" && live(&a.state))
        .map(|a| a.id.clone())
}

/// The live designers.
pub(super) fn designers(b: &Board) -> Vec<String> {
    (b.agents.iter())
        .filter(|a| a.role == "designer" && live(&a.state))
        .map(|a| a.id.clone())
        .collect()
}

/// Direction `frame` drawn again for a change, till the board is finished: its frame drawing from now,
/// till `done`, which wants it looked at again, or its designer's turn ends. False: no direction
/// open to change.
pub(super) fn redraw(b: &mut Board, frame: &str) -> bool {
    let open = b.phase != "shipped";
    let Some(f) = (b.frame_mut(frame)).filter(|f| open && f.kind == "direction") else {
        return false;
    };
    if f.state != "drawing" {
        (f.state, f.step) = ("drawing".into(), None);
    }
    f.looked_at = None;
    // A build or review under way goes on.
    if b.phase == "designed" {
        b.phase = "designing".into();
    }
    true
}

/// A message sent to `session` that names elements on its board goes at once to the live agents of
/// their frames, under their own ids of its `cid`, so a retry of it never reaches them twice; a
/// direction whose designer is gone gets a new one with it. Its `parts` then say who has it, which
/// the lead reads with it.
pub(crate) fn hear(data: &Path, session: &str, parts: &mut Value, cid: &str) {
    let frames: Vec<&str> = (parts["parts"].as_array().into_iter().flatten())
        .filter(|p| p["kind"] == "element")
        .filter_map(|p| p["frame"].as_str())
        .collect();
    // Named already: a message logged before, sent again.
    if frames.is_empty() || parts["board"].is_array() {
        return;
    }
    let dir = core::session_dir(data, session);
    let mut to: Vec<String> = Vec::new();
    let mut told: Vec<Value> = Vec::new();
    let mut fresh: Vec<String> = Vec::new();
    let heard = board::update(&dir, |b| {
        // A finished feature's agents are done: the lead alone hears it.
        let mut open = frames;
        open.retain(|f| !(b.all()).any(|b| b.phase == "shipped" && b.has(f)));
        if open.is_empty() {
            return Err(String::new());
        }
        for frame in open {
            if told.iter().any(|t| t["frame"] == frame) {
                continue;
            }
            let at = b.bring(|b| b.has(frame));
            let name = b.frame(frame).map(|f| f.name.clone());
            let waits = |w: &str| b.agent(w).is_some_and(|a| a.state == "waiting");
            match live_on(b, frame) {
                // The lead itself, when it builds, hears it as its own message; one held at its
                // limit takes nothing till its card is answered: the lead hears it.
                Some(wid) if wid == session || waits(&wid) => {}
                Some(wid) => {
                    // Tried again, one that has it starts no turn: its state stays.
                    if !present(&core::session_dir(data, &wid), &under(cid, &wid)) {
                        redraw(b, frame);
                        to.push(wid.clone());
                    }
                    if let Some(a) = b.agent_mut(&wid) {
                        if to.contains(&wid) {
                            (a.state, a.line) = ("working".into(), "Reading your message".into());
                        }
                        told.push(json!({"name": a.name, "frame": frame}));
                    }
                }
                None if redraw(b, frame) => {
                    told.push(json!({"name": name, "frame": frame}));
                    fresh.push(frame.into());
                }
                None => {}
            }
            if let Some(i) = at {
                b.swap(i);
            }
        }
        Ok(())
    });
    if heard.is_err() {
        return;
    }
    let words = said(&parts["parts"]);
    steer_as(data, Some(session), &to, &words, Some(cid));
    for frame in &fresh {
        super::designers::again(data, session, frame, &words);
    }
    parts["board"] = told.into();
}

/// A message from the board's chat as its agents read it, its elements named in place.
fn said(parts: &Value) -> String {
    // A chip next to words gets a space, however the composer cut them.
    let mut words = String::new();
    for part in parts.as_array().into_iter().flatten() {
        let piece = match part["kind"] == "element" {
            true => core::message::element(part),
            false => (part.as_str().or(part["label"].as_str()).unwrap_or("")).to_string(),
        };
        let close = piece.starts_with(|c: char| c.is_whitespace() || ",.;:!?)".contains(c));
        if !(words.is_empty() || words.ends_with(char::is_whitespace) || close) {
            words.push(' ');
        }
        words.push_str(&piece);
    }
    format!(
        "The user, in the Mockups board's chat: {words}\n(An element reads as [name `selector` in frame]. Change your page for it now, before you draw anything else. {CHECKED} A question that suggests a change, like \"why not…?\" or \"could it…?\", is that change: make it. Only a question that asks nothing of your page is the lead's to answer: then end your turn, your page as it is.)"
    )
}

/// The lead's `tell <frame|drawing|latest|all> "<words>"`: to that frame's live agent, to those of
/// the feature's directions being drawn now or of its newest round, or to its every live designer.
/// A direction whose designer is gone gets a new one with it, but for `drawing` and `all`.
pub(super) fn tell(
    data: &Path,
    owner: &str,
    to: &str,
    words: &str,
    a: &super::cmd::Args,
) -> Result<String, String> {
    let dir = core::session_dir(data, owner);
    let words = format!(
        "From the lead, for the user: {words}\n(This comes before what you're drawing now: change your page for it at once, then draw any sections still missing. {CHECKED})"
    );
    let change = |b: &mut Board, to: &str| {
        if b.phase == "shipped" {
            return Err(format!("\"{}\" is finished: its agents are done.", b.title));
        }
        let directions = |on: &dyn Fn(&Frame) -> bool| -> Vec<String> {
            (b.frames.iter())
                .filter(|f| f.kind == "direction" && on(f))
                .map(|f| f.id.clone())
                .collect()
        };
        let frames = match to {
            "all" => (designers(b).iter())
                .filter_map(|id| Some(b.agent(id)?.frame.clone()))
                .collect(),
            "drawing" => directions(&|f| f.state == "drawing"),
            "latest" => {
                directions(&|f| f.round.max(1) == b.round() && b.picked.as_ref() != Some(&f.id))
            }
            named => vec![named.to_string()],
        };
        if to == "drawing" && frames.is_empty() {
            return Err(format!(
                "No direction of \"{}\" is being drawn now. `brigadier mockup tell latest \"<words>\"` changes the newest round, `brigadier mockup tell <frame> \"<words>\"` one frame, `--feature \"<title>\"` names another feature, and `brigadier mockup round` draws new directions.",
                b.title
            ));
        }
        let (mut ids, mut names) = (Vec::new(), Vec::new());
        let (mut fresh, mut held) = (Vec::new(), Vec::new());
        for frame in frames {
            let name = b.frame(&frame).map_or(frame.clone(), |f| f.name.clone());
            match live_on(b, &frame).filter(|a| a != owner) {
                Some(id) => {
                    // One held at its limit takes nothing till the user answers its card.
                    let Some(a) = b.agent_mut(&id).filter(|a| a.state != "waiting") else {
                        held.push(name);
                        continue;
                    };
                    (a.state, a.line) = ("working".into(), "Reading your message".into());
                    redraw(b, &frame);
                    ids.push(id);
                }
                // Its designer is gone: a new one starts on its page with the change.
                None if to != "drawing" && redraw(b, &frame) => fresh.push(frame),
                None => continue,
            }
            names.push(name);
        }
        if !names.is_empty() {
            return Ok((ids, names, fresh, held));
        }
        Err(if !held.is_empty() {
            "Held at its usage limit: it waits till the user answers its card.".into()
        } else if to == "drawing" {
            "The designers of the directions being drawn are still starting: tell them again in a moment.".into()
        } else {
            format!(
                "Nobody live on {to}: `brigadier mockup list` has the frames and who is on them."
            )
        })
    };
    let (_, (ids, names, fresh, held)) = board::update(&dir, |b| {
        if matches!(to, "all" | "drawing" | "latest") {
            let id = super::lead::feature(b, a)?.unwrap_or(b.id);
            return b.with(|b| b.id == id, |b| change(b, to));
        }
        let id = super::cmd::frame_id(b, to)?;
        b.with(|b| b.has(&id), |b| change(b, &id))
    })?;
    steer_as(data, Some(owner), &ids, &words, None);
    for frame in &fresh {
        super::designers::again(data, owner, frame, &words);
    }
    let held = match held.is_empty() {
        true => String::new(),
        false => format!(" Not told, held at a usage limit: {}.", held.join(", ")),
    };
    Ok(format!(
        "Told {}. They change their page now, and the board shows it.{held}",
        names.join(", ")
    ))
}

/// What a stopped agent reads when the user has it go on.
pub(super) fn go_on(role: &str) -> String {
    let what = match role {
        "designer" => {
            "Your page is as you left it: draw the sections still missing, announcing each with `brigadier mockup section`, then look at the whole page with `brigadier mockup look`, fix what is off, and finish with `brigadier mockup done`."
        }
        "builder" => {
            "Finish the build from where it stopped, as your brief says, then `brigadier mockup built <its address>`."
        }
        _ => "Pin what is left to pin, as your brief says, then end your turn.",
    };
    format!("The user stopped you, and now asks you to go on. {what}")
}

pub(super) fn comment(pin: &Pin) -> String {
    let on = pin.el.as_ref().map_or(String::new(), |e| {
        format!(" on {} `{}`", e.name, e.selector)
    });
    format!(
        "The user pinned comment {} on your frame {} at {},{}{on}: {}\nChange your page for it, then `brigadier mockup resolve {} \"<what you changed>\"`. {CHECKED}",
        pin.n,
        pin.frame,
        pin.x.round(),
        pin.y.round(),
        pin.text,
        pin.n
    )
}

pub(super) fn retry() -> String {
    "The user asked for your page again from the start. Draw it again, announcing each section, then look at it with `brigadier mockup look`, fix what is off, and finish with `brigadier mockup done`.".into()
}

pub(super) fn fix(pin: &Pin) -> String {
    let on = pin
        .el
        .as_ref()
        .map_or(String::new(), |e| format!(" ({} `{}`)", e.name, e.selector));
    format!(
        "Fix finding {} on the built screen{on}: {}\nOne pass: change the build so it matches the picked mockup there, then `brigadier mockup resolve {} \"<what you changed>\"`.",
        pin.n, pin.text, pin.n
    )
}

/// Steers `words` into each of `to`, as the user's own message: into the turn that runs, else a turn.
pub(super) fn steer(data: &Path, to: &[String], words: &str) {
    steer_as(data, None, to, words, None);
}

/// The same, each under its own id of the message `cid` it came from. A designer on `owner`'s
/// board that can't be reached is replaced by a new one with `words`, never left silent.
pub(super) fn steer_as(
    data: &Path,
    owner: Option<&str>,
    to: &[String],
    words: &str,
    cid: Option<&str>,
) {
    for wid in to {
        let (data, wid, words) = (data.to_path_buf(), wid.clone(), words.to_string());
        let owner = owner.map(String::from);
        let cid = cid.map(|c| under(c, &wid));
        std::thread::spawn(move || {
            let mut args: Vec<String> = ["send", &wid, &words, "--steer"].map(String::from).into();
            args.extend(cid.into_iter().flat_map(|c| ["--cid".into(), c]));
            // Taken, or in its log or queue: it hears it. Else it was refused or never got in.
            let heard = |v: Value| {
                let r = v["result"].as_str();
                let ok = v["ok"] == true
                    || matches!(r, Some("delivered" | "logged" | "sent" | "queued"));
                ok.then_some(()).ok_or_else(|| v.to_string())
            };
            let sent = crate::send::message(&data, &args, false);
            if let Err(e) = sent.map_err(|e| e.to_string()).and_then(heard) {
                eprintln!("brigadierd: board message to {wid}: {e}");
                if let Some(owner) = owner {
                    super::designers::unheard(&data, &owner, &wid, &words);
                }
            }
        });
    }
}

/// What a designer started again on a drawn page reads after its brief: the change its last one
/// never made.
pub(super) fn redo(change: &str) -> String {
    format!(
        "\n\nYour page is drawn already, by a designer before you: keep it and don't plan it again (if it isn't there, or only its placeholders are, draw it from step 1 with this in it). Read it and the components it uses, make this change in it now, and draw any section still missing. {CHECKED} The change:\n{change}"
    )
}

/// Agent `wid`'s own id of the message `cid`.
fn under(cid: &str, wid: &str) -> String {
    format!("{cid}-{wid}")
}

/// Lead fix messages whose `send::message` call is still in flight: `lines::pass` waits for it
/// before judging whether the message reached the log or queue.
static SENDING: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

pub(super) fn begin_send(cid: &str) {
    SENDING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(cid.into());
}

pub(super) fn end_send(cid: &str) {
    SENDING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(cid);
}

pub(super) fn sending(cid: &str) -> bool {
    SENDING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains(cid)
}

/// The owner's message to its own session, as if typed: the board's Build and its unbuilt fixes.
/// The thread shows only `said`, the user's click in a line; the lead reads `brief` after it.
pub(super) fn lead(data: &Path, session: &str, said: &str, brief: &str) {
    let parts = json!({"parts": [said], "brief": brief}).to_string();
    let (data, session, said) = (data.to_path_buf(), session.to_string(), said.to_string());
    std::thread::spawn(move || {
        let args = ["send", &session, &said, "--parts", &parts].map(String::from);
        if let Err(e) = crate::send::message(&data, &args, false) {
            eprintln!("brigadierd: board message to {session}: {e}");
        }
    });
}

/// Like `lead`, under `cid` so the board tracks that message's own turn: if sending fails or is
/// refused, its working finding reopens at once.
pub(super) fn lead_fix(data: &Path, session: &str, cid: &str, said: &str, brief: &str) {
    let parts = json!({"parts": [said], "brief": brief}).to_string();
    let (data, session, cid, said) = (
        data.to_path_buf(),
        session.to_string(),
        cid.to_string(),
        said.to_string(),
    );
    std::thread::spawn(move || {
        let args = ["send", &session, &said, "--parts", &parts, "--cid", &cid].map(String::from);
        let sent = crate::send::message(&data, &args, false);
        let ok = sent.as_ref().is_ok_and(|v| {
            v["ok"] == true
                || matches!(
                    v["result"].as_str(),
                    Some("delivered" | "logged" | "sent" | "queued")
                )
        });
        if !ok {
            if let Err(e) = sent {
                eprintln!("brigadierd: board message to {session}: {e}");
            }
            let dir = core::session_dir(&data, &session);
            let on = |b: &Board| b.pins.iter().any(|p| p.fix.as_ref() == Some(&cid));
            let _ = board::update_on(&dir, on, |b| {
                let mut reopened = false;
                for p in (b.pins.iter_mut()).filter(|p| {
                    p.kind == "finding"
                        && p.state == "working"
                        && p.fix.as_deref() == Some(cid.as_str())
                }) {
                    (p.state, p.fix) = ("open".into(), None);
                    reopened = true;
                }
                if !reopened {
                    return Err(String::new());
                }
                super::build::reviewed(b);
                Ok(())
            });
        }
        end_send(&cid);
    });
}

/// The board's agents whose Stop is under way: till their stopped turns have reported, a Continue
/// would land in a queue Stop holds, and their stopped end come after it.
static STOPPING: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

/// Whether agent `wid`'s Stop is still under way.
pub(super) fn stopping(wid: &str) -> bool {
    STOPPING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains(wid)
}

/// The user's Stop of the board's agents, as the Agents tab's; once their turns have ended, the
/// pages in `back` put back as they were when last whole.
pub(super) fn stop(data: &Path, session: &str, ids: &[String], back: Vec<String>) {
    // The lead itself, when it built, is no worker of its own.
    let ids: Vec<String> = (ids.iter())
        .filter(|w| !w.is_empty() && *w != session)
        .cloned()
        .collect();
    if ids.is_empty() && back.is_empty() {
        return;
    }
    STOPPING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .extend(ids.iter().cloned());
    let (data, session) = (data.to_path_buf(), session.to_string());
    std::thread::spawn(move || {
        let args: Vec<String> = ["workers".into(), session.clone(), "stop".into()]
            .into_iter()
            .chain(ids.iter().cloned())
            .collect();
        if !ids.is_empty()
            && let Err(e) = crate::workers::run(&data, &args)
        {
            eprintln!("brigadierd: board stop: {e}");
        }
        for w in &ids {
            let _ = crate::workers::write_ended(&data, w, false);
            while crate::workers::result_writing(w) {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
        }
        super::kept::put_back(&data, &session, &back);
        STOPPING
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|w| !ids.contains(w));
    });
}

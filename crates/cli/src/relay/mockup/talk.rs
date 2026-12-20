//! What the board says to its agents, and how: the user's words steered into the turn that runs, as
//! the user's own message to that worker, off the caller's thread.

use crate::attach::book::present;
use brigadier_core::board::{self, Board, Pin};
use brigadier_core::{self as core};
use serde_json::{Value, json};
use std::path::Path;

/// Whether an agent can still hear: working or between turns.
fn live(state: &str) -> bool {
    matches!(state, "working" | "idle")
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

/// A message sent to `session` that names elements on its board goes at once to the live agents of
/// their frames, under their own ids of its `cid`, so a retry of it never reaches them twice. Its
/// `parts` then say who has it, which the lead reads with it.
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
    let heard = board::update(&dir, |b| {
        for frame in frames {
            // The lead itself, when it builds, hears it as its own message.
            let again = told.iter().any(|t| t["frame"] == frame);
            let Some(wid) = live_on(b, frame).filter(|a| a != session && !again) else {
                continue;
            };
            let Some(a) = b.agent_mut(&wid) else {
                continue;
            };
            told.push(json!({"name": a.name, "frame": frame}));
            // Tried again, one that has it starts no turn: its state stays.
            if !present(&core::session_dir(data, &wid), &under(cid, &wid)) {
                (a.state, a.line) = ("working".into(), "Reading your message".into());
                to.push(wid);
            }
        }
        Ok(())
    });
    if heard.is_err() {
        return;
    }
    steer_as(data, &to, &said(&parts["parts"]), Some(cid));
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
        "The user, in the Mockups board's chat: {words}\n(An element reads as [name `selector` in frame]. Change what they ask in your page now. If it only asks something, the lead answers it: leave your page as it is.)"
    )
}

/// The lead's `tell <frame|all> "<words>"`: to that frame's live agent, or every live designer.
pub(super) fn tell(data: &Path, owner: &str, to: &str, words: &str) -> Result<String, String> {
    let dir = core::session_dir(data, owner);
    let (_, (ids, names)) = board::update(&dir, |b| {
        let ids = match to {
            "all" => designers(b),
            frame => (live_on(b, frame).into_iter())
                .filter(|a| a != owner)
                .collect(),
        };
        if ids.is_empty() {
            return Err(format!(
                "Nobody live on {to}: `brigadier mockup list` has the frames and who is on them."
            ));
        }
        let mut names = Vec::new();
        for a in b.agents.iter_mut().filter(|a| ids.contains(&a.id)) {
            (a.state, a.line) = ("working".into(), "Reading your message".into());
            names.push(a.name.clone());
        }
        Ok((ids, names))
    })?;
    steer(
        data,
        &ids,
        &format!(
            "From the lead, for the user: {words}\n(Change your page for it now.)"
        ),
    );
    Ok(format!(
        "Told {}. They change their page now, and the board shows it.",
        names.join(", ")
    ))
}

pub(super) fn level(level: u8) -> String {
    let how = match level {
        0 => "Level 0: redraw your page from the project's own components only, nothing new.",
        1 => {
            "Level 1: keep the project's components, and add new pieces in its style where they help."
        }
        _ => "Level 2: draw a new look, beyond the project's current design.",
    };
    format!(
        "The user moved the Mockups board's Experiment level. {how} Your frame starts again from the top: stop what you were drawing, plan its sections again with `brigadier mockup plan`, announce each as you redraw it, then finish with `brigadier mockup done`."
    )
}

pub(super) fn comment(pin: &Pin) -> String {
    let on = pin.el.as_ref().map_or(String::new(), |e| {
        format!(" on {} `{}`", e.name, e.selector)
    });
    format!(
        "The user pinned comment {} on your frame {} at {},{}{on}: {}\nChange your page for it, then `brigadier mockup resolve {} \"<what you changed>\"`.",
        pin.n,
        pin.frame,
        pin.x.round(),
        pin.y.round(),
        pin.text,
        pin.n
    )
}

pub(super) fn retry() -> String {
    "The user asked for your page again from the start. Draw it again, announcing each section, then finish with `brigadier mockup done`.".into()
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
    steer_as(data, to, words, None);
}

/// The same, each under its own id of the message `cid` it came from.
fn steer_as(data: &Path, to: &[String], words: &str, cid: Option<&str>) {
    for wid in to {
        let (data, wid, words) = (data.to_path_buf(), wid.clone(), words.to_string());
        let cid = cid.map(|c| under(c, &wid));
        std::thread::spawn(move || {
            let mut args: Vec<String> = ["send", &wid, &words, "--steer"].map(String::from).into();
            args.extend(cid.into_iter().flat_map(|c| ["--cid".into(), c]));
            if let Err(e) = crate::send::message(&data, &args, false) {
                eprintln!("brigadierd: board message to {wid}: {e}");
            }
        });
    }
}

/// Agent `wid`'s own id of the message `cid`.
fn under(cid: &str, wid: &str) -> String {
    format!("{cid}-{wid}")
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

/// The user's Stop of the board's agents, as the Agents tab's.
pub(super) fn stop(data: &Path, session: &str, ids: &[String]) {
    // The lead itself, when it built, is no worker of its own.
    let ids: Vec<String> = (ids.iter())
        .filter(|w| !w.is_empty() && *w != session)
        .cloned()
        .collect();
    if ids.is_empty() {
        return;
    }
    let (data, session) = (data.to_path_buf(), session.to_string());
    std::thread::spawn(move || {
        let args: Vec<String> = ["workers".into(), session, "stop".into()]
            .into_iter()
            .chain(ids)
            .collect();
        if let Err(e) = crate::workers::run(&data, &args) {
            eprintln!("brigadierd: board stop: {e}");
        }
    });
}

//! What the board says to its agents, and how: the user's words steered into the turn that runs, as
//! the user's own message to that worker, off the caller's thread.

use brigadier_core::board::{Board, Part, Pin};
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

/// Who a minichat line goes to: the agents of the frames its elements are in, else every live one
/// that draws or builds.
pub(super) fn addressed(b: &Board, parts: &[Part]) -> Vec<String> {
    let mut to: Vec<String> = Vec::new();
    for p in parts {
        if let Part::El(e) = p
            && let Some(a) = live_on(b, &e.frame)
            && !to.contains(&a)
        {
            to.push(a);
        }
    }
    if to.is_empty() {
        to = (b.agents.iter())
            .filter(|a| a.role != "reviewer" && live(&a.state))
            .map(|a| a.id.clone())
            .collect();
    }
    to
}

/// A minichat line as an agent reads it, its elements named in place.
pub(super) fn said(parts: &[Part]) -> String {
    // A chip next to words gets a space, however the composer cut them.
    let mut words = String::new();
    for piece in parts.iter().map(Part::read) {
        let close = piece.starts_with(|c: char| c.is_whitespace() || ",.;:!?)".contains(c));
        if !(words.is_empty() || words.ends_with(char::is_whitespace) || close) {
            words.push(' ');
        }
        words.push_str(&piece);
    }
    format!(
        "The user, in the Mockups board's chat: {words}\n(An element reads as [name `selector` in frame]. Change what they ask in your page now; your closing line goes to that chat.)"
    )
}

pub(super) fn level_line(level: u8) -> &'static str {
    match level {
        0 => "Use only our own components",
        1 => "Mix in new pieces in our style",
        _ => "Try a new look",
    }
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
        "The user moved the Mockups board's Experiment level. {how} Announce each section again as you redraw it, then finish with `brigadier mockup done`."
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
    for wid in to {
        let (data, wid, words) = (data.to_path_buf(), wid.clone(), words.to_string());
        std::thread::spawn(move || {
            let args = ["send", &wid, &words, "--steer"].map(String::from);
            if let Err(e) = crate::send::message(&data, &args, false) {
                eprintln!("brigadierd: board message to {wid}: {e}");
            }
        });
    }
}

/// The owner's message to its own session, as if typed: the board's Build and its unbuilt fixes.
pub(super) fn lead(data: &Path, session: &str, words: &str) {
    let (data, session, words) = (data.to_path_buf(), session.to_string(), words.to_string());
    std::thread::spawn(move || {
        let args = ["send", &session, &words].map(String::from);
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

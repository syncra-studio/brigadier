//! `brigadier mockup`: the Mockups board. Designers draw directions as live pages side by side in
//! a tab beside the lead's chat (`sessions/<owner>/board/`); the user steers them and picks one to
//! build.

mod app;
mod ask;
mod build;
mod cmd;
mod designers;
mod detect;
mod faults;
mod files;
mod gate;
mod kept;
mod kept_tree;
mod lead;
mod lines;
mod live;
mod plain;
mod setup;
mod stop;
mod talk;
mod words;

pub(crate) use app::{NO_TABS, OFF, board_feature, board_page, no_tab, off, tab};
pub use app::{Watch, app, started};
use brigadier_core::board::{Agent, Board};
pub(crate) use build::{awaits, unpicked_build};
pub(crate) use cmd::run as agent;
pub(crate) use designers::{ended, held, moved};
pub(crate) use lines::{builds, pass as lines};
pub(crate) use live::{AWAKE, woken};
pub(crate) use stop::ending;
pub use words::HELP;

/// A feature's card in the owner's thread, from its start: its directions, then its build. Again
/// where the user asks a whole drawing changed: its earlier place then only points down.
fn card(data: &std::path::Path, owner: &str, feature: u32) {
    note(
        data,
        owner,
        serde_json::json!({"event": "board", "card": "live", "feature": (feature > 0).then_some(feature)}),
    );
}

fn note(data: &std::path::Path, owner: &str, said: serde_json::Value) {
    // The lead's host may not be up: nothing it does brought this.
    let up = brigadier_core::load(data, owner).and_then(|s| crate::owner::ensure(data, &s));
    let note = serde_json::json!({"op": "note", "data": said});
    if let Err(e) = up.and_then(|()| crate::owner::call(data, owner, note)) {
        eprintln!("brigadierd: board line in {owner}: {e}");
    }
}

/// One of the board's agents that failed, and why: a quiet line in the owner's thread that wakes
/// nobody. A routine end says nothing there.
fn line(data: &std::path::Path, owner: &str, a: &Agent, text: &str) {
    let text = text.trim();
    if text.is_empty() {
        return;
    }
    let mut said = text.to_string();
    if said.len() > 600 {
        said.truncate(said.floor_char_boundary(600));
        said += "…";
    }
    note(
        data,
        owner,
        serde_json::json!({"event": "board", "card": "said", "name": a.name, "color": a.color,
            "frame": a.frame, "text": said, "error": true}),
    );
}

/// Tells the lead once, in one line, that a drawing is ready.
pub(super) fn notify_ready(
    data: &std::path::Path,
    owner: &str,
    title: &str,
    frame: &str,
    name: &str,
    ver: u32,
    at: u64,
) {
    let v = if ver > 1 {
        format!(" (v{ver})")
    } else {
        String::new()
    };
    let text = format!("Mockups: \"{title}\" — {frame} ({name}) is ready{v}.");
    // Not by its version: that number comes again after an older one is restored or at the cap.
    let key = format!("ready-{frame}-{at}");
    if let Err(e) = crate::workers::board_notice(data, owner, frame, &key, text) {
        eprintln!("brigadierd: board notice in {owner}: {e}");
    }
}

/// Tells the lead once, in one line, that a drawing failed.
pub(super) fn notify_failed(
    data: &std::path::Path,
    owner: &str,
    title: &str,
    frame: &str,
    name: &str,
    at: u64,
    why: &str,
) {
    let mut why = why.split_whitespace().collect::<Vec<_>>().join(" ");
    if why.len() > 240 {
        why.truncate(why.floor_char_boundary(240));
        why += "…";
    }
    let tail = if why.is_empty() {
        String::new()
    } else {
        format!(": {why}")
    };
    let text = format!("Mockups: \"{title}\" — {frame} ({name}) failed{tail}.");
    let key = format!("failed-{frame}-{at}");
    if let Err(e) = crate::workers::board_notice(data, owner, frame, &key, text) {
        eprintln!("brigadierd: board notice in {owner}: {e}");
    }
}

/// Every direction drawn, failed or stopped: the board's designing is over, and any leftover
/// unfilled second slot from a `More ideas` pair is closed out.
fn designed(b: &mut Board) {
    if b.phase != "designing" {
        return;
    }
    let unclaimed = |f: &brigadier_core::board::Frame| {
        f.kind == "direction"
            && f.state == "drawing"
            && f.url.is_empty()
            && !b.agents.iter().any(|a| a.frame == f.id)
    };
    let claimed_done = (b
        .frames
        .iter()
        .filter(|f| f.kind == "direction" && !unclaimed(f)))
    .all(|f| matches!(f.state.as_str(), "ready" | "failed" | "stopped"));
    if !claimed_done {
        return;
    }
    // `ideas` adds two empty slots at the same `at`; if neither was claimed yet, the lead hasn't
    // run. If one was claimed and finished, any leftover sibling slot goes with its gap closed.
    let pending: Vec<(String, u64)> = (b.frames.iter())
        .filter(|f| unclaimed(f))
        .map(|f| (f.id.clone(), f.at))
        .collect();
    let half_filled: Vec<String> = (pending.iter())
        .filter(|(_, at)| pending.iter().filter(|(_, other)| other == at).count() == 1)
        .map(|(id, _)| id.clone())
        .collect();
    for id in &half_filled {
        b.remove_frame(id);
    }
    if (b.frames.iter().filter(|f| f.kind == "direction"))
        .all(|f| matches!(f.state.as_str(), "ready" | "failed" | "stopped"))
    {
        b.phase = "designed".into();
    }
}

//! `brigadier mockup`: the Mockups board. Designers draw directions as live pages side by side in
//! a tab beside the lead's chat (`sessions/<owner>/board/`); the user steers them, picks one to
//! build, and a reviewer compares the build with it.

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
mod lead;
mod lines;
mod live;
mod setup;
mod stop;
mod talk;
mod words;

pub(crate) use app::{NO_TABS, OFF, board_page, no_tab, off, tab};
pub use app::{Watch, app, started};
use brigadier_core::board::{Agent, Board};
pub(crate) use cmd::run as agent;
pub(crate) use designers::{ended, held, moved};
pub(crate) use lines::pass as lines;
pub(crate) use live::woken;
pub(crate) use stop::ending;
pub(crate) use talk::hear;
pub use words::HELP;

/// A card in the owner's thread for a feature: "live" once it starts, "review" once its reviewer does.
fn card(data: &std::path::Path, owner: &str, feature: u32, card: &str) {
    let note = serde_json::json!({"op": "note",
        "data": {"event": "board", "card": card, "feature": (feature > 0).then_some(feature)}});
    let _ = crate::owner::call(data, owner, note);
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
    // The lead's host may not be up: nothing it does brought this.
    let up = brigadier_core::load(data, owner).and_then(|s| crate::owner::ensure(data, &s));
    let note = serde_json::json!({"op": "note", "data": {"event": "board", "card": "said",
        "name": a.name, "color": a.color, "frame": a.frame, "text": said, "error": true}});
    if let Err(e) = up.and_then(|()| crate::owner::call(data, owner, note)) {
        eprintln!("brigadierd: board line in {owner}: {e}");
    }
}

/// Every direction drawn, failed or stopped: the board's designing is over.
fn designed(b: &mut Board) {
    let directions = || b.frames.iter().filter(|f| f.kind == "direction");
    if b.phase == "designing"
        && directions().all(|f| matches!(f.state.as_str(), "ready" | "failed" | "stopped"))
    {
        b.phase = "designed".into();
    }
}

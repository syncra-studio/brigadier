//! `brigadier mockup`: the Mockups board. Designers draw directions as live pages side by side in
//! a tab beside the lead's chat (`sessions/<owner>/board/`); the user steers them, picks one to
//! build, and a reviewer compares the build with it.

mod app;
mod ask;
mod build;
mod cmd;
mod designers;
mod detect;
mod files;
mod gate;
mod lines;
mod live;
mod setup;
mod talk;
mod words;

pub(crate) use app::{NO_TABS, OFF, off, on_board, tab};
pub use app::{Watch, app};
use brigadier_core::board::Board;
pub(crate) use cmd::run as agent;
pub(crate) use designers::ended;
pub(crate) use lines::pass as lines;
pub use words::HELP;

/// A card in the owner's thread for the board: "live" once it starts, "review" once its reviewer does.
fn card(data: &std::path::Path, owner: &str, card: &str) {
    let note = serde_json::json!({"op": "note", "data": {"event": "board", "card": card}});
    let _ = crate::owner::call(data, owner, note);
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

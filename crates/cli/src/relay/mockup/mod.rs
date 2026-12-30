//! `brigadier mockup`: sets of designs. Every draw is a round of live pages, which one worker
//! draws and the chat has one row of, and the user has one built. Kept in `sessions/<owner>/board/`.

mod app;
mod ask;
mod build;
mod checks;
mod cmd;
mod comments;
mod designers;
mod detect;
mod gate;
mod go_on;
mod lines;
mod old;
mod pack;
mod pages;
mod plain;
mod rounds;
mod setup;
mod step;
mod stop;
mod talk;
mod words;

pub(crate) use app::{OFF, off, tab};
pub use app::{Watch, app};
use brigadier_core::board::{Agent, Board};
pub(crate) use cmd::{VALUES, run as agent};
pub(crate) use comments::pin as comment;
pub(crate) use designers::{ended, held};
pub(crate) use lines::pass as lines;
pub(crate) use plain::{AWAKE, woken};
pub(crate) use step::step;
pub(crate) use stop::{ending, pressed};
pub use words::HELP;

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

/// The user's press of Build or Stop, said in the owner's thread as a quiet line that wakes nobody.
fn press(data: &std::path::Path, owner: &str, text: &str) {
    note(
        data,
        owner,
        serde_json::json!({"event": "board", "card": "said", "name": "", "color": "", "frame": "",
            "text": text, "press": true}),
    );
}

/// Set `b` isn't being drawn any more.
fn designed(b: &mut Board) {
    if b.phase == "designing" {
        b.phase = "designed".into();
    }
}

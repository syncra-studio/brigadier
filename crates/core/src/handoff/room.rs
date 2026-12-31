//! The room a hand-off has [repo-merge D94; design rev 3 §2.6]: 80% of the fresh conversation's
//! renewal line, less what its CLI adds by itself, less the input sent after the hand-off.

use super::estimate::tokens;
use crate::{Spec, fold::Fold};

fn overhead(spec: &Spec, f: &Fold, to: &str, line: u64) -> u64 {
    // What this conversation's CLI added, when it's the same agent's; else the floor and a tenth
    // of the line for the project's files and tools.
    let measured = (f.context.as_ref())
        .and_then(|c| c["overhead"].as_u64())
        .filter(|_| to == crate::rebirth::backend(spec, f));
    // Else the newest any session measured for that agent in this folder.
    let known = || read(spec, to)[spec.cwd.as_str()].as_u64();
    (measured.or_else(known)).unwrap_or_else(|| crate::adapters::overhead::floor(to) + line / 10)
}

/// The target room, in estimated tokens, for a normal fresh start.
pub(super) fn room(spec: &Spec, f: &Fold, to: &str, model: Option<&str>, pending: &str) -> usize {
    let line = crate::rebirth::room_line(spec, f, to, model);
    let over = overhead(spec, f, to, line);
    // shortcut: a pending message's attachments aren't counted; count them once images go along.
    let room = (line * 8 / 10).saturating_sub(over) as usize;
    room.saturating_sub(tokens(pending))
}

/// The physical ceiling a hand-off may expand into when standing user rules, decisions, card
/// answers and kept lines alone exceed the normal start budget: leaves reply headroom inside the
/// destination model's real window, so decisions win over the start size rather than dropping.
pub(super) fn hard_room(
    spec: &Spec,
    f: &Fold,
    to: &str,
    model: Option<&str>,
    pending: &str,
) -> usize {
    let base = room(spec, f, to, model, pending);
    let line = crate::rebirth::room_line(spec, f, to, model);
    let over = overhead(spec, f, to, line);
    let w = crate::rebirth::window_to(spec, f, to, model);
    let ceil = w.map_or(160_000, |w| w.saturating_sub((w / 12).clamp(1_500, 12_000)));
    let hard = (ceil.saturating_sub(over) as usize).saturating_sub(tokens(pending));
    hard.max(base)
}

/// The newest overhead each folder measured for `backend`'s CLI, across the data folder's sessions
/// (a home the design left open: `agents/<backend>.overhead.json`).
fn store(spec: &Spec, backend: &str) -> std::path::PathBuf {
    (crate::data_of(spec).join("agents")).join(format!("{backend}.overhead.json"))
}

fn read(spec: &Spec, backend: &str) -> serde_json::Value {
    let text = std::fs::read(store(spec, backend)).unwrap_or_default();
    serde_json::from_slice(&text).unwrap_or_else(|_| serde_json::json!({}))
}

/// Keeps what the session's conversation measured its CLI adding, once its first reading is in,
/// for any session's renewal onto that agent in this folder.
pub fn remember(spec: &Spec, f: &Fold) {
    let Some(n) = f.context.as_ref().and_then(|c| c["overhead"].as_u64()) else {
        return;
    };
    let backend = crate::rebirth::backend(spec, f);
    let mut all = read(spec, backend);
    if all[spec.cwd.as_str()] == n {
        return;
    }
    all[spec.cwd.as_str()] = n.into();
    let path = store(spec, backend);
    // A lost write only leaves the floor's guess, which the redo rule puts right.
    let _ = std::fs::create_dir_all(path.parent().unwrap_or(&path))
        .and_then(|_| crate::write_atomic(&path, all.to_string().as_bytes()));
}

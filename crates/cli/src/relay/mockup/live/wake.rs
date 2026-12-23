use super::SERVER;
use brigadier_core::board::Board;
use std::path::Path;

/// Whether every feature is built and nothing on the board is at work: its live pages can go.
pub(in crate::relay::mockup) fn done(b: &Board) -> bool {
    b.all().all(|b| {
        b.phase == "built"
            && !(b.agents.iter()).any(|a| matches!(a.state.as_str(), "working" | "waiting"))
            && !b.frames.iter().any(|f| f.state == "drawing")
    })
}

/// Ends the shared server, the board done with it.
pub(in crate::relay::mockup) fn end(dir: &Path) {
    let _ = crate::preview::hold_on(dir, &[SERVER.into(), "--stop".into()], None);
}

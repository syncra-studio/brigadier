use super::{Agent, Board};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// The folder holding session folder `session`'s board and its pictures.
pub fn dir(session: &Path) -> PathBuf {
    session.join("board")
}
pub fn path(session: &Path) -> PathBuf {
    dir(session).join("board.json")
}

/// The board of session folder `session`, or None when it has none.
pub fn read(session: &Path) -> Option<Board> {
    let mut board: Board = serde_json::from_slice(&fs::read(path(session)).ok()?).ok()?;
    board.each(unreviewed);
    board.each(Board::old_rounds);
    Some(board)
}

/// A board saved while builds were reviewed opens as built: no reviewer, none of its findings, and
/// a builder that was only fixing those is done.
fn unreviewed(b: &mut Board) {
    if matches!(b.phase.as_str(), "reviewing" | "reviewed" | "shipped") {
        b.phase = "built".into();
        let fixing =
            |a: &Agent| a.role == "builder" && matches!(a.state.as_str(), "working" | "waiting");
        for a in b.agents.iter_mut().filter(|a| fixing(a)) {
            (a.state, a.line) = ("idle".into(), "Built".into());
        }
    }
    b.agents.retain(|a| a.role != "reviewer");
    b.pins.retain(|p| p.kind != "finding");
}

pub fn write(session: &Path, board: &Board) -> io::Result<()> {
    fs::create_dir_all(dir(session))?;
    crate::write_atomic(&path(session), &serde_json::to_vec_pretty(board)?)
}

/// The board with the feature `is` holds for on top, or as it is when none is that one.
pub fn read_on(session: &Path, is: impl Fn(&Board) -> bool) -> Option<Board> {
    let mut board = read(session)?;
    board.bring(is);
    Some(board)
}

/// Changes the board under its lock, so the user's, the agents' and Rust's own changes never undo
/// each other. `None` when the session has no board.
pub fn update<T>(
    session: &Path,
    change: impl FnOnce(&mut Board) -> Result<T, String>,
) -> Result<(Board, T), String> {
    let _lock = crate::projects::lock(&dir(session), "board.lock").map_err(|e| e.to_string())?;
    let mut board = read(session).ok_or("This chat has no Mockups board.")?;
    let busy: Vec<u32> = (board.all().filter(|b| b.busy()).map(|b| b.id)).collect();
    let out = change(&mut board)?;
    board.each(Board::list_rounds);
    board.each(|b| b.unseen = !b.busy() && (b.unseen || busy.contains(&b.id)));
    write(session, &board).map_err(|e| format!("Could not save the Mockups board: {e}"))?;
    Ok((board, out))
}

/// `update` on the feature `is` holds for, which it's given and gives back on top, while the one
/// being worked on stays so in the file.
pub fn update_on<T>(
    session: &Path,
    is: impl Fn(&Board) -> bool,
    change: impl FnOnce(&mut Board) -> Result<T, String>,
) -> Result<(Board, T), String> {
    let (mut board, (at, out)) = update(session, |b| {
        let at = b.bring(is);
        let out = change(b)?;
        if let Some(i) = at {
            b.swap(i);
        }
        Ok((at, out))
    })?;
    if let Some(i) = at {
        board.swap(i);
    }
    Ok((board, out))
}

/// Starts a feature under the same lock: `make` is given the board there was, and gives the new one.
pub fn start(
    session: &Path,
    make: impl FnOnce(Option<Board>) -> Result<Board, String>,
) -> Result<Board, String> {
    let _lock = crate::projects::lock(&dir(session), "board.lock").map_err(|e| e.to_string())?;
    let mut board = make(read(session))?;
    board.each(Board::list_rounds);
    write(session, &board).map_err(|e| format!("Could not save the Mockups board: {e}"))?;
    Ok(board)
}

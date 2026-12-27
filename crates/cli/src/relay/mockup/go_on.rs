//! Continue and Try again: a set's newest round, stopped or failed, is drawn on.

use super::build::By;
use super::designers::{DRAWING, hand, heavy, yourself};
use super::{rounds, talk, words};
use brigadier_core::board::{self, Board, Frame};
use brigadier_core::{self as core};
use std::path::Path;

/// `continue "<set or design>"`: its newest round, stopped or failed, goes on with the designs it
/// hasn't, by the worker that drew it where that can. While it's drawn that changes nothing.
/// `marked`: once the board shows it.
pub(super) fn go_on(
    data: &Path,
    owner: &str,
    to: &str,
    by: By,
    marked: impl FnOnce(),
) -> Result<String, String> {
    let _one = DRAWING.lock().unwrap_or_else(|e| e.into_inner());
    let dir = core::session_dir(data, owner);
    let old = board::read(&dir).ok_or(super::cmd::NONE)?;
    // A click names a design by its id; the chat a set first, as one of its designs may be called so.
    let titled = |b: &&Board| by == By::Chat && b.title.to_lowercase() == to.to_lowercase();
    let set = old.all().find(titled);
    let on = old.find_frame(to).filter(|_| set.is_none());
    let b = set
        .or_else(|| old.all().find(|b| on.is_some_and(|f| b.has(&f.id))))
        .ok_or_else(|| format!("No set {to}: `brigadier mockup list` has them."))?;
    let round = on.filter(|f| b.has(&f.id)).map(Frame::nth_round);
    if round.is_some_and(|r| r != b.last_round()) {
        return Err("A newer round is there, so this one stays as it is.".into());
    }
    if let Some(r) = b.going() {
        return Ok(format!("Round {} is being drawn already.", r.round));
    }
    let had = b.on("", "designer").map(|a| a.id.clone());
    if had.as_deref().is_some_and(super::stop::stopping) {
        return Err("It's still stopping: continue in a moment.".into());
    }
    let had = had.filter(|w| talk::briefed(data, owner, w) && !heavy(data, w));
    let id = b.id;
    let (b, now) = board::update_on(
        &dir,
        |b| b.id == id,
        |b| {
            let now = rounds::resume(b)?;
            // At work from now, so a Stop reaches it.
            if let Some(a) = had.as_ref().and_then(|w| b.agent_mut(w)) {
                (a.state, a.line) = ("working".into(), "Drawing".into());
            }
            Ok(now)
        },
    )?;
    marked();
    let said = (b.rounds.last())
        .map(|r| r.said.as_str())
        .filter(|s| !s.is_empty());
    let asked = said.or_else(|| {
        (b.rounds.last().is_some_and(|r| r.round == 1) && !b.brief.is_empty())
            .then_some(b.brief.as_str())
    });
    let mut say = "This round ended before it was done, and now the user asks you to go on.".into();
    // Its worker may never have heard them: a Stop can come first.
    if let Some(asked) = asked {
        say = format!("{say} What they asked of it:\n{asked}");
    }
    let began = hand(data, owner, &b, &now, had, &say, said, None);
    let click = by == By::Click;
    let done = began.and_then(|own| match own {
        // Nobody reads the brief of a click.
        Some((why, _)) if click => Err(format!("No worker could start: {why}")),
        Some((why, brief)) => Ok(yourself(&why, &brief)),
        None => Ok(words::told(&b, &now)),
    });
    if let Err(e) = &done {
        rounds::close(data, owner, id, "failed", click, e);
    }
    done
}

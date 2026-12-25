//! Which round of its set a draw is for: a new one, beside those before, or one of them, changed in
//! place. One name can be a design of several rounds, so only an id or a round says which.

use super::checks::Drawn;
use super::{drafts, pages, words};
use brigadier_core::board::{Board, Frame};
use std::fs;
use std::path::Path;

/// What one draw is for.
#[derive(Default)]
pub(super) struct Take<'a> {
    pub round: u32,
    /// The designs it names.
    pub names: Vec<String>,
    /// What its worker reads of them and the round, after the user's words.
    pub said: String,
    /// Those of them that are there, and the one it is on.
    from: Vec<&'a Frame>,
    /// None of its round is shown yet, and earlier ones are.
    fresh: bool,
}

impl<'a> Take<'a> {
    /// A set's first drawing.
    pub(super) fn first(designs: &[(&str, &str)]) -> Self {
        Take {
            round: 1,
            names: designs.iter().map(|d| d.0.to_string()).collect(),
            ..Take::default()
        }
    }

    /// A draw on set `b`, or its design `on`, that names `designs`, with `--round` as `asked`: never
    /// guessed for the chat's agent.
    pub(super) fn of(
        b: &'a Board,
        on: Option<&'a Frame>,
        designs: &[(&str, &str)],
        asked: Option<&str>,
    ) -> Result<Self, String> {
        if asked.is_some_and(|r| !matches!(r, "new" | "same")) {
            return Err("--round is new or same.".into());
        }
        // An id is that very design; a name the one this is on, else that of the round being drawn,
        // else the newest called so.
        let going = b.stage.as_ref().map(|_| b.round());
        let drawn = |q: &str| b.drafts().any(|d| drafts::alike(&d.name, q));
        let find = |q: &str| {
            if drawn(q) {
                return None;
            }
            (b.designs().find(|f| f.id == q))
                .or(on.filter(|f| drafts::alike(&f.name, q)))
                .or_else(|| going.and_then(|round| b.design(q, round)))
                .or_else(|| b.design(q, 0))
        };
        let (mut about, mut from) = (Vec::new(), Vec::new());
        for (name, why) in designs.iter().filter(|d| !d.0.is_empty()) {
            let f = find(name);
            from.extend(f);
            about.push((f.map_or(*name, |f| f.name.as_str()), *why));
        }
        from.extend(on.filter(|o| from.iter().all(|f| f.id != o.id)));
        let last = b.last_round();
        let round = match (going, asked) {
            (Some(_), Some("new")) => return Err(words::drawing(b)),
            // The user has seen some of it: only their words say whether this is another take.
            (Some(_), None) if b.drafts().next().is_some() => return Err(words::which(b)),
            (Some(round), _) => {
                // Only a new round takes in one of another round, as a take of its own beside it.
                let joins = round > last && asked.is_none();
                match from.iter().find(|f| !joins && f.nth_round() != round) {
                    Some(f) => return Err(words::elsewhere(b, f, round > last)),
                    None => round,
                }
            }
            (None, Some("new")) => last + 1,
            (None, None) if last > 0 => return Err(words::which(b)),
            (None, _) => {
                let round = from.first().map_or(last.max(1), |f| f.nth_round());
                if let Some(f) = from.iter().find(|f| f.nth_round() != round) {
                    return Err(format!(
                        "{} is in round {round} and {} in round {}: change those of one round, and the others once they are shown.",
                        from[0].name,
                        f.name,
                        f.nth_round()
                    ));
                }
                round
            }
        };
        let mut said = words::about(b, &about);
        if let (Some(f), true) = (on, about.is_empty()) {
            about.push((&f.name, ""));
        }
        let mut take = Take {
            round,
            names: about.iter().map(|d| d.0.to_string()).collect(),
            said: String::new(),
            from,
            fresh: last > 0 && round > last,
        };
        said += &take.sources(b);
        take.said = said;
        Ok(take)
    }

    /// What its worker reads of the round, where there are several: which one, and what its designs
    /// were drawn from, as its folder has one page for each name.
    fn sources(&self, b: &Board) -> String {
        let (round, newest) = (self.round, pages::newest(b));
        let mut out = match self.fresh {
            true => format!(
                "\n\nThis is a new round, round {round}. Every design of the rounds before stays in the chat as it is, whatever you change: the pages in your folder are only your working copies. Draw what is asked for here, under the same name where it is another take of a design, and leave the other pages alone."
            ),
            false if b.last_round() > 1 => {
                format!("\n\nThis changes round {round} in place. No other round changes.")
            }
            false => return String::new(),
        };
        let named = !self.from.is_empty();
        let its = b.designs().filter(|f| match (named, self.fresh) {
            (true, _) => self.from.iter().any(|o| o.id == f.id),
            (false, true) => is_newest(b, f),
            (false, false) => f.nth_round() == round,
        });
        let mut any = false;
        for f in its {
            let Some(p) = &f.path else { continue };
            if named || newest.as_deref() != Some(Path::new(p)) {
                any = true;
                out += &format!("\n- {} of round {}: {p}", f.name, f.nth_round());
            }
        }
        if any {
            out += "\nThat is the kept source of each, never to be changed. ";
            out += match b.stage {
                Some(_) => {
                    "Where you are drawing it already, go on from the page in your folder. Else, where that page is another by now, start from the kept one."
                }
                None => "Where the page in your folder is another by now, start from the kept one.",
            };
        }
        out
    }

    /// The designs a new worker finds in the chat, the newest of each name and those this is about,
    /// with the source of each that isn't in its folder, which is `newest`.
    pub(super) fn there(&self, b: &Board, newest: Option<&Path>) -> String {
        let its = |f: &&Frame| {
            !f.url.is_empty() && (is_newest(b, f) || self.from.iter().any(|o| o.id == f.id))
        };
        let mut out = String::new();
        for f in b.designs().filter(its) {
            out += &format!("\n- {}, round {}", f.name, f.nth_round());
            if let Some(p) = f.path.as_ref().filter(|p| newest != Some(Path::new(p))) {
                out += &format!(" (drawn from {p}: read it there)");
            }
        }
        out
    }

    /// Whether the comments on design or draft `f` go with it: those of its round, and on what a new
    /// round starts from. `on`: only that design's.
    pub(super) fn hears(&self, f: &Frame, on: Option<&Frame>) -> bool {
        self.from.iter().any(|o| o.id == f.id)
            || self.fresh && self.names.is_empty()
            || f.nth_round() == self.round && on.is_none_or(|o| drafts::alike(&o.name, &f.name))
    }
}

/// A new round, as `asked`, ends the one set `b` is still being drawn for: what works of it stays as the
/// user has tried it. What its worker reads of that; none when nothing ended.
pub(super) fn close(data: &Path, owner: &str, b: &Board, asked: Option<&str>) -> Option<String> {
    let seen = b.drafts().next().is_some() || b.round() <= b.last_round();
    if asked != Some("new") || b.stage.is_none() || !seen {
        return None;
    }
    pages::settle(data, owner, b.id, true);
    drafts::end(data, owner, b.id);
    Some(words::closed(b.round()))
}

fn is_newest(b: &Board, f: &Frame) -> bool {
    b.design(&f.name, 0).is_some_and(|n| n.id == f.id)
}

/// Whether `d` looks as design `f` does.
pub(super) fn looks(dir: &Path, f: &Frame, d: &Drawn) -> bool {
    super::talk::shot(dir, f).is_some_and(|p| fs::read(p).is_ok_and(|png| png == d.png))
}

/// Whether `d` is only another round's page left in the folder: it looks as it does there, not as in
/// the round being drawn, and this change doesn't name it.
pub(super) fn left(dir: &Path, b: &Board, d: &Drawn) -> bool {
    let round = b.round();
    let named = (b.stage.iter().flat_map(|s| &s.names)).any(|n| drafts::alike(n, &d.name));
    let mut others =
        (b.designs()).filter(|f| f.nth_round() != round && drafts::alike(&f.name, &d.name));
    !named
        && others.any(|f| looks(dir, f, d))
        && !b.design(&d.name, round).is_some_and(|f| looks(dir, f, d))
}

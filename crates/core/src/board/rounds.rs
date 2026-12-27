//! A set's rounds: each draw is one, holding only the designs it is about. A round that ended
//! never changes.

use super::{Board, Frame};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
#[serde(default)]
pub struct Round {
    /// From 1.
    pub round: u32,
    /// Since when it is drawn (ms).
    pub at: u64,
    /// `drawing`, `ready`, `stopped` or `failed`.
    pub state: String,
    /// Its designs' ids, in order.
    pub designs: Vec<String>,
    /// Its worker began it by itself: whatever it draws joins.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub free: bool,
}

impl Frame {
    /// Its round, from 1.
    pub fn nth_round(&self) -> u32 {
        self.round.max(1)
    }

    /// Whether the user can see it: once a look passed, also while its round is drawn on.
    pub fn seen(&self) -> bool {
        self.kind == "direction" && (self.state != "drawing" || self.good)
    }

    fn drawn_in(&self, round: u32) -> bool {
        self.kind == "direction" && self.nth_round() == round
    }
}

impl Board {
    /// The designs that can be seen, of every round.
    pub fn designs(&self) -> impl Iterator<Item = &Frame> + Clone {
        self.frames.iter().filter(|f| f.seen())
    }

    /// Every design of `round`, those still to come too.
    pub fn round_designs(&self, round: u32) -> impl Iterator<Item = &Frame> + Clone {
        self.frames.iter().filter(move |f| f.drawn_in(round))
    }

    /// The round being drawn.
    pub fn going(&self) -> Option<&Round> {
        self.rounds.iter().find(|r| r.state == "drawing")
    }

    /// The newest round; 0 before the first.
    pub fn last_round(&self) -> u32 {
        self.rounds.last().map_or(0, |r| r.round)
    }

    /// The design called `name`, in any case, in `round`; 0: the newest called so.
    pub fn design(&self, name: &str, round: u32) -> Option<&Frame> {
        let name = name.trim().to_lowercase();
        self.designs()
            .filter(|f| f.name.to_lowercase() == name)
            .filter(|f| round == 0 || f.nth_round() == round)
            .max_by_key(|f| f.nth_round())
    }

    /// Starts the next round.
    pub fn begin(&mut self, at: u64, free: bool) -> u32 {
        let round = self.last_round() + 1;
        if self.phase == "designed" {
            self.phase = "designing".into();
        }
        self.rounds.push(Round {
            round,
            at,
            state: "drawing".into(),
            designs: vec![],
            free,
        });
        round
    }

    /// Ends the round being drawn with what it has, `ready` to build from now: none is no `ready`
    /// round. The comments its worker had are done where their design was redrawn, or all were new;
    /// else open again. Which it was.
    pub fn end(&mut self, state: &str) -> Option<Round> {
        let round = self.going()?.round;
        let fresh = !self.going()?.free && self.round_designs(round).all(|f| f.from.is_none());
        self.clear(round);
        for f in self.frames.iter_mut().filter(|f| f.drawn_in(round)) {
            f.state = "ready".into();
        }
        let state = match state {
            "ready" if self.round_designs(round).next().is_none() => "failed",
            state => state,
        };
        let redrawn: Vec<String> = (self.round_designs(round))
            .filter_map(|f| f.from.clone())
            .collect();
        self.answered(|f| state == "ready" && (fresh || redrawn.iter().any(|r| r == f)));
        self.list_rounds();
        let r = self.rounds.iter_mut().find(|r| r.round == round)?;
        r.state = state.into();
        Some(r.clone())
    }

    /// The comments the set's worker has: done on the designs `done` holds for, open again on others.
    pub fn answered(&mut self, done: impl Fn(&str) -> bool) {
        let built = |f: &str| (self.frames.iter()).any(|b| b.id == f && b.kind == "built");
        for p in (self.pins.iter_mut()).filter(|p| p.state == "working" && !built(&p.frame)) {
            p.state = if done(&p.frame) { "done" } else { "open" }.into();
        }
    }

    /// Takes out what `round` has that can't be seen yet.
    pub fn clear(&mut self, round: u32) {
        (self.frames).retain(|f| !f.drawn_in(round) || f.seen());
        self.reflow();
    }

    /// Each round's designs, as its frames are.
    pub(super) fn list_rounds(&mut self) {
        for r in &mut self.rounds {
            let its = self.frames.iter().filter(|f| f.drawn_in(r.round));
            r.designs = its.map(|f| f.id.clone()).collect();
        }
    }

    /// A board from before rounds were kept: each its designs name, ended.
    pub(super) fn old_rounds(&mut self) {
        if !self.rounds.is_empty() {
            return;
        }
        for f in &mut self.frames {
            if f.kind == "direction" && f.state == "drawing" {
                let state = if f.url.is_empty() { "stopped" } else { "ready" };
                f.state = state.into();
            }
        }
        let mut all: Vec<u32> = self.designs().map(Frame::nth_round).collect();
        all.sort_unstable();
        all.dedup();
        for round in all {
            let at = self.round_designs(round).map(|f| f.at).max();
            self.rounds.push(Round {
                round,
                at: at.unwrap_or(0),
                state: "ready".into(),
                ..Round::default()
            });
        }
        self.list_rounds();
    }
}

//! A mockup's kind, from the app or a new direction, a new direction's round steps, and the
//! rounds' slots and openness that follow from them.

use super::{From, Mockup, Round, Status, Variant};
use serde::{Deserialize, Serialize};

/// What a mockup draws: the change from the app's own components (the default, and every record
/// from before kinds), or a new direction, free of them.
#[derive(Serialize, Deserialize, Clone, Copy, Default, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    #[default]
    App,
    Direction,
}

/// A new direction's round: its variants' one key screen each, the one that sets the tone, or the
/// rest of the flow in the direction the user went with, which Use then wires in.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Step {
    Direction,
    Flow,
}

impl Mockup {
    /// Round `n`'s empty slots, A, B, C… up to the count; a new direction's first is its
    /// direction round.
    pub fn round(&self, n: usize, from: Option<From>) -> Round {
        let step = (self.kind == Kind::Direction).then_some(Step::Direction);
        self.slots(n, from, self.count, step)
    }

    /// Round `n`'s `count` empty slots, A, B, C…, at `step`.
    pub fn slots(&self, n: usize, from: Option<From>, count: usize, step: Option<Step>) -> Round {
        let variants = (0..count)
            .map(|i| Variant {
                letter: ((b'A' + i as u8) as char).to_string(),
                ..Variant::default()
            })
            .collect();
        Round {
            n,
            from,
            step,
            variants,
            at: brigadier_frames::log::now_ms(),
            ..Round::default()
        }
    }

    /// It still runs, its user not done with it: starting, drawing, ready or waiting on notes.
    pub fn open(&self) -> bool {
        matches!(
            self.status,
            Status::Starting
                | Status::Drawing { .. }
                | Status::Ready { .. }
                | Status::WaitingNotes { .. }
        )
    }
}

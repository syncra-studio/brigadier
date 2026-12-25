use super::{Board, Frame};
use serde::{Deserialize, Serialize};

/// A set while it's drawn.
#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
#[serde(default, rename_all = "camelCase")]
pub struct Stage {
    /// Since when (ms).
    pub at: u64,
    /// The round being drawn, from 1; 0, as on a board from before it was kept, is the last.
    #[serde(skip_serializing_if = "super::is_zero")]
    pub round: u32,
    /// The designs to draw, where they're known before they're drawn.
    pub names: Vec<String>,
    /// Those that work already, for the user to try before the set is shown.
    pub drafts: Vec<Frame>,
}

impl Frame {
    /// Its round, from 1.
    pub fn nth_round(&self) -> u32 {
        self.round.max(1)
    }
}

impl Board {
    /// The designs shown, of every round.
    pub fn designs(&self) -> impl Iterator<Item = &Frame> + Clone {
        self.frames.iter().filter(|f| f.kind == "direction")
    }

    /// The last round shown; 0 before the first.
    pub fn last_round(&self) -> u32 {
        self.designs().map(Frame::nth_round).max().unwrap_or(0)
    }

    /// The round a page belongs to now: the one being drawn, else the one changed last, as its worker
    /// may show again after that ended.
    pub fn round(&self) -> u32 {
        match &self.stage {
            Some(s) if s.round > 0 => s.round,
            Some(_) => self.last_round().max(1),
            None => (self.designs().max_by_key(|f| f.at)).map_or(1, Frame::nth_round),
        }
    }

    /// The design shown called `name`, in any case, in `round`; 0: the newest called so.
    pub fn design(&self, name: &str, round: u32) -> Option<&Frame> {
        let name = name.trim().to_lowercase();
        self.designs()
            .filter(|f| f.name.to_lowercase() == name)
            .filter(|f| round == 0 || f.nth_round() == round)
            .max_by_key(|f| f.nth_round())
    }
}

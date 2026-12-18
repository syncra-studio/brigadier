//! A block's last reply, and the wakes that carry it on.

use super::{Open, Thread};
use crate::fold::Turn;
use serde_json::Value;

/// A row of `block`.
pub fn in_block(row: &Value, block: &str) -> bool {
    !block.is_empty() && row["turnId"] == block
}

impl Thread {
    /// A turn's own last reply: in its block, from its first row till a turn that isn't its
    /// carry-on starts, so neither a reply from before it nor one to a later steer.
    pub fn last_said(&self, turn: &str) -> Option<String> {
        let at = self.starts.iter().rposition(|s| s.0 == turn);
        let (block, from, to) = match at {
            Some(at) => {
                let (_, block, from, _) = &self.starts[at];
                let next = self.starts[at + 1..].iter().find(|s| !s.3);
                let to = next.map_or(self.items.len(), |s| s.2);
                (block.as_str(), *from, to)
            }
            // A thread folded before starts were kept: any row of its id.
            None => (turn, 0, self.items.len()),
        };
        (from..to)
            .rev()
            .map(|at| &self.items[at])
            .find(|i| i["kind"] == "message" && i["role"] == "assistant" && in_block(i, block))
            .and_then(|i| i["text"].as_str().map(String::from))
    }

    /// The block `o` its turn ended carries on for the turn `t` opens: a send-back, a message it
    /// showed already, or its agent waking on its own before it said anything [D316]. Each
    /// worker's result that wakes it is a block of its own.
    pub(super) fn resumes(&self, o: &Open, t: &Turn, back: bool, carried: bool) -> bool {
        let last = o.at + 1 == self.turns.len();
        let free = !self.held.contains_key(&o.id);
        match back {
            true => last && self.turns[o.at]["status"] == "done",
            false => last && (carried || free && t.origin == "agent" && !o.spoke),
        }
    }

    /// Subagents of `turn` not yet ended.
    pub(super) fn helpers(&self, turn: &str) -> usize {
        (self.children.values())
            .filter(|&&c| self.items[c]["turnId"] == turn)
            .count()
    }

    /// A block an ended wake left carries on for the next wake with no message between: its
    /// clock skips the idle gap, so it counts only the time its agent worked.
    pub(super) fn skip_idle(&mut self, o: &mut Open, ts: u64) {
        let ended = self.turns[o.at]["endedAt"].as_u64().unwrap_or(ts);
        o.started += ts.saturating_sub(ended);
        o.idle.push((ended, ts));
        self.turns[o.at]["startedAt"] = o.started.into();
    }
}

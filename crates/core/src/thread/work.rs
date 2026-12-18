//! A block's "Worked for" fold, only over real work: one per turn, its questions to the user kept
//! visible inside it, and the wakes that carry it on.

use super::{Open, Thread};
use crate::fold::Turn;
use serde_json::{Value, json};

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

    /// The work rows `first..=last` fold, unless none of them, kept out or hidden, did real work:
    /// thinking, an empty group or a worker's end alone opens no "Worked for".
    pub(super) fn worked(
        &self,
        id: &str,
        first: u64,
        last: u64,
        mut kept: Vec<u64>,
        denied: usize,
    ) -> Value {
        for n in first..=last {
            if let Some(r) = self.items.get(n as usize - 1)
                && r["hidden"] != true
                && matches!(
                    r["kind"].as_str(),
                    Some("mockup" | "a2ui" | "image" | "browser_handoff" | "shell" | "overnight")
                )
                && !kept.contains(&n)
            {
                kept.push(n);
            }
        }
        kept.sort_unstable();
        let real = (first..=last)
            .filter(|n| !kept.contains(n))
            .filter_map(|n| self.items.get(n as usize - 1))
            .filter(|r| r["hidden"] != true)
            .any(|r| match r["kind"].as_str().unwrap_or("") {
                "tool" | "fileChange" | "childAgent" | "approval" | "compaction" | "peer" => true,
                "team_step" | "team_still" => true,
                "team" => r["word"] == "started",
                // A reply in the fold is one a later reply followed.
                "message" => r["role"] == "assistant",
                _ => false,
            });
        match real {
            true => json!({"turnId": id, "folded": [first, last], "kept": kept, "denied": denied}),
            false => Value::Null,
        }
    }

    /// The block `o` its turn ended carries on for the turn `t` opens: a carry-on of its own, or
    /// a wake after a wake with no message between, so one block, its work only [D316].
    pub(super) fn resumes(&self, o: &Open, t: &Turn, back: bool, carried: bool) -> bool {
        let last = o.at + 1 == self.turns.len();
        let done = self.turns[o.at]["status"] == "done";
        let free = !self.held.contains_key(&o.id);
        let woke = !t.quiet
            && t.switch.is_null()
            && (t.origin == "agent" || t.origin.starts_with("result:"));
        // A worker's result never folds a block that replied, asked or showed a mockup.
        let own = t.origin == "agent" || (t.origin.starts_with("result:stopped:") && !o.spoke);
        let wakes = (self.turns[o.at + 1..].iter()).all(|x| x["summary"] == true);
        match back {
            true => last && done,
            // A stopped worker's result, let go after the turn, follows on in its block [D316].
            false => {
                last && (carried || free && own)
                    || woke && o.wake && !o.spoke && done && free && wakes
            }
        }
    }

    /// Subagents of `turn` not yet ended.
    pub(super) fn helpers(&self, turn: &str) -> usize {
        (self.children.values())
            .filter(|&&c| self.items[c]["turnId"] == turn)
            .count()
    }

    pub(super) fn push_work(&mut self, mut work: Value, ms: u64) {
        work["ms"] = ms.into();
        self.work.push(work);
    }

    /// A block an ended wake left carries on for the next wake with no message between: its
    /// clock skips the idle gap, so it counts only the time its agent worked.
    pub(super) fn skip_idle(&mut self, o: &mut Open, ts: u64) {
        let ended = self.turns[o.at]["endedAt"].as_u64().unwrap_or(ts);
        o.started += ts.saturating_sub(ended);
        self.turns[o.at]["startedAt"] = o.started.into();
    }
}

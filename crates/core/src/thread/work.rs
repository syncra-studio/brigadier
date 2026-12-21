//! A block's last reply, the wakes that carry it on, and the rows that come after its end.

use super::project::always_kept;
use super::subagents::take_in;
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

    /// The newest block that ended without a reply, with only turns nobody sees after it.
    pub(super) fn last_silent(&mut self) -> Option<Open> {
        let aside = self.aside.take();
        (self.ended.clone())
            .filter(|o| !o.quiet && !o.internal && !o.replied())
            .or(aside)
    }

    /// The ended block the turn `t` goes on in, if any: one that left no reply, for a message it
    /// showed already or its agent's next wake. A reply is a wall: work after it goes under it.
    pub(super) fn carries(&mut self, t: &Turn, carried: bool) -> Option<Open> {
        let silent = self.last_silent();
        let ended = self.ended.take();
        let done = |o: &Open| self.turns[o.at]["status"] == "done";
        let last = |o: &Open| o.at + 1 == self.turns.len();
        // An older Brigadier's send-back of a turn's reply goes on in its block [D529, D20-D22].
        if t.origin == "system" && crate::rules::sent_back(&t.text) {
            return ended.filter(|o| last(o) && done(o));
        }
        if t.quiet {
            self.aside = silent;
            return None;
        }
        let hides = |t: &Value| t["summary"] == true || t["quiet"] == true;
        let result = t.origin.starts_with("result:");
        silent.filter(|o| {
            // A limit's switch sends a failed result again in a block of its own.
            let wakes = t.origin == "agent"
                || result && o.stop.0.is_none() && (t.switch.is_null() || done(o));
            carried && last(o)
                || wakes
                    && !self.held.contains_key(&o.id)
                    && self.turns[o.at + 1..].iter().all(hides)
        })
    }

    /// Between turns, ends what no frame may ever say ended, as `interrupt` does for a turn: the
    /// subagents of an agent no longer alive, at its last output, and the blocks no wake or
    /// carry-on (`cuts`: none is due) comes for.
    pub fn unwoken(&mut self, alive: bool, cuts: bool, now: u64) {
        if self.open.is_some() {
            return;
        }
        if !alive && !self.children.is_empty() {
            self.end_children("failed", self.fold.last_out);
            self.settle_held(false);
        }
        self.settle_unwoken(cuts, now);
    }

    /// A worker's row added once its turn was over (a send whose note came just after) folds into
    /// that turn's block, as it would have a moment before. Under a reply it stays where it came.
    pub(super) fn late_row(&mut self, at: usize) {
        let row = &self.items[at];
        let turn = row["turnId"].as_str().unwrap_or("").to_string();
        let silent =
            (self.ended.as_ref()).is_some_and(|o| o.id == turn && !o.quiet && !o.replied());
        if self.open.is_some()
            || self.held.contains_key(&turn)
            || !silent
            || row["hidden"] == true
            || always_kept(row)
        {
            return;
        }
        let Some(i) = self.work.iter().position(|w| in_block(w, &turn)) else {
            return;
        };
        let shows = |n: &u64| {
            let r = &self.items[*n as usize - 1];
            r["hidden"] != true && in_block(r, &turn)
        };
        if take_in(&mut self.work[i], at as u64 + 1, shows) {
            self.sent_work = self.sent_work.min(i);
        }
    }

    /// Worker results land once no step runs, or at their turn's end (`ends`), never under a step
    /// still running; a subagent's line may run on for long and settles in place. One that comes
    /// while the agent is idle, or before its turn's first step, stays shown, out of the work fold.
    pub(super) fn land_results(&mut self, ends: bool) {
        let runs = |r: &Value| {
            matches!(r["kind"].as_str(), Some("tool" | "fileChange"))
                && matches!(r["progress"].as_str(), Some("running" | "pending"))
                && r["hidden"] != true
        };
        let busy = |o: &Open| (o.from..self.items.len()).any(|at| runs(&self.items[at]));
        if self.results.is_empty() || !ends && self.open.as_ref().is_some_and(busy) {
            return;
        }
        for (key, _, row) in std::mem::take(&mut self.results) {
            self.break_group();
            let at = self.add(row);
            key.map(|key| self.named.insert(key, at));
            // Under a pick's line its row has no turn, till a wake carries that block on.
            let turn = self.turn_id().unwrap_or_default();
            let from = self.starts.last().map_or(at, |s| s.2);
            let above = |o: &Open| {
                (from..at).all(|i| {
                    let r = &self.items[i];
                    o.above(r) || r["kind"] == "compaction"
                })
            };
            if self.open.as_ref().is_some_and(|o| !above(o)) {
                continue;
            }
            (self.open.iter_mut())
                .chain(self.held.values_mut().map(|(o, _)| o))
                .chain(&mut self.ended)
                .filter(|o| turn == o.id)
                .for_each(|o| o.kept.push(at as u64 + 1));
        }
    }

    /// Subagents of `turn` not yet ended.
    pub(super) fn helpers(&self, turn: &str) -> usize {
        (self.children.values())
            .filter(|&&c| self.items[c]["turnId"] == turn)
            .count()
    }

    /// While its turn still runs (or after it settled early with a subagent still running), keep
    /// its helper count true [D114, D118].
    pub(super) fn count_helpers(&mut self, turn: &str) {
        let at = self
            .open
            .as_ref()
            .filter(|o| o.id == turn)
            .map(|o| o.at)
            .or_else(|| {
                self.turns
                    .iter()
                    .rposition(|t| t["id"] == turn && t["helpers"].is_u64())
            });
        if let Some(at) = at {
            self.turns[at]["helpers"] = self.helpers(turn).into();
            self.changed_turns.insert(at);
        }
    }

    /// A block an ended wake left carries on for the next wake with no message between: its
    /// clock skips the idle gap, so it counts only the time its agent worked.
    pub(super) fn skip_idle(&mut self, o: &mut Open, ts: u64) {
        let ended = self.turns[o.at]["endedAt"].as_u64().unwrap_or(ts);
        o.started += ts.saturating_sub(ended);
        o.idle.push((ended, ts));
        self.turns[o.at]["startedAt"] = o.started.into();
    }

    /// Settles subagents started in `turn` when `turn` ends without finishing cleanly (graceful
    /// Stop, limit, sign-in or failure), so none spin on or hold a stopped/failed block open.
    pub(super) fn end_turn_children(&mut self, turn: &str, turn_at: usize, status: &str, ts: u64) {
        let mut ended = vec![];
        self.children.retain(|_, &mut at| {
            let mine = self.items[at]["turnId"] == turn;
            if mine {
                ended.push(at);
            }
            !mine
        });
        if ended.is_empty() {
            return;
        }
        for at in ended {
            self.items[at]["progress"] = status.into();
            self.items[at]["endedAt"] = ts.into();
            super::subagents::settle(&mut self.items[at], status);
            self.changed_items.insert(at);
        }
        self.turns[turn_at]["helpers"] = 0.into();
        self.changed_turns.insert(turn_at);
    }

    /// Visible rows of intervening quiet/summary turns (e.g. a rebirth compaction divider) between
    /// `from` and the rejoined rows move into `turn`, so the rejoined block stays contiguous and
    /// never splits into two headers.
    pub(super) fn rejoin_intervening(&mut self, from: usize, turn: &str) {
        let hidden_turn = |tid: &str| {
            self.turns
                .iter()
                .any(|t| t["id"] == tid && (t["quiet"] == true || t["summary"] == true))
        };
        for at in from..self.items.len() {
            if self.items[at]["hidden"] == true {
                continue;
            }
            let tid = self.items[at]["turnId"].as_str().unwrap_or("").to_string();
            if !tid.is_empty() && tid != turn && hidden_turn(&tid) {
                self.items[at]["turnId"] = turn.into();
                self.items[at].as_object_mut().map(|r| r.remove("after"));
                self.changed_items.insert(at);
            }
        }
    }
}

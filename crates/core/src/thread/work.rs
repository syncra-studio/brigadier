//! A block's last reply, the wakes that carry it on, and the rows that come after its end.

use super::{Open, Thread};
use crate::fold::Turn;
use serde_json::Value;

/// A row of `block`.
pub fn in_block(row: &Value, block: &str) -> bool {
    !block.is_empty() && row["turnId"] == block
}

/// A turn nobody sees: a quiet one or a summary.
pub(super) fn unseen(t: &Value) -> bool {
    t["quiet"] == true || t["summary"] == true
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

    /// The newest block the user sees that ended, with only turns nobody sees after it.
    pub(super) fn last_block(&mut self) -> Option<Open> {
        let aside = self.aside.take();
        (self.ended.clone())
            .filter(|o| !o.quiet && !o.internal)
            .or(aside)
    }

    /// The ended block the turn `t` goes on in, if any: one that left no reply, for a message it
    /// showed already or its agent's next wake. A reply is a wall: work after it goes under it,
    /// and a wake's block waits to see if it says anything, the one above aside (`settle_block`).
    pub(super) fn carries(&mut self, t: &Turn, carried: bool) -> Option<Open> {
        let above = self.aside.clone();
        let block = self.last_block();
        let ended = self.ended.take();
        let done = |o: &Open| self.turns[o.at]["status"] == "done";
        let last = |o: &Open| o.at + 1 == self.turns.len();
        // An older Brigadier's send-back of a turn's reply goes on in its block [D529, D20-D22].
        if t.origin == "system" && crate::rules::sent_back(&t.text) {
            return ended.filter(|o| last(o) && done(o));
        }
        let result = t.origin.starts_with("result:");
        let on = block.clone().filter(|o| {
            // A limit's switch sends a failed result again in a block of its own.
            let wakes = t.origin == "agent"
                || result && o.stop.0.is_none() && (t.switch.is_null() || done(o));
            !t.quiet
                && !o.replied()
                && (carried && last(o)
                    || wakes
                        && !self.held.contains_key(&o.id)
                        && self.turns[o.at + 1..].iter().all(unseen))
        });
        if on.is_none() && (t.quiet || result || matches!(t.origin.as_str(), "agent" | "system")) {
            // While a block is held, what's above it still waits.
            self.aside = block.filter(|o| !self.held.contains_key(&o.id)).or(above);
        }
        on
    }

    /// Folds block `o` as it ends, and gives the block it is in. One that a worker's result, a
    /// notice or its agent alone woke and that says nothing to the user is no block of its own: its
    /// rows and its time join the finished block above, which waits aside.
    pub(super) fn settle_block(&mut self, mut o: Open, status: &str, ts: u64) -> Open {
        let asked = |r: &Value| {
            r["turnId"] == o.id.as_str()
                && r["kind"] == "message"
                && r["role"] == "user"
                && r["origin"] != "system"
        };
        let silent = status == "done"
            && !o.replied()
            && !o.quiet
            && !o.internal
            && self.helpers(&o.id) == 0
            && !(self.items.range(o.from..self.items.len())).any(asked);
        let turns = &self.turns;
        let above = self.aside.take_if(|a| {
            silent
                && a.at < o.at
                && turns[a.at]["status"] == "done"
                && turns[a.at + 1..o.at].iter().all(unseen)
        });
        let Some(mut a) = above else {
            self.project(&mut o, Some((status, ts)));
            return o;
        };
        // Its rows go under the reply above, whose actions stay right under it.
        let since = (a.from..o.from)
            .rev()
            .find(|&at| self.items[at]["turnId"] == a.id.as_str())
            .map_or(a.from, |at| at + 1);
        for at in o.from..self.items.len() {
            if self.items[at]["turnId"] == o.id.as_str() {
                self.items[at]["turnId"] = a.id.clone().into();
            }
        }
        self.lines_rejoined(since, &a.id);
        self.rejoin_intervening(since, &a.id);
        for at in since..self.items.len() {
            if self.items[at]["turnId"] == a.id.as_str() {
                self.items[at]["after"] = true.into();
                self.changed_items.insert(at);
            }
        }
        for start in self.starts.iter_mut().filter(|s| s.1 == o.id) {
            start.1.clone_from(&a.id);
        }
        // Its clock counts what both worked, never the gaps between.
        let gaps: u64 = o.idle.iter().map(|&(a, b)| b.saturating_sub(a)).sum();
        self.skip_idle(&mut a, o.started.saturating_sub(gaps));
        a.started += gaps;
        a.idle.append(&mut o.idle);
        a.waits.append(&mut o.waits);
        a.waited += o.waited;
        a.denials.append(&mut o.denials);
        let denied = self.turns[a.at]["denied"].as_u64().unwrap_or(0)
            + self.turns[o.at]["denied"].as_u64().unwrap_or(0);
        let turn = &mut self.turns[a.at];
        turn["startedAt"] = a.started.into();
        turn["endedAt"] = ts.into();
        turn["waitedMs"] = a.waited.into();
        turn["denied"] = denied.into();
        // Nobody sees its turn: what comes before the next is the block's (`turn_id`).
        let turn = &mut self.turns[o.at];
        turn["quiet"] = true.into();
        turn["into"] = a.id.clone().into();
        for key in ["workStart", "liveFolds"] {
            turn.as_object_mut().map(|t| t.remove(key));
        }
        self.changed_turns.extend([a.at, o.at]);
        self.project(&mut a, Some((status, ts)));
        a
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

    /// Adds a worker's row to the block on screen: the open one, between turns the one still held,
    /// else the last, under its reply. It folds with that block's work whenever it came. In a turn
    /// it is a step of the run it came in; a failure, or one running on past a Stop, a row of its own.
    pub(super) fn team_row(&mut self, row: Value, ts: u64) -> usize {
        if self.open.is_some() && row["kind"] != "team_still" && row["word"] != "failed" {
            return self.step(row);
        }
        self.break_group();
        let at = self.add(row);
        if self.open.is_some() {
            return at;
        }
        let turns = &self.turns;
        let latest = |o: &Open| turns[o.at + 1..].iter().all(unseen);
        if let Some((o, _)) = self.held.values().find(|(o, _)| latest(o)) {
            let (from, id) = (o.from, o.id.clone());
            self.put_in(at, from, &id);
            return at;
        }
        // A turn nobody sees may have come after the block, which waits aside.
        let aside = self.ended.as_ref().is_some_and(|o| o.quiet || o.internal);
        let last = if aside {
            &mut self.aside
        } else {
            &mut self.ended
        };
        let Some(mut o) = last.take_if(|o| latest(o)) else {
            return at;
        };
        self.put_in(at, o.from, &o.id);
        let turn = &self.turns[o.at];
        let status = turn["status"].as_str().unwrap_or("done").to_string();
        let ended = turn["endedAt"].as_u64().unwrap_or(ts);
        self.project(&mut o, Some((&status, ended)));
        if aside {
            self.aside = Some(o);
        } else {
            self.ended = Some(o);
        }
        at
    }

    /// Row `at` in block `id`, with what came since that block began, so it stays in one piece.
    fn put_in(&mut self, at: usize, from: usize, id: &str) {
        self.items[at]["turnId"] = id.into();
        self.lines_rejoined(from, id);
        self.rejoin_intervening(from, id);
    }

    /// Only check waiting results on events that can end or hide a running step, never per delta.
    pub(super) fn land_results_on(&mut self, kind: &str, ts: u64) {
        if !self.results.is_empty()
            && matches!(
                kind,
                "tool_done" | "approval" | "resolved" | "stopped" | "exited"
            )
        {
            self.land_results(false, ts);
        }
    }

    /// Worker results land once no step runs, or at their turn's end (`ends`), never under a step
    /// still running; a subagent's line may run on for long and settles in place.
    pub(super) fn land_results(&mut self, ends: bool, ts: u64) {
        let runs = |r: &Value| {
            matches!(r["kind"].as_str(), Some("tool" | "fileChange"))
                && matches!(r["progress"].as_str(), Some("running" | "pending"))
                && r["hidden"] != true
        };
        let busy = |o: &Open| {
            (o.from..self.items.len())
                .rev()
                .any(|at| runs(&self.items[at]))
        };
        if self.results.is_empty() || !ends && self.open.as_ref().is_some_and(busy) {
            return;
        }
        for (key, _, row) in std::mem::take(&mut self.results) {
            let at = self.team_row(row, ts);
            key.map(|key| self.named.insert(key, at));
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
        let mut hidden: Option<std::collections::HashSet<&str>> = None;
        for at in from..self.items.len() {
            let row = &self.items[at];
            if row["hidden"] == true {
                continue;
            }
            let Some(tid) = row["turnId"]
                .as_str()
                .filter(|&t| !t.is_empty() && t != turn)
            else {
                continue;
            };
            let hidden = hidden.get_or_insert_with(|| {
                self.turns
                    .iter()
                    .filter(|t| unseen(t))
                    .filter_map(|t| t["id"].as_str())
                    .collect()
            });
            if hidden.contains(tid) {
                self.items[at]["turnId"] = turn.into();
                self.items[at].as_object_mut().map(|r| r.remove("after"));
                self.changed_items.insert(at);
            }
        }
    }
}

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
    /// carry-on starts, so neither a reply from before it nor one to a later steer. What it drew
    /// stands before it, in plain words.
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
        let said = (from..to)
            .rev()
            .map(|at| &self.items[at])
            .find(|i| i["kind"] == "message" && i["role"] == "assistant" && in_block(i, block))
            .and_then(|i| i["text"].as_str().map(String::from));
        let mut drew: Vec<usize> = (self.named.iter())
            .filter(|(name, at)| name.starts_with("draw:") && (from..to).contains(at))
            .map(|(_, at)| *at)
            .collect();
        drew.sort_unstable();
        let rows = (drew.iter().map(|&at| &self.items[at])).filter(|i| in_block(i, block));
        let both = [super::draw::plain(rows), said];
        let both: Vec<String> = both.into_iter().flatten().collect();
        (!both.is_empty()).then(|| both.join("\n\n"))
    }

    /// The newest block the user sees that ended, with only turns nobody sees after it.
    pub(super) fn last_block(&mut self) -> Option<Open> {
        let aside = self.aside.take();
        (self.ended.clone())
            .filter(|o| !o.quiet && !o.internal)
            .or(aside)
    }

    /// The ended block the turn `t` goes on in, if any: one that left no reply, for a message it
    /// showed already or its agent's next wake. A reply is a wall: work after it goes under it, in
    /// one block that every wake carries on till one replies.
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

    /// The turn of a worker's ask that runs long shows, whole, by the clock alone.
    pub fn lasting(&mut self, now: u64) {
        if self.fold.lasting(now) {
            self.quieten_live();
            self.project_live();
        }
    }

    /// Shows quiet block `o`, its rows hidden by quietness alone with it. Any held block settles, so
    /// only one is live.
    pub(super) fn show_quiet(&mut self, o: &mut Open) {
        o.quiet = false;
        self.settle_held_all();
        for at in std::mem::take(&mut o.quiet_hidden) {
            self.items[at].as_object_mut().map(|r| r.remove("hidden"));
            self.changed_items.insert(at);
        }
        for at in o.quiet_at..self.items.len() {
            if in_block(&self.items[at], &o.id) && self.items[at]["kind"] == "group" {
                self.recount(at);
            }
        }
        self.join_above(o);
    }

    /// The turn of a worker's ask ended on words for the user: they show, as its block's answer.
    pub(super) fn told(&mut self) {
        let Some(mut o) = self.open.take() else {
            return;
        };
        let said = |at: &usize| {
            let r = &self.items[*at];
            in_block(r, &o.id)
                && r["kind"] == "message"
                && r["role"] == "assistant"
                && r["commentary"] != true
                && (r["hidden"] != true || o.quiet_hidden.contains(at))
        };
        let last = (o.from..self.items.len()).rfind(said);
        o.answer = last.map(|at| at as u64 + 1).or(o.answer);
        if o.quiet {
            self.show_quiet(&mut o);
        }
        self.open = Some(o);
    }

    /// A block shown only now goes on from the ended one that left no reply right above it, as a
    /// wake would have (`carries`): one block, in `o`, which still runs.
    fn join_above(&mut self, o: &mut Open) {
        let asked = |r: &Value| {
            in_block(r, &o.id)
                && r["kind"] == "message"
                && r["role"] == "user"
                && r["origin"] != "system"
        };
        let alone = !self.items.range(o.from..self.items.len()).any(asked);
        let turns = &self.turns;
        let above = self.aside.take_if(|a| {
            alone
                && a.at < o.at
                && !a.replied()
                && !a.quiet
                && !a.internal
                && a.stop.0.is_none()
                && turns[a.at]["status"] == "done"
                && turns[a.at + 1..o.at].iter().all(unseen)
        });
        let Some(mut a) = above else {
            return;
        };
        for at in a.from..o.from {
            if self.items[at]["turnId"] == a.id.as_str() {
                self.items[at]["turnId"] = o.id.clone().into();
                self.items[at].as_object_mut().map(|r| r.remove("after"));
                self.changed_items.insert(at);
            }
        }
        self.lines_rejoined(a.from, &o.id);
        self.rejoin_intervening(a.from, &o.id);
        for start in self.starts.iter_mut().filter(|s| s.1 == a.id) {
            start.1.clone_from(&o.id);
        }
        if let Some(&first) = self.first_rows.get(&a.id) {
            self.first_rows.insert(o.id.clone(), first);
        }
        // Its clock counts what both worked, never the gaps between.
        let gaps = o.idle_ms();
        self.skip_idle(&mut a, o.started.saturating_sub(gaps));
        o.started = a.started + gaps;
        o.idle.splice(..0, a.idle);
        o.waits.splice(..0, a.waits);
        o.waited += a.waited;
        o.denials.splice(..0, a.denials);
        o.kept.splice(..0, a.kept);
        o.from = a.from;
        o.input |= a.input;
        let turn = &mut self.turns[o.at];
        turn["startedAt"] = o.started.into();
        turn["waitedMs"] = o.waited.into();
        turn["idleMs"] = o.idle_ms().into();
        // Nobody sees its turn: what comes before the next is the block's (`turn_id`).
        let turn = &mut self.turns[a.at];
        turn["quiet"] = true.into();
        turn["into"] = o.id.clone().into();
        self.changed_turns.extend([a.at, o.at]);
        self.drop_work(&a.id);
    }

    /// The view keeps the work it has of block `id` until its new work replaces it by turn id.
    pub(super) fn drop_work(&mut self, id: &str) {
        if let Some(i) = self.work.iter().position(|w| w["turnId"] == id) {
            self.work.remove(i);
            if i < self.sent_work {
                self.sent_work -= 1;
            }
        }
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
        self.dirty_proj.dead = !alive;
        self.sync_waits(now);
    }

    /// Adds a worker's row to the block on screen: the open one, between turns the one still held,
    /// else the last, under its reply. It folds with that block's work whenever it came. In a turn
    /// a message to one is a step of the run it came in; how they go is a row of its own.
    pub(super) fn team_row(&mut self, row: Value, ts: u64) -> usize {
        if self.open.is_some() && row["type"] == "messaged" {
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
        let turn = &mut self.turns[o.at];
        turn["startedAt"] = o.started.into();
        turn["idleMs"] = o.idle_ms().into();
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

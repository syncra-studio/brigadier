//! A block's last reply, the wakes that carry it on, and the rows that come after its end.

use super::project::above;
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

    /// The files a turn made (`rewind::made`), on the block its rows went into: its reply starts with them.
    pub(super) fn made(&mut self, item: &Value) {
        let start = self.starts.iter().rfind(|s| item["turn"] == s.0.as_str());
        let Some(at) = start.and_then(|s| self.turns.iter().rposition(|t| t["id"] == s.1.as_str()))
        else {
            return;
        };
        for k in ["files", "folders"] {
            let new = item[k].as_array().cloned().unwrap_or_default();
            let mut all = self.turns[at]["made"][k]
                .as_array()
                .cloned()
                .unwrap_or_default();
            // One made again by the block's next turn is there once.
            all.retain(|old| !new.iter().any(|n| n["path"] == old["path"]));
            all.extend(new);
            self.turns[at]["made"][k] = all.into();
        }
        self.changed_turns.insert(at);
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
        let result = t.origin.starts_with("result:");
        silent.filter(|o| {
            // A limit's switch sends a failed result again in a block of its own.
            let wakes = t.origin == "agent"
                || result && o.stop.0.is_none() && (t.switch.is_null() || done(o));
            carried && last(o)
                || wakes
                    && !self.held.contains_key(&o.id)
                    && self.turns[o.at + 1..].iter().all(unseen)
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

    /// Adds a worker's row to a block, always: `stays`, it shows with that block shut. Between turns
    /// it goes in the one still held, else the last, when that left no reply or was cut short, else
    /// one of its own under the reply, which the next wake carries on.
    pub(super) fn team_row(&mut self, row: Value, stays: bool, ts: u64) -> usize {
        self.break_group();
        if self.open.is_some() {
            let at = self.add(row);
            (self.open.iter_mut().filter(|_| stays)).for_each(|o| o.kept.push(at as u64 + 1));
            return at;
        }
        let turns = &self.turns;
        let latest = |o: &Open| turns[o.at + 1..].iter().all(unseen);
        if let Some((o, _)) = self.held.values_mut().find(|(o, _)| latest(o)) {
            stays.then(|| o.kept.push(self.items.len() as u64 + 1));
            let (from, id) = (o.from, o.id.clone());
            let at = self.add(row);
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
        let goes_on = |o: &Open| !o.replied() || self.turns[o.at]["status"] != "done";
        let own = |o: &Open| o.id.starts_with("idle:");
        let mut o = match last.take_if(|o| goes_on(o)) {
            Some(o) => o,
            None => {
                let id = format!("idle:{}", self.items.len());
                let backend = self.fold.backend.clone();
                self.new_turn(
                    &Turn {
                        id,
                        backend,
                        ..Turn::default()
                    },
                    ts,
                );
                let Some(o) = self.open.take() else {
                    return self.add(row);
                };
                self.turns[o.at]["status"] = "done".into();
                self.turns[o.at]["endedAt"] = ts.into();
                o
            }
        };
        let at = self.add(row);
        self.put_in(at, o.from, &o.id);
        if stays || own(&o) {
            o.kept.push(at as u64 + 1);
        }
        let turn = &self.turns[o.at];
        let status = turn["status"].as_str().unwrap_or("done").to_string();
        let ended = turn["endedAt"].as_u64().unwrap_or(ts);
        self.project(&mut o, Some((&status, ended)));
        // One of its own is the last block now; one that waited aside still does.
        match aside && !own(&o) {
            true => self.aside = Some(o),
            false => self.ended = Some(o),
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
    /// still running; a subagent's line may run on for long and settles in place. One that comes
    /// while the agent is idle, or before its turn's first step, stays shown with its block shut.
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
            let from = self.starts.last().map_or(self.items.len(), |s| s.2);
            let first = self.open.as_ref().is_none_or(|o| {
                (from..self.items.len()).all(|i| {
                    let r = &self.items[i];
                    let result = r["kind"] == "team" && o.kept.contains(&(i as u64 + 1));
                    above(r) || result || r["kind"] == "compaction"
                })
            });
            let at = self.team_row(row, first, ts);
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

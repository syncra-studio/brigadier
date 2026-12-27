//! One work block over every turn of one ask: a turn goes on in the last one's block when its agent
//! woke for it, or while that one still waits on something, and it says what it waits on.

use super::work::unseen;
use super::{Open, Thread};
use crate::fold::{DUE_MS, Turn};
use serde_json::{Value, json};

impl Open {
    /// How long it stood idle between its wakes, which its clock leaves out.
    pub(super) fn idle_ms(&self) -> u64 {
        self.idle.iter().map(|&(a, b)| b.saturating_sub(a)).sum()
    }
}

impl Thread {
    /// The turn the user sees last, by index.
    fn last_seen(&self) -> Option<usize> {
        self.turns.iter().rposition(|t| !unseen(t))
    }

    /// Turn `t`'s own entry, by index, with the block it goes on in.
    pub(super) fn add_turn(&mut self, t: &Turn, ts: u64) -> usize {
        let at = self.turns.len();
        let mut turn = json!({"id": t.id, "status": "running", "startedAt": ts, "endedAt": null,
            "backend": t.backend, "waitingSince": null, "waitedMs": 0, "quiet": t.quiet, "summary": t.origin == "summary"});
        if let Some(block) = self.block_for(t, ts) {
            turn["block"] = block;
        }
        if let Some(last) = self.last_seen().filter(|_| !unseen(&turn)) {
            self.set_waits(last, None);
        }
        self.dirty_proj.dead = false;
        self.turns.push(turn);
        self.changed_turns.insert(at);
        at
    }

    /// The block turn `t` goes on in, by its first turn's id: the last turn's, ended well, when its
    /// agent woke, took a message sent meanwhile, or still waits. A stopped or failed one's is over.
    fn block_for(&self, t: &Turn, ts: u64) -> Option<Value> {
        let last = &self.turns[self.last_seen()?];
        let wakes = matches!(t.origin.as_str(), "agent" | "system");
        let due = self.fold.pending.due && ts < self.fold.pending.due_at + DUE_MS;
        let on = wakes || t.origin.starts_with("result:") || t.mid || due;
        (last["status"] == "done" && (on || last["waits"].is_object() || self.waiting().is_some()))
            .then(|| last.get("block").unwrap_or(&last["id"]).clone())
    }

    /// What an ended turn waits on, by how many of each. A background command counts only while
    /// its agent lives: its end wakes that agent alone.
    fn waiting(&self) -> Option<Value> {
        let fold = &self.fold;
        let own = |id: &&String| !fold.agents.contains(*id) && !self.children.contains_key(*id);
        let jobs = fold.pending.ids.iter().filter(own).count();
        let jobs = if self.dirty_proj.dead { 0 } else { jobs };
        let (workers, subagents) = (fold.workers.len(), self.children.len());
        let you = !self.pending.is_empty() || self.worker_asks();
        (you || workers + subagents + jobs > 0)
            .then(|| json!({"workers": workers, "subagents": subagents, "jobs": jobs, "you": you}))
    }

    /// Whether the last turn's block is still open on what it waits on.
    pub(super) fn waits(&self) -> bool {
        (self.last_seen()).is_some_and(|at| self.turns[at]["waits"].is_object())
    }

    /// Says on the last turn what it waits on. Once that ended the block stays open, waiting on
    /// nothing, for as long as its wake may take: it never shuts just to open again.
    pub(super) fn sync_waits(&mut self, now: u64) {
        let Some(at) = self.last_seen() else { return };
        // A quiet turn shown only now is the last one: the one above it waits no more.
        if let Some(above) = self.turns[..at].iter().rposition(|t| !unseen(t)) {
            self.set_waits(above, None);
        }
        let (t, due) = (&self.turns[at], &self.fold.pending);
        let idle = t["status"] == "done" && t["held"] != true;
        let since = if due.due && !self.dirty_proj.dead {
            Some(due.due_at)
        } else {
            (t["waits"].is_object())
                .then(|| t["waits"]["since"].as_u64().unwrap_or(self.dirty_proj.ts))
        };
        let wake = || {
            since
                .filter(|s| now < s + DUE_MS)
                .map(|s| json!({"since": s}))
        };
        let waits = idle.then(|| self.waiting().or_else(wake)).flatten();
        self.set_waits(at, waits);
    }

    pub(super) fn set_waits(&mut self, at: usize, waits: Option<Value>) {
        let turn = &mut self.turns[at];
        if turn.get("waits") == waits.as_ref() {
            return;
        }
        match waits {
            Some(w) => turn["waits"] = w,
            None => drop(turn.as_object_mut().map(|t| t.remove("waits"))),
        }
        self.changed_turns.insert(at);
    }
}

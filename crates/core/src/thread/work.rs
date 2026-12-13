//! A block's "Worked for" fold, only over real work, and its split at a question to the user: the
//! work before it folds there, the work after its answer is a block of its own [Option A].

use super::{Open, Thread};
use crate::fold::Turn;
use serde_json::{Value, json};

/// The turn a phase's id carries on (`{turn}:a{n}` → `turn`): tool ids and subagents stay keyed by it.
pub(super) fn root(turn: &str) -> &str {
    match turn.rsplit_once(":a") {
        Some((r, n)) if !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()) => r,
        _ => turn,
    }
}

/// A row of `block`, or of a phase of it after a question was answered.
pub fn in_block(row: &Value, block: &str) -> bool {
    let id = row["turnId"].as_str().unwrap_or("");
    !id.is_empty() && root(id) == root(block)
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
        kept: Vec<u64>,
        denied: usize,
    ) -> Value {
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
    /// a wake after a wake with no message between, so one block, its work only [D316, Option A].
    pub(super) fn resumes(&self, o: &Open, t: &Turn, back: bool, carried: bool) -> bool {
        let last = o.at + 1 == self.turns.len();
        let done = self.turns[o.at]["status"] == "done";
        let free = !self.held.contains_key(&o.id);
        let woke = !t.quiet
            && t.switch.is_null()
            && (t.origin == "agent" || t.origin.starts_with("result:"));
        let own = t.origin == "agent" || t.origin.starts_with("result:stopped:");
        let wakes = (self.turns[o.at + 1..].iter()).all(|x| x["summary"] == true);
        match back {
            true => last && done,
            // A stopped worker's result, let go after the turn, follows on in its block [D316].
            false => last && (carried || free && own) || woke && o.wake && done && free && wakes,
        }
    }

    /// Subagents of `turn`, or of a phase of it, not yet ended.
    pub(super) fn helpers(&self, turn: &str) -> usize {
        let of = root(turn);
        (self.children.values())
            .filter(|&&c| root(self.items[c]["turnId"].as_str().unwrap_or("")) == of)
            .count()
    }

    pub(super) fn push_work(&mut self, mut work: Value, ms: u64) {
        work["ms"] = ms.into();
        self.work.push(work);
    }

    /// A held turn by its id or a phase's of it.
    pub(super) fn held_key(&self, turn: &str) -> Option<String> {
        self.held.keys().find(|k| root(k) == root(turn)).cloned()
    }

    /// A question to the user at row `q` closes its block's work so far: folded above it, timed
    /// till now, never stretched over the wait or the work its answer starts.
    pub(super) fn close_phase(&mut self, q: usize, ts: u64) {
        let row = &self.items[q];
        let Some(o) = (self.open.as_ref())
            .filter(|o| !o.phase_closed && row["held"] != true && row["turnId"] == o.id.as_str())
        else {
            return;
        };
        let n = q as u64 + 1;
        let denied = (self.items.range(o.from..q))
            .filter(|r| r["kind"] == "approval" && r["decision"] == "denied")
            .count()
            + o.denied;
        let work = match (o.input, o.first) {
            (true, Some(first)) => self.worked(&o.id, first, n - 1, o.kept_till(n), denied),
            _ => Value::Null,
        };
        let waited = o.waited + o.wait.map_or(0, |since| ts.saturating_sub(since));
        let ms = ts.saturating_sub(o.started).saturating_sub(waited);
        let turn = &mut self.turns[o.at];
        turn["waitedMs"] = waited.into();
        turn["status"] = "done".into();
        turn["endedAt"] = ts.into();
        turn["waitingSince"] = Value::Null;
        turn["denied"] = denied.into();
        self.changed_turns.insert(o.at);
        if !work.is_null() {
            self.push_work(work, ms);
        }
        let o = self.open.as_mut().unwrap();
        (o.phase_closed, o.wake, o.wait, o.waited) = (true, false, None, waited);
    }

    /// The question its closed block asked was answered (`at`, when known, is its row): what the
    /// agent does next is a block of its own, under the question, timed from now.
    pub(super) fn reopen(&mut self, at: Option<usize>, ts: u64) {
        if at.is_some_and(|at| self.items[at]["kind"] != "question") {
            return;
        }
        let Some(o) = self.open.as_mut().filter(|o| o.phase_closed) else {
            return;
        };
        o.phase += 1;
        let id = format!("{}:a{}", root(&o.id), o.phase);
        let at = self.turns.len();
        self.turns.push(
            json!({"id": id, "status": "running", "startedAt": ts, "endedAt": null,
            "backend": o.backend, "waitingSince": null, "waitedMs": 0, "quiet": o.quiet, "summary": false}),
        );
        self.changed_turns.insert(at);
        *o = Open {
            id,
            at,
            from: self.items.len(),
            started: ts,
            input: true,
            first: None,
            answer: None,
            group: None,
            groups: 0,
            wait: None,
            waited: 0,
            kept: vec![],
            denied: 0,
            phase_closed: false,
            wake: false,
            ..o.clone()
        };
    }

    /// A block an ended wake left carries on for the next wake with no message between: its
    /// clock skips the idle gap, so it counts only the time its agent worked.
    pub(super) fn skip_idle(&mut self, o: &mut Open, ts: u64) {
        let ended = self.turns[o.at]["endedAt"].as_u64().unwrap_or(ts);
        o.started += ts.saturating_sub(ended);
        self.turns[o.at]["startedAt"] = o.started.into();
    }
}

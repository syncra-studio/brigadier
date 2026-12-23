//! A turn's wait on its user or its lead, and a request that waits again.

use super::Thread;
use serde_json::Value;

impl Thread {
    /// The turn of the request at row `at` waits from `ts`, on its lead alone (`waitsOnLead`) till
    /// one waits on the user.
    pub(super) fn turn_waits(&mut self, at: usize, ts: u64) {
        let lead = self.items[at]["to"] == "parent";
        let turn = self.items[at]["turnId"].as_str().unwrap_or("").to_string();
        // Or the turn held for the subagent that asks: it waits on the user as a running one [D128].
        let held = self.held.get_mut(&turn).map(|(o, _)| o);
        let open = self.open.as_mut().or(held);
        if let Some(o) = open.filter(|o| o.wait.is_none() || !lead) {
            let since = *o.wait.get_or_insert(ts);
            self.turns[o.at]["waitingSince"] = since.into();
            self.turns[o.at]["waitsOnLead"] = lead.into();
            self.changed_turns.insert(o.at);
        }
    }

    /// An answer its agent refused: its request waits again, where the fold kept it open.
    pub(super) fn refused(&mut self, cid: &str, ts: u64) {
        let Some(at) = self.claims.get(cid).map(|c| c.0) else {
            return;
        };
        let id = self.items[at]["request"]["id"].as_str().unwrap_or("");
        let asked = (self.fold.turn.as_ref()).and_then(|t| t.asks.get(id));
        let Some(to) = asked.map(|r| r["to"].clone()) else {
            return;
        };
        self.claims.remove(cid);
        match self.items[at]["kind"] == "approval" {
            true => self.items[at]["decision"] = Value::Null,
            false => self.items[at]["withdrawn"] = false.into(),
        }
        self.changed_items.insert(at);
        self.pending.push(at);
        self.pending.sort_unstable();
        self.pending_changed = true;
        // Brigadier's own yes: the request is its answerer's now, no longer hidden.
        if self.items[at]["to"] == "brigadier" {
            return self.handed_on(at, &to, ts);
        }
        self.agent_waits(at, true);
        if self.items[at]["to"] != "review" {
            self.turn_waits(at, ts);
        }
    }
}

//! A delete Brigadier couldn't prove safe, as the thread shows it.

use super::Thread;
use serde_json::Value;

impl Thread {
    /// A delete Brigadier read the paths of (fold `asks.rs`) and leaves to its answerer.
    pub(super) fn removal(&mut self, item: &Value, ts: u64) {
        let id = item["id"].as_str().unwrap_or("");
        let asked = self.fold.turn.as_ref().and_then(|t| t.asks.get(id));
        if let Some(to) = asked.map(|r| r["to"].clone()) {
            self.let_go(id, &to, ts);
        }
    }

    /// Its row shows, as if it had asked just now. Or one from before Brigadier read deletes, as
    /// `to` answers it: its row shows that.
    pub(super) fn let_go(&mut self, id: &str, to: &Value, ts: u64) {
        let held = (self.pending.iter().copied()).find(|&at| {
            let r = &self.items[at];
            r["request"]["id"] == id && r["request"]["safety"] == true && r["to"] == "brigadier"
        });
        let Some(at) = held.filter(|_| *to != "brigadier") else {
            return;
        };
        self.handed_on(at, to, ts);
    }

    /// Brigadier's own hidden request at row `at` shows, waiting on `to`.
    pub(super) fn handed_on(&mut self, at: usize, to: &Value, ts: u64) {
        if let Some(r) = self.items[at].as_object_mut() {
            r.remove("hidden");
            r.remove("to");
        }
        self.pending_changed = true;
        self.changed_items.insert(at);
        self.break_group();
        self.waits_on(at, to.as_str().filter(|t| *t == "parent"), ts);
    }
}

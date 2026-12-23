//! A message's bubble inside the running turn: a steer, or one its CLI took in after the first.
use super::{Open, Thread};
use serde_json::{Value, json};

impl Thread {
    /// The bubble of a message the open turn took in after its first: the user's or a peer's.
    pub(super) fn joined_bubble(
        &mut self,
        origin: &str,
        text: &Value,
        parts: &Value,
        ts: u64,
        cid: &Value,
    ) {
        // A worker's result taken into the running turn: how its run ended, there, once.
        if let Some(rest) = origin.strip_prefix("result:") {
            self.result_row(rest, cid.as_str().unwrap_or(""), ts, ts);
            return;
        }
        // A widget's or drawing's answer shows on its row alone, under its message's id.
        if crate::answer::is(parts) {
            self.cids.insert(cid.as_str().unwrap_or("").into());
            return;
        }
        let peer = origin.strip_prefix("peer:");
        if (origin != "user" && peer.is_none()) || parts["handoff"] == true {
            return;
        }
        let mut row = json!({"kind": "message", "role": "user", "text": text,
            "streaming": false, "origin": "user", "sentAt": ts, "cid": cid,
            "files": parts["files"], "draft": parts});
        if let Some(from) = peer {
            row = Self::peer_item(from, text.as_str().unwrap_or(""), ts, cid);
        }
        row["steer"] = true.into();
        self.steered(row);
    }

    /// A steer's bubble goes in where it's sent, under the step still running: the CLI takes it as
    /// that step ends, so the steps stay where they ran and the bubble sits where the CLI took it.
    /// It stays where it arrived, never folded, the user's as another session's [D332, D548, D195].
    pub(super) fn steered(&mut self, row: Value) {
        self.kept_row(row);
    }

    /// A step's row moves to the turn's end under a new id, its old row hidden: what finds it by
    /// tool id finds the new one. Its own visibility comes along unhidden.
    pub(super) fn move_down(&mut self, at: usize) {
        let mut row = self.items[at].clone();
        self.hide(at);
        self.changed_items.insert(at);
        for key in ["id", "n", "turnId", "hidden"] {
            row.as_object_mut().map(|o| o.remove(key));
        }
        if let Some(g) = self.member.remove(&at) {
            self.recount(g);
        }
        let moved = self.step(row);
        (self.keys.values_mut().chain(self.children.values_mut()))
            .filter(|v| **v == at)
            .for_each(|v| *v = moved);
    }

    /// A carried steer whose earlier turn replied before taking it: hide the optimistic steer
    /// bubble in that ended turn (re-projecting it) so the new block draws the message at its top.
    pub(super) fn move_carried_steer(&mut self, cid: &str, prev: Option<Open>, ts: u64) -> bool {
        let floor = (self.turns.iter().rev())
            .find(|t| !super::work::unseen(t) && t["id"] != cid)
            .and_then(|t| t["id"].as_str())
            .and_then(|id| self.first_rows.get(id).copied())
            .unwrap_or_else(|| self.items.len());
        let found = (floor..self.items.len()).rev().find(|&at| {
            let r = &self.items[at];
            r["kind"] == "message"
                && r["steer"] == true
                && r["hidden"] != true
                && r["cid"] == cid
                && r["turnId"] != cid
        });
        let Some(at) = found else {
            return false;
        };
        let tid = self.items[at]["turnId"].as_str().unwrap_or("").to_string();
        self.hide(at);
        self.changed_items.insert(at);
        if let Some(mut prev) = prev.filter(|o| o.id == tid) {
            let status = self.turns[prev.at]["status"]
                .as_str()
                .unwrap_or("done")
                .to_string();
            let ended = self.turns[prev.at]["endedAt"].as_u64().unwrap_or(ts);
            self.project(&mut prev, Some((&status, ended)));
        }
        true
    }
}

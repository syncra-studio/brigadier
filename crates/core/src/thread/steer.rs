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
        // A drawing's answer shows on its row alone, under its message's id.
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

    /// Steers a new block's agent has still to take in, their earlier turn over: each bubble leaves
    /// that ended turn (`prev`), to be drawn again where its agent takes it, in that order. `cid`
    /// is the message the block opens with.
    pub(super) fn move_carried_steers(&mut self, cid: &str, prev: Option<Open>, ts: u64) {
        let waiting = self.fold.waiting.iter().filter_map(|w| w.cid.clone());
        let cids: Vec<String> = waiting.chain([cid.to_string()]).collect();
        self.take_back(&cids, prev, ts);
    }

    /// A steer its agent never read leaves the thread; whether `cid` was one's.
    pub(super) fn refused_steer(&mut self, cid: &str, ts: u64) -> bool {
        self.take_back(&[cid.to_string()], self.ended.clone(), ts)
    }

    /// These steers' bubbles go, and their ids with them, so the thread no longer says it has them;
    /// their ended turn (`prev`) is shaped again. Whether any was there.
    fn take_back(&mut self, cids: &[String], prev: Option<Open>, ts: u64) -> bool {
        let (mut went, mut shape) = (false, false);
        for cid in cids {
            let bubble = |r: &Value| {
                r["kind"] == "message" && r["steer"] == true && r["cid"] == cid.as_str()
            };
            let known = self.cids.contains(cid);
            let Some(at) = known.then(|| self.items.iter().rposition(bubble)).flatten() else {
                continue;
            };
            self.cids.remove(cid);
            self.items[at].as_object_mut().map(|r| r.remove("cid"));
            self.hide(at);
            self.changed_items.insert(at);
            shape |= (prev.as_ref()).is_some_and(|o| self.items[at]["turnId"] == o.id.as_str());
            went = true;
        }
        if let Some(mut prev) = prev.filter(|_| shape) {
            let turn = &self.turns[prev.at];
            let status = turn["status"].as_str().unwrap_or("done").to_string();
            let ended = turn["endedAt"].as_u64().unwrap_or(ts);
            self.project(&mut prev, Some((&status, ended)));
        }
        went
    }
}

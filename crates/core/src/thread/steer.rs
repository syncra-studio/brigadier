//! A message's bubble inside the running turn: a steer, or one its CLI took in after the first.
use super::Thread;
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
            self.result_row(rest, cid.as_str().unwrap_or(""), ts);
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

    /// Keeps a substantive assistant reply right before a mid-turn steer or question out of the
    /// turn's work fold, so what the user replied to never disappears when the turn settles.
    pub(super) fn retain_reply(&mut self, before_question: bool, before_at: usize) {
        let Some(answer) = self.open.as_ref().and_then(|o| o.answer) else {
            return;
        };
        let idx = answer as usize - 1;
        if idx >= before_at || idx >= self.items.len() {
            return;
        }
        let row = &self.items[idx];
        if row["kind"] != "message" || row["role"] != "assistant" || row["hidden"] == true {
            return;
        }
        // Only retain if no real work ran between this reply and the steer/question.
        let direct = (idx + 1..before_at).all(|i| {
            let r = &self.items[i];
            r["hidden"] == true
                || matches!(r["kind"].as_str(), Some("reasoning" | "compaction"))
                || (r["kind"] == "group" && r["steps"].as_array().is_some_and(Vec::is_empty))
        });
        if !direct {
            return;
        }
        let text = row["text"].as_str().unwrap_or("").trim();
        if text.is_empty() {
            return;
        }
        let keep = if before_question {
            true
        } else {
            let len = text.chars().count();
            let interim =
                len < 120 && (text.ends_with(':') || text.ends_with('…') || text.ends_with("..."));
            !interim && (len >= 120 || text.contains('\n'))
        };
        if keep
            && let Some(o) = self.open.as_mut()
            && !o.kept.contains(&answer)
        {
            o.kept.push(answer);
        }
    }

    /// A steer's bubble goes in where it's sent, under the step still running: the CLI takes it as
    /// that step ends, so the steps stay where they ran and the bubble sits where the CLI took it.
    /// It stays where it arrived, never folded, the user's as another session's [D332, D548, D195].
    pub(super) fn steered(&mut self, row: Value) {
        if row["kind"] == "message" && row["role"] == "user" {
            self.retain_reply(false, self.items.len());
        }
        self.kept_row(row);
    }

    /// A step's row moves to the turn's end under a new id, its old row hidden: what finds it by
    /// tool id finds the new one. Its own visibility comes along unhidden.
    pub(super) fn move_down(&mut self, at: usize) {
        let mut row = self.items[at].clone();
        self.items[at]["hidden"] = true.into();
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
}

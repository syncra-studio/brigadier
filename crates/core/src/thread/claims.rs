//! The user's answer to a drawing an agent showed them: one answer each, on its row once logged,
//! open again when its agent never took it, and the same one sent again. An old chat's widget
//! keeps the one it had, in its words (`a2ui`).

use super::Thread;
use crate::answer;
use serde_json::{Value, json};
use std::io;

/// The notes these rows fold: their agent's, and a Recover's word on an answer.
pub(super) fn noted(item: &Value) -> bool {
    matches!(
        item["event"].as_str(),
        Some("a2ui" | "app" | "draw" | "suggest" | "confirmed")
    )
}

impl Thread {
    /// Whether the answer in `parts` may still go: one answer each. Gives its button's words.
    /// `retry_of` names the answer already recorded when its own message goes again.
    pub fn check_answer(
        &self,
        parts: &Value,
        retry_of: Option<&str>,
    ) -> io::Result<Option<String>> {
        let row = answer::target(parts)
            .and_then(|name| self.items.get(*self.named.get(&name)?))
            .filter(|row| row["hidden"] != true)
            .ok_or_else(|| io::Error::other("What this answers is no longer in the chat."))?;
        if row["answer"].is_object() {
            return match retry_of.is_some_and(|cid| row["answer"]["cid"] == cid) {
                true => Ok(None),
                false => Err(io::Error::other(answer::ANSWERED)),
            };
        }
        if row["kind"] != "drawing" {
            // Only a message that carried one may go again.
            return match retry_of {
                Some(_) => Ok(None),
                None => Err(io::Error::other("This can't be answered anymore.")),
            };
        }
        let submitted = &parts[crate::draw::KEY];
        crate::draw::check_answer(row, submitted)?;
        let ask = row["ask"].as_str().filter(|_| submitted["skip"] != true);
        Ok(ask.map(String::from))
    }

    pub(super) fn answer_note(&mut self, item: &Value) {
        match item["event"].as_str() {
            Some("a2ui") => self.a2ui_note(item),
            Some("app") => self.app_note(item),
            Some("draw") => self.draw_note(item),
            Some("suggest") => self.suggested(item),
            // A Recover's word on an answer: its agent took it, or it went inside another input.
            _ => {
                let cid = item["cid"].as_str().unwrap_or("");
                let taken = item["as"].is_string() || item["error"].is_null();
                if taken && self.claim(cid).is_some() {
                    self.delivered(cid);
                }
            }
        }
    }

    /// Whether the turn a note names still runs, so what it shows may go in.
    pub(super) fn showing(&self, item: &Value) -> bool {
        let turn = self.fold.turn.as_ref();
        turn.is_some_and(|t| item["turn"] == t.id.as_str() && !t.held && !t.stopping)
    }

    /// The row an answer not yet delivered is on.
    fn claim(&self, cid: &str) -> Option<usize> {
        let at = self.claims.get(cid)?.0;
        self.answerable(at).then_some(at)
    }

    /// Whether the row at `at` is one these answers go to, not a question's or an approval's.
    pub(super) fn answerable(&self, at: usize) -> bool {
        matches!(self.items[at]["kind"].as_str(), Some("a2ui" | "drawing"))
    }

    /// The user's answer is on its row once logged, till its agent refuses it (`withdraw_answer`).
    pub(super) fn submission(&mut self, item: &Value) {
        self.unsuggest();
        let parts = &item["parts"];
        let Some(&at) = answer::target(parts)
            .filter(|_| item["origin"] == "user")
            .and_then(|name| self.named.get(&name))
        else {
            return;
        };
        let cid = item["cid"].as_str().unwrap_or("").to_string();
        if item["ack"] == true {
            self.acking.insert(cid.clone());
        }
        // The same answer sent again takes the place of the one its agent never took.
        let old = (self.claims.iter()).find(|(_, (row, _))| *row == at);
        if let Some(old) = old.map(|(cid, _)| cid.clone()) {
            self.withdraw_answer(&old);
        }
        // Sent again, it keeps the id it was first answered under: the lock knows its retry by it.
        let first = item["retry_of"].as_str().unwrap_or(&cid);
        if self.items[at]["kind"] == "drawing" {
            let mut answer =
                json!({"cid": first, "kind": "skipped", "at": item["ts"], "delivered": false});
            super::draw::answered(&mut answer, item);
            self.items[at]["answer"] = answer;
        } else {
            self.a2ui_answered(at, item);
        }
        self.changed_items.insert(at);
        self.claims.insert(cid, (at, Value::Null));
    }

    pub(super) fn answer_delivered(&mut self, at: usize) {
        if let Some(answer) = self.items[at].get_mut("answer") {
            answer["delivered"] = true.into();
            self.changed_items.insert(at);
        }
    }

    /// An answer its agent never took (refused, or stopped before it ran) leaves its row open
    /// again, as it was.
    pub(super) fn withdraw_answer(&mut self, cid: &str) {
        let Some(at) = self.claim(cid) else {
            return;
        };
        self.claims.remove(cid);
        if self.items[at]["kind"] == "a2ui" {
            self.a2ui_undo(at, cid);
        } else if let Some(row) = self.items[at].as_object_mut() {
            row.remove("answer");
        }
        self.changed_items.insert(at);
    }

    /// Takes back each answer the status fold says its agent never confirmed: refused, its agent
    /// gone before it read it, or a Recover that couldn't tell. One sent again inside another input
    /// (`as`) stays.
    pub(super) fn answers_refused(&mut self) {
        let refused = |cid: &&String| self.fold.answer_refused(cid);
        let gone: Vec<_> = self.claims.keys().filter(refused).cloned().collect();
        for cid in gone {
            self.withdraw_answer(&cid);
        }
    }
}

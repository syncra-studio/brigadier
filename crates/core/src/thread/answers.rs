//! The answers to the user's own messages stay out of their block's work fold [D57].

use super::{Open, Thread};
use crate::fold::{NO_REPLY, no_words};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::borrow::Cow;
use std::collections::BTreeSet;

/// Could still become `no_words`: every complete word is `NO_REPLY`, and any trailing fragment
/// is a prefix of it.
fn maybe_no_words(text: &str) -> bool {
    let mut words = text.split_whitespace().peekable();
    while let Some(w) = words.next() {
        let whole = words.peek().is_some() || text.ends_with(char::is_whitespace);
        if whole && w != NO_REPLY || !whole && !NO_REPLY.starts_with(w) {
            return false;
        }
    }
    true
}

#[derive(Default, Clone, Serialize, Deserialize)]
pub(super) struct Answers {
    /// The first message its running turn took, by `n`.
    asked: Option<u64>,
    /// One came after the request that opened its block, whoever made that.
    followed: bool,
    /// The last reply of each turn that took some and ended well, by `n`.
    replies: Vec<u64>,
    /// Its block's answer before the running turn: what a turn that leaves no reply goes back to.
    #[serde(default)]
    before: Option<u64>,
    /// Streamed text not shown yet: so far it may be only the marker of no reply.
    #[serde(default)]
    unsaid: String,
    /// Replies its agent suggests to the answer its running turn ends on.
    #[serde(default)]
    pub(super) suggested: Vec<Value>,
}

impl Open {
    /// It left something for the user to read, a wall nothing above changes after.
    pub(super) fn replied(&self) -> bool {
        self.spoke || self.answer.is_some()
    }

    /// Another turn carries it on; a cut's carry-on is still the turn it cut.
    pub(super) fn woke(&mut self) {
        if !self.cut() {
            self.answers.before = self.answer;
            self.answers.suggested.clear();
        }
    }

    /// Its running turn ended: its last reply answers the user's messages it took, when it ended
    /// well. A cut one's are its carry-on's to answer.
    pub(super) fn answered(&mut self, done: bool) {
        let asked = if self.cut() {
            None
        } else {
            self.answers.asked.take()
        };
        let reply = self.answer.filter(|&a| asked.is_some_and(|n| a > n));
        self.answers.replies.extend(reply.filter(|_| done));
    }

    /// `n` of its rows before its last reply that stay out of its work fold, those answers too
    /// once it was followed up: till then the block's answer is its last reply [D118].
    pub(super) fn kept_till(&self, answer: u64) -> Vec<u64> {
        let replies = self
            .answers
            .replies
            .iter()
            .filter(|_| self.answers.followed);
        let kept: BTreeSet<u64> = self.kept.iter().chain(replies).copied().collect();
        kept.range(..answer).copied().collect()
    }
}

impl Thread {
    /// The agent's text as it shows. None while it may be, or is, only `NO_REPLY` or white space: no
    /// row. A turn that isn't the user's leaves its block no answer then; the user's keeps its last.
    pub(super) fn shows<'a>(&mut self, item: &'a Value, kind: &str) -> Option<Cow<'a, Value>> {
        let Some(o) = self.open.as_mut() else {
            return Some(Cow::Borrowed(item));
        };
        let text = item["text"].as_str().unwrap_or("");
        let mut held = std::mem::take(&mut o.answers.unsaid);
        if kind.is_empty() {
            return Some(if !no_words(&held) {
                Cow::Owned(json!({"text": held}))
            } else {
                Cow::Borrowed(item)
            });
        }
        let Some(t) = self.fold.turn.as_ref() else {
            return Some(Cow::Borrowed(item));
        };
        if kind == "text_delta" && self.streaming.is_none() {
            held += text;
            if maybe_no_words(&held) {
                o.answers.unsaid = held;
                return None;
            }
            let mut item = item.clone();
            item["text"] = held.into();
            return Some(Cow::Owned(item));
        }
        if kind == "text" && no_words(text) {
            if text.trim().is_empty() && self.streaming.is_none() && !no_words(&held) {
                return Some(Cow::Owned(json!({"text": held})));
            }
            let (users, silent_reply) = (t.users, no_words(&t.reply));
            if let Some(at) = self.streaming.take() {
                self.items[at]["streaming"] = false.into();
                if text.trim().is_empty() {
                    if let Some(o) = self.open.as_mut() {
                        o.after = None;
                    }
                } else {
                    self.hide(at);
                    if let Some(o) = self
                        .open
                        .as_mut()
                        .filter(|o| o.answer == Some(at as u64 + 1))
                    {
                        o.answer = None;
                    }
                }
                self.changed_items.insert(at);
            }
            let o = self.open.as_mut()?;
            if users && o.answer.is_none() && o.own_words() {
                // The user's own turn has an answer: the words it last said, on the way or not.
                let mine = |r: &Value| {
                    r["kind"] == "message" && r["turnId"] == o.id.as_str() && r["hidden"] != true
                };
                let last = (o.from..self.items.len()).rfind(|&at| mine(&self.items[at]));
                if let Some(at) = last.filter(|&at| self.items[at]["role"] == "assistant") {
                    self.items[at]
                        .as_object_mut()
                        .map(|r| r.remove("commentary"));
                    self.changed_items.insert(at);
                    o.answer = Some(at as u64 + 1);
                }
            } else if !users && silent_reply {
                // Words before it with no step between are still its reply.
                o.answer = o.answers.before;
            }
            return None;
        }
        // Words with the marker on a line of its own after them: they show, it never does.
        let marked = text.trim_end().strip_suffix(NO_REPLY);
        let Some(words) = marked.filter(|w| kind == "text" && w.ends_with('\n')) else {
            return Some(Cow::Borrowed(item));
        };
        let mut item = item.clone();
        item["text"] = words.trim_end().into();
        Some(Cow::Owned(item))
    }

    /// The plan, written with no row of its own, follows the agent's line: said on the way to it.
    pub(super) fn on_the_way(&mut self) {
        let Some(o) = &self.open else { return };
        let Some(at) = self.items.iter().rposition(|r| r["kind"] != "reasoning") else {
            return;
        };
        let r = &mut self.items[at];
        let said = r["kind"] == "message" && r["role"] == "assistant" && r["streaming"] != true;
        let line = |r: &Value| !r["text"].as_str().unwrap_or("").trim().contains('\n');
        if said && r["turnId"] == o.id.as_str() && line(r) {
            r["commentary"] = true.into();
            self.changed_items.insert(at);
        }
    }

    /// A row added: the user's own message is one its block took.
    pub(super) fn asked(&mut self, row: &Value, n: u64) {
        let user = row["kind"] == "message" && row["role"] == "user" && row["origin"] == "user";
        if let Some(o) = self.open.as_mut().filter(|_| user) {
            o.answers.asked.get_or_insert(n);
            o.answers.followed |= row["cid"] != o.id.as_str();
        }
        // A running turn's last words are its answer, known once it ends (`Open::answer`).
        let spoke = matches!(row["kind"].as_str(), Some("question" | "board"))
            || (self.open.is_none()
                && row["kind"] == "message"
                && row["role"] == "assistant"
                && row["commentary"] != true);
        if spoke {
            self.spoke();
        }
    }

    /// The block running, or the one just ended, replied, asked or showed a mockup: no later
    /// wake carries it on, so its words stay out of a later "Worked for".
    pub(super) fn spoke(&mut self) {
        match self.open.as_mut() {
            Some(o) => o.spoke |= o.own_words(),
            None => {
                if let Some(e) = self.ended.as_mut() {
                    e.spoke = true;
                    // The same block, still held.
                    (self.held.get_mut(&e.id).into_iter()).for_each(|(o, _)| o.spoke = true);
                }
            }
        }
    }

    /// An item a rewind dropped: the user's message into a held block still counts as its, so the
    /// answer that message let out of the fold stays out [D57].
    pub(super) fn dropped(&mut self, item: &Value) {
        let user = item["kind"] == "input" && item["origin"] == "user";
        let last = self.turns.last().and_then(|t| t["id"].as_str());
        let Some(id) = last.filter(|_| user && !item["control"].is_object()) else {
            return;
        };
        let holds = self.helpers(id) > 0;
        if let Some((o, _)) = (self.held.get_mut(id)).filter(|(o, _)| holds && !o.cut()) {
            o.answers.followed = true;
            // Kept to carry on from, as the held one is.
            if let Some(ended) = self.ended.as_mut().filter(|e| e.id == o.id) {
                ended.answers.followed = true;
            }
            self.dirty_proj.mark(true);
        }
    }
}

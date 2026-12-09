//! What the CLI sends while it works, drawn as it comes: its thinking, and a running command's
//! output [D6; options.md decision 1a].
use super::{Thread, rows::heading};
use serde_json::json;

/// The most of a running command's output each send carries (proposed): a long log stays cheap to send.
const LIVE_OUTPUT: usize = 4_000;

impl Thread {
    /// A whole thought: a step of its run, as a work log, one of the group's lines [D752]. One
    /// written as it came gets its whole text in its own row, same id.
    pub(super) fn thought_done(&mut self, text: String) {
        match self.thinking.take().filter(|&at| at < self.items.len()) {
            Some(at) => self.thought(at, text, false),
            None => drop(self.step(json!({"kind": "reasoning", "heading": heading(&text), "text": text, "streaming": false}))),
        }
    }

    /// A piece of the thought being written: its row grows.
    pub(super) fn thought_delta(&mut self, piece: &str) {
        // A piece with no words (Claude's thinking with its text left out) opens no thought: its whole one never comes,
        // so the row would say Thinking till the turn's end, under a question too [D170].
        if piece.is_empty() {
            return;
        }
        let at = match self.thinking.filter(|&at| at < self.items.len()) {
            Some(at) => at,
            None => self
                .step(json!({"kind": "reasoning", "heading": null, "text": "", "streaming": true})),
        };
        self.thinking = Some(at);
        let check_heading = piece.contains('\n') || piece.contains('*');
        if let Some(serde_json::Value::String(text)) = self.items[at].get_mut("text") {
            text.push_str(piece);
        } else {
            self.items[at]["text"] = piece.into();
        }
        if check_heading {
            let next = self.items[at]["text"].as_str().and_then(heading);
            self.items[at]["heading"] = next.into();
        }
        self.items[at]["streaming"] = true.into();
        self.changed_items.insert(at);
    }

    fn thought(&mut self, at: usize, text: String, streaming: bool) {
        self.items[at]["heading"] = heading(&text).into();
        self.items[at]["text"] = text.into();
        self.items[at]["streaming"] = streaming.into();
        self.changed_items.insert(at);
    }

    /// A running command's output as its CLI sends it: the tail of it, till its end gives it all.
    pub(super) fn output_delta(&mut self, turn: &str, id: &str, piece: &str) {
        let Some(at) = self
            .row_of(turn, id)
            .filter(|&at| self.items[at]["progress"] == "running")
        else {
            return;
        };
        if let Some(serde_json::Value::String(out)) = self.items[at].get_mut("output") {
            out.push_str(piece);
            if out.len() > LIVE_OUTPUT {
                let cut = out.len() - LIVE_OUTPUT;
                let cut = (cut..=out.len())
                    .find(|&i| out.is_char_boundary(i))
                    .unwrap_or(0);
                out.drain(..cut);
            }
        } else {
            let cut = piece.len().saturating_sub(LIVE_OUTPUT);
            let cut = (cut..=piece.len())
                .find(|&i| piece.is_char_boundary(i))
                .unwrap_or(0);
            self.items[at]["output"] = piece[cut..].into();
        }
        self.changed_items.insert(at);
    }
}

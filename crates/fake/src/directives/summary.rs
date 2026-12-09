//! The fake's summary turn: what it does and says, as the drills plant it.

use crate::{Agent, emit};
use serde_json::json;
use std::fs;

impl Agent {
    /// A summary turn's directives: only those a `summary` mark in its home holds (`slow:N`, a
    /// tool's, `exit:1`), or a `summary.once` mark, for the next summary turn alone. Brigadier's
    /// own prompt is prose, so its words ("answer") never act [repo-merge D92].
    pub(crate) fn summary_mark(&self, text: &str) -> Option<String> {
        let summary = text.starts_with("Brigadier renews this conversation next.");
        let once = self.home.join("summary.once");
        summary.then(|| match fs::read_to_string(&once) {
            Ok(mark) => {
                let _ = fs::remove_file(once);
                mark
            }
            Err(_) => fs::read_to_string(self.home.join("summary")).unwrap_or_default(),
        })
    }

    /// A summary turn's reply: the `summary.md` in its home, as the drills plant it, true lines
    /// and false ones [repo-merge D85].
    pub(crate) fn summary_text(&self, text: &str) -> Option<String> {
        let summary = text.starts_with("Brigadier renews this conversation next.");
        summary.then(|| fs::read_to_string(self.home.join("summary.md")).ok())?
    }

    /// A summary turn's reply as Claude may give it: a text per block a `<block>` line ends.
    pub(crate) fn say_summary(&self, text: &str) {
        match text.contains("\n<block>\n") {
            true => {
                emit(json!({"t": "says", "texts": text.split("\n<block>\n").collect::<Vec<_>>()}))
            }
            false => self.say(text),
        }
    }
}

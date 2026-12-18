//! Inline mockup cards in the thread: one visible row per `brigadier mockup` call (outside the
//! "Worked for…" fold, like A2UI and images). Legacy log events from older builds fall back to a
//! quiet one-line text row so old sessions keep reading cleanly.

use super::super::Thread;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// A mockup card's row in the thread, its set's title, and the option the user's Build message picked.
#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct MockupMark {
    pub n: u64,
    pub title: String,
    pub picked: Option<String>,
}

/// The option key and set title of a card's Build message, as app/shared/mockup.ts's
/// `buildOptionMessage` words it: `Build option B (Name) from "Title" into the app.`
fn build_pick(text: &str) -> Option<(String, &str)> {
    let rest = text.strip_prefix("Build option ")?;
    let (key, _) = rest.split_once(' ')?;
    let (_, title) = rest.split_once(" from \"")?;
    let (title, _) = title.split_once("\" into the app.")?;
    (key.len() == 1 && matches!(key.as_bytes()[0], b'A'..=b'F')).then(|| (key.to_string(), title))
}

impl Thread {
    /// Each mockup card's row and pick, by mockup id, for the session's mockup list.
    pub fn mockup_marks(&self) -> &[(String, MockupMark)] {
        &self.mockups
    }

    /// A mockup card's row is kept; a Build message from the user marks the newest set of its title picked.
    pub(in crate::thread) fn mockup_mark(&mut self, row: &Value, n: u64) {
        if row["kind"] == "mockup"
            && let Some(id) = row["mockup"]["id"].as_str()
        {
            let title = row["mockup"]["title"].as_str().unwrap_or("").to_string();
            match self.mockups.iter_mut().find(|(m, _)| m == id) {
                Some((_, mark)) => (mark.n, mark.title) = (n, title),
                None => self.mockups.push((
                    id.into(),
                    MockupMark {
                        n,
                        title,
                        picked: None,
                    },
                )),
            }
            return;
        }
        if row["kind"] == "message" && row["role"] == "user" && row["origin"] == "user" {
            self.mockup_pick(row["text"].as_str().unwrap_or(""));
        }
    }

    /// The user's words, sent or answering a question, mark the newest set a Build line names picked.
    pub(in crate::thread) fn mockup_pick(&mut self, text: &str) {
        let Some((key, title)) = text.lines().filter_map(build_pick).next_back() else {
            return;
        };
        if let Some((_, mark)) = self
            .mockups
            .iter_mut()
            .rev()
            .find(|(_, m)| m.title == title)
        {
            mark.picked = Some(key);
        }
    }

    pub(in crate::thread) fn mockup_row(&mut self, item: &Value) {
        if item["mockup"].is_object() {
            // A set drawn again (`--replace`) keeps its one card where it was, updated in place.
            let mid = item["mockup"]["id"].as_str().unwrap_or("");
            let key = format!("mockup:{mid}");
            if let Some(at) = self.named.get(&key).copied().filter(|_| !mid.is_empty()) {
                self.items[at]["mockup"] = item["mockup"].clone();
                self.changed_items.insert(at);
                let title = item["mockup"]["title"].as_str().unwrap_or("");
                if let Some((_, mark)) = self.mockups.iter_mut().find(|(m, _)| m == mid) {
                    mark.title = title.into();
                }
                self.spoke();
                return;
            }
            let row = json!({"kind": "mockup", "mockup": item["mockup"]});
            self.kept_as(row, (!mid.is_empty()).then_some(key));
            return;
        }
        // Backwards compatibility for pre-rethink session logs.
        let text = match item["phase"].as_str().unwrap_or("") {
            "started" => "Started a mockup".to_string(),
            "ready" => format!("Round {} drawn", item["ready"].as_u64().unwrap_or(1)),
            "picked" => format!("You picked {}", item["letter"].as_str().unwrap_or("")),
            "built" => format!("{} built", item["letter"].as_str().unwrap_or("")),
            "ended" => "Mockup ended".to_string(),
            "stopped" => "Mockup stopped".to_string(),
            _ => return,
        };
        self.kept_row(json!({"kind": "mockup", "text": text}));
    }
}

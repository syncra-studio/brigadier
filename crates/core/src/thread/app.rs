//! A tool's own page owns one row in the turn that called it: its tool at work, shown, or failed.

use super::Thread;
use crate::draw::app;
use serde_json::{Value, json};

impl Thread {
    /// The app card `id`'s row, where this chat has it, also from the chat it was forked from.
    pub fn app(&self, id: &str) -> Option<&Value> {
        match self.named.get(&app::named(id)) {
            Some(&at) => self.items.get(at),
            None => (self.items.iter()).find(|r| r["kind"] == "app" && r["app"] == id),
        }
    }

    pub(super) fn app_note(&mut self, item: &Value) {
        let id = item["id"].as_str().unwrap_or("");
        let at = self.named.get(&app::named(id)).copied();
        match (item["phase"].as_str(), at) {
            (Some("start"), None) if self.showing(item) && self.open.is_some() => {
                let row = json!({"kind": "app", "app": id, "title": item["title"],
                    "server": item["server"], "key": item["key"]});
                let at = self.kept_row(row);
                self.named.insert(app::named(id), at);
            }
            (Some("shown"), Some(at)) if self.showing(item) => {
                self.items[at]["shown"] = true.into();
                for k in ["text", "bare"].iter().filter(|k| !item[**k].is_null()) {
                    self.items[at][*k] = item[*k].clone();
                }
                self.changed_items.insert(at);
            }
            (Some("failed"), Some(at)) => {
                self.items[at]["failed"] = item["error"].clone();
                self.changed_items.insert(at);
            }
            _ => {}
        }
    }
}

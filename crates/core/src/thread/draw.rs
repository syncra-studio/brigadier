//! A drawing owns one row in the turn that started it: being drawn (`rev` 0), shown, or failed.
//! Later turns can show it again.

use super::Thread;
use crate::draw;
use serde_json::{Value, json};

/// What the user sent from it, or their skip.
pub(super) fn answered(answer: &mut Value, item: &Value) {
    let submitted = &item["parts"][draw::KEY];
    if submitted["skip"] != true {
        answer["kind"] = "answered".into();
    }
    answer["label"] = item["text"].clone();
    answer["values"] = (submitted["values"].as_array())
        .cloned()
        .unwrap_or_default()
        .into();
}

impl Thread {
    /// The drawing `id`'s row, where this chat has it.
    pub fn drawing(&self, id: &str) -> Option<&Value> {
        self.items.get(*self.named.get(&draw::named(id))?)
    }

    pub(super) fn draw_note(&mut self, item: &Value) {
        let id = item["id"].as_str().unwrap_or("");
        let at = self.named.get(&draw::named(id)).copied();
        match (item["phase"].as_str(), at) {
            (Some("start"), None) if self.showing(item) && self.open.is_some() => {
                let mut row =
                    json!({"kind": "drawing", "drawing": id, "title": item["title"], "rev": 0});
                if item["ask"].is_string() {
                    row["ask"] = item["ask"].clone();
                }
                let at = self.kept_row(row);
                self.named.insert(draw::named(id), at);
            }
            // Its agent looks at it first; the user still sees it being drawn.
            (Some("held"), Some(at)) if self.showing(item) => {
                self.items[at]["held"] = json!({"rev": item["rev"], "text": item["text"]});
            }
            (Some("show"), Some(at)) if self.showing(item) => {
                let Some(row) = self.items[at].as_object_mut() else {
                    return;
                };
                row.remove("failed");
                row.remove("held");
                row.insert("rev".into(), item["rev"].clone());
                match item["text"].is_string() {
                    true => row.insert("text".into(), item["text"].clone()),
                    false => row.remove("text"),
                };
                self.changed_items.insert(at);
            }
            (Some("failed"), Some(at)) if self.items[at]["rev"] == item["rev"] => {
                self.items[at]["failed"] = item["error"].clone();
                self.changed_items.insert(at);
            }
            _ => {}
        }
    }

    /// A turn ended: what it, or one it carried on, started to draw and never showed has failed, or
    /// shows as its agent last looked at it; a tool's page has failed.
    pub(super) fn undrawn(&mut self) {
        let ours = |name: &str| name.starts_with("draw:") || name.starts_with("app:");
        let rows = (self.named.iter()).filter(|(name, _)| ours(name));
        let rows: Vec<usize> = rows.map(|(_, at)| *at).collect();
        for at in rows {
            let row = &self.items[at];
            if row["rev"] == 0 && row["held"].is_object() {
                let held = self.items[at]["held"].take();
                self.items[at]["rev"] = held["rev"].clone();
                if held["text"].is_string() {
                    self.items[at]["text"] = held["text"].clone();
                }
                self.changed_items.insert(at);
                continue;
            }
            let undone = row["rev"] == 0 || row["kind"] == "app" && row["shown"] != true;
            if undone && row["failed"].is_null() {
                self.items[at]["failed"] = "Its agent stopped before it was done.".into();
                self.changed_items.insert(at);
            }
        }
    }
}

//! A setup or suggestion card owns one row, changed in place by each of its notes.

use super::Thread;
use crate::offer;
use serde_json::{Value, json};

impl Thread {
    pub(super) fn offer_note(&mut self, item: &Value) {
        let Some(id) = item["offer"]["id"].as_str().map(offer::named) else {
            return;
        };
        match self.named.get(&id).copied() {
            Some(at) => {
                self.items[at]["offer"] = item["offer"].clone();
                self.changed_items.insert(at);
            }
            None => {
                self.kept_as(json!({"kind": "offer", "offer": item["offer"]}), Some(id));
            }
        }
    }
}

/// A card that came with a fork is its source's to answer.
pub(super) fn inherited(row: &mut Value) {
    if row["kind"] == "offer" {
        let offer = &mut row["offer"];
        offer["undo"] = Value::Null;
        if matches!(offer["state"].as_str(), Some("open" | "running" | "failed")) {
            offer["state"] = "gone".into();
        }
    }
}

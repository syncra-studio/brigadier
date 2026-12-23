//! The setup and suggestion cards of this chat, each as its newest note said.

use crate::offer;
use serde_json::Value;

impl super::Fold {
    pub(super) fn offered(&mut self, item: &Value) {
        if let Some(id) = item["offer"]["id"].as_str() {
            self.offers.insert(id.into(), item.clone());
        }
    }

    /// Whether one the task needs waits on the user.
    pub(super) fn open_offer(&self) -> bool {
        self.offers.values().any(|n| offer::waits(&n["offer"]))
    }
}

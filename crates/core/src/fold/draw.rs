//! The newest drawing shown that asks something, since the user last wrote: it waits on them.

use serde_json::Value;

impl super::Fold {
    pub(super) fn drew(&mut self, item: &Value) {
        let id = item["id"].as_str();
        let turn = self.turn.as_ref().filter(|t| !t.held && !t.stopping);
        match item["phase"].as_str() {
            Some("show") if item["ask"] == true => {
                if turn.is_some_and(|t| item["turn"] == t.id.as_str()) {
                    self.drawing = id.map(String::from);
                }
            }
            Some("failed") if self.drawing.as_deref() == id => self.drawing = None,
            _ => {}
        }
    }
}

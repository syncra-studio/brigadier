//! What waits on the user beside the turn's own cards: the setup and suggestion cards of this chat,
//! each as its newest note said, and the browser tabs its agent asked them to help in.

use crate::offer;
use serde_json::{Value, json};

impl super::Fold {
    pub(super) fn offered(&mut self, item: &Value) {
        if let Some(id) = item["offer"]["id"].as_str() {
            self.offers.insert(id.into(), item.clone());
        }
    }

    /// Whether one the task needs waits on the user.
    fn open_offer(&self) -> bool {
        self.offers.values().any(|n| offer::waits(&n["offer"]))
    }

    /// Whether a card its ended turn left up, or one whose agent refused Brigadier's own answer,
    /// or a tab its agent asked them to help in, waits on the user, not on its parent agent.
    pub fn left_to_user(&self) -> bool {
        self.kept.values().any(|r| r["to"].is_null())
            || self.tried().is_some()
            || self.open_offer()
            || !self.handoffs.is_empty()
    }

    /// Whether a drawing, or such a tab, still waits once no turn runs, the user's own stop too.
    pub(super) fn left_open(&self) -> bool {
        self.turn.is_none() && (self.open_drawing() || !self.handoffs.is_empty())
    }

    /// A tab went to the user (pause.ts), or came back. One they took themselves asks nothing.
    pub(super) fn handed(&mut self, item: &Value, ts: u64) {
        let tab = item["tab"].as_str().unwrap_or("").to_string();
        self.handoffs.remove(&tab);
        if item["kind"] == "browser_handoff" && item["asked"] == true {
            let kept = json!({"at": ts, "site": item["site"], "reason": item["reason"]});
            self.handoffs.insert(tab, kept);
        }
    }

    /// The newest such tab as a notice: its kind, id and text.
    pub(super) fn tab_notice(&self) -> Option<(&'static str, String, Option<String>)> {
        let (tab, h) = self.handoffs.iter().max_by_key(|(_, h)| h["at"].as_u64())?;
        let said = ["site", "reason"].map(|k| h[k].as_str().unwrap_or(""));
        let text = said.into_iter().filter(|s| !s.is_empty());
        let text = text.collect::<Vec<_>>().join(": ");
        Some(("question", format!("tab:{tab}:{}", h["at"]), Some(text)))
    }
}

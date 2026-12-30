//! The mockups' cards in the thread: one for each round of designs, put in as its drawing starts.
//! It says only which round it is; the board says the rest.

use super::Thread;
use serde_json::{Value, json};

impl Thread {
    pub(super) fn board_row(&mut self, item: &Value) {
        let card = item["card"].as_str();
        if card == Some("said") {
            // What a builder said as it failed, one simply ended saying nothing; or the user's press.
            if item["error"] == true || item["press"] == true {
                self.kept_row(json!({"kind": "board_line", "name": item["name"], "color": item["color"], "frame": item["frame"], "text": item["text"], "press": item["press"]}));
            }
            return;
        }
        // A log from before rounds had a card for each step of a set: its first stands for them all.
        let round = item["round"].as_u64().filter(|_| card == Some("round"));
        let feature = item["feature"].as_u64().unwrap_or(0);
        let same = |r: &Value| r["feature"] == feature && round.is_none_or(|n| r["round"] == n);
        if item["over"] == true || self.boards.iter().any(|&at| same(&self.items[at])) {
            return;
        }
        self.kept_row(json!({"kind": "board", "card": "round", "feature": feature, "round": round.unwrap_or(1),
            "title": item["title"].as_str().unwrap_or(""), "screen": item["screen"].as_str().unwrap_or("desktop")}));
    }

    /// Where each round's cards are, oldest first, for going to one whose row isn't on the view's page.
    pub(super) fn board_places(&self) -> Value {
        let place = |&at: &usize| {
            let row = &self.items[at];
            json!({"feature": row["feature"], "round": row["round"], "n": row["n"]})
        };
        self.boards.iter().map(place).collect()
    }
}

//! The mockups' cards in the thread: a set of designs as it was when shown, and the one being drawn.

use super::Thread;
use serde_json::{Value, json};

impl Thread {
    pub(super) fn board_row(&mut self, item: &Value) {
        let feature = &item["feature"];
        let row = match item["card"].as_str() {
            // What a builder said as it failed; one simply ended says nothing.
            Some("said") => match item["error"] == true {
                true => {
                    json!({"kind": "board_line", "name": item["name"], "color": item["color"], "frame": item["frame"], "text": item["text"]})
                }
                false => return,
            },
            // It takes the place it was drawn in, and one shown again before that work ends takes
            // it too. Else it stays as it was: a later one never changes it.
            Some("set") => {
                let row = json!({"kind": "board", "card": "set", "feature": feature, "version": item["version"], "title": item["title"], "screen": item["screen"], "designs": item["designs"]});
                let at = (self.items.iter()).rposition(|r| r["feature"] == *feature && drawing(r));
                // A design taken out is no work of its own: what is being drawn goes on.
                if let (Some(at), Value::Object(row), false) = (at, &row, item["dropped"] == true) {
                    if let Some(r) = self.items[at].as_object_mut() {
                        r.remove("names");
                        r.extend(row.clone());
                        r.insert("open".into(), true.into());
                    }
                    self.changed_items.insert(at);
                    return;
                }
                row
            }
            Some("stage") => {
                self.stage_over(|r| r["feature"] == *feature, item["stopped"] == true);
                if item["over"] == true {
                    return;
                }
                json!({"kind": "board", "card": "stage", "feature": feature, "title": item["title"], "screen": item["screen"], "names": item["names"], "worker": item["worker"]})
            }
            // A feature's one card, from before sets: come again, its earlier place points down.
            card => {
                let live = |r: &Value| {
                    r["kind"] == "board" && r["card"] == "live" && r["feature"] == *feature
                };
                let at = self.items.iter().rposition(live);
                if let Some(at) = at {
                    self.items[at]["card"] = "past".into();
                    self.changed_items.insert(at);
                }
                json!({"kind": "board", "card": card, "feature": feature})
            }
        };
        self.kept_row(row);
    }

    /// The sets still being drawn that `is` holds for aren't any more; `stopped`: by the user, which its place says.
    pub(super) fn stage_over(&mut self, is: impl Fn(&Value) -> bool, stopped: bool) {
        loop {
            let at = (self.items.iter()).rposition(|r| drawing(r) && is(r));
            let Some(at) = at else { return };
            let r = &mut self.items[at];
            if r["card"] == "stage" {
                r["over"] = true.into();
                if stopped {
                    r["stopped"] = true.into();
                }
            } else if let Some(r) = r.as_object_mut() {
                r.remove("open");
            }
            self.changed_items.insert(at);
        }
    }
}

/// Whether row `r` is where a set is being drawn: its stage, or its card while that work goes on.
fn drawing(r: &Value) -> bool {
    r["kind"] == "board"
        && (r["card"] == "stage" && r["over"] != true || r["card"] == "set" && r["open"] == true)
}

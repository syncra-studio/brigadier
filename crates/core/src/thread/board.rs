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
                // A design taken out is no work of its own: what is being drawn goes on.
                let at = (self.last_board(|r| r["feature"] == *feature && drawing(r)))
                    .filter(|_| item["dropped"] != true);
                // Never the row it takes: that is this same work, shown before it ended.
                let last: Vec<&Value> = (self.boards.iter().rev())
                    .map(|&n| (n, &self.items[n]))
                    .filter(|(n, r)| {
                        Some(*n) != at && r["card"] == "set" && r["feature"] == *feature
                    })
                    .flat_map(|(_, r)| r["designs"].as_array().into_iter().flatten())
                    .collect();
                let mut designs = changed(&item["designs"], &last);
                if let Some(at) = at {
                    designs = joined(&self.items[at]["designs"], designs);
                }
                let row = json!({"kind": "board", "card": "set", "feature": feature, "version": item["version"], "title": item["title"], "screen": item["screen"], "designs": designs});
                if let (Some(at), Value::Object(row)) = (at, &row) {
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
                let at = self.last_board(|r| r["card"] == "live" && r["feature"] == *feature);
                if let Some(at) = at {
                    self.items[at]["card"] = "past".into();
                    self.changed_items.insert(at);
                }
                json!({"kind": "board", "card": card, "feature": feature})
            }
        };
        self.kept_row(row);
    }

    /// The latest mockup card that `is` holds for, without reading the chat's other rows back.
    fn last_board(&self, is: impl Fn(&Value) -> bool) -> Option<usize> {
        (self.boards.iter().rev().copied()).find(|&at| is(&self.items[at]))
    }

    /// The sets still being drawn that `is` holds for aren't any more; `stopped`: by the user, which its place says.
    pub(super) fn stage_over(&mut self, is: impl Fn(&Value) -> bool, stopped: bool) {
        loop {
            let at = self.last_board(|r| drawing(r) && is(r));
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

/// `designs`, each marked that is another than when last shown: `last` are the designs of the cards
/// before, newest first, as a card has only those its change is about. One page can hold several
/// designs, so a new address alone says nothing: when it last changed does.
fn changed(designs: &Value, last: &[&Value]) -> Value {
    let was = |d: &Value| last.iter().find(|w| w["frame"] == d["frame"]);
    let mut designs = designs.clone();
    for d in designs.as_array_mut().into_iter().flatten() {
        if was(d).is_some_and(|w| w["url"] != d["url"] && w["at"].is_u64() && w["at"] != d["at"]) {
            d["changed"] = true.into();
        }
    }
    designs
}

/// `designs` in the card of the same work that shows `before` already: the others in it stay.
fn joined(before: &Value, designs: Value) -> Value {
    let mut all = before.as_array().cloned().unwrap_or_default();
    for d in designs.as_array().into_iter().flatten() {
        match all.iter_mut().find(|o| o["frame"] == d["frame"]) {
            Some(old) => *old = d.clone(),
            None => all.push(d.clone()),
        }
    }
    all.into()
}

/// Whether row `r` is where a set is being drawn: its stage, or its card while that work goes on.
fn drawing(r: &Value) -> bool {
    r["card"] == "stage" && r["over"] != true || r["card"] == "set" && r["open"] == true
}

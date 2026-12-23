//! What a thread sends: what changed since the last call, or nothing.

use super::Thread;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;

/// Where each step of the agent's plan began, by its text, for the Plan card to lead there.
#[derive(Default, Clone, Serialize, Deserialize)]
pub(super) struct Steps {
    /// The `n` of the first row after it was marked under way.
    pub places: HashMap<String, u64>,
    #[serde(skip)]
    changed: bool,
}

impl Steps {
    /// The plan written anew, `rows` in the thread so far. A step put back to do starts over; one
    /// only ever marked done has no known start.
    pub fn wrote(&mut self, plan: &Value, rows: usize) {
        let mut was = std::mem::take(&mut self.places);
        for step in plan.as_array().into_iter().flatten() {
            let text = step["text"].as_str().unwrap_or("");
            let place = match step["status"].as_str() {
                Some("pending") => None,
                Some("in_progress") => was.remove(text).or(Some(rows as u64 + 1)),
                _ => was.remove(text),
            };
            if let Some(n) = place {
                self.places.insert(text.into(), n);
            }
        }
        self.changed = true;
    }
}

impl Thread {
    /// What changed since the last call: rows and turns to replace by id, and new work.
    pub fn take(&mut self) -> Option<Value> {
        let items: Vec<Value> = std::mem::take(&mut self.changed_items)
            .into_iter()
            .map(|at| self.items[at].clone())
            .collect();
        let turns: Vec<Value> = std::mem::take(&mut self.changed_turns)
            .into_iter()
            .map(|at| self.turns[at].clone())
            .collect();
        let work = self.work[self.sent_work..].to_vec();
        self.sent_work = self.work.len();
        let quiet = items.is_empty() && turns.is_empty() && work.is_empty();
        let mut out = json!({"items": items, "turns": turns, "work": work});
        let setup_changed = std::mem::take(&mut self.setup_changed);
        if setup_changed {
            out["setup"] = self.setup.clone();
        }
        let points_changed = self.send_points(&mut out);
        let steps_changed = std::mem::take(&mut self.steps.changed);
        if steps_changed {
            out["steps"] = json!(self.steps.places);
        }
        // What waits on the user goes whole whenever it changed, to replace what the view holds.
        if std::mem::take(&mut self.pending_changed) {
            for (k, v) in self.requests().as_object().unwrap() {
                out[k] = v.clone();
            }
        } else if quiet && !setup_changed && !points_changed && !steps_changed {
            return None;
        }
        Some(out)
    }

    /// A summary turn starts hidden, beside the block its renewal carries on, which stays held
    /// meanwhile, never settled as ended [rev 3 §2.2].
    pub(super) fn summary_opened(&mut self, t: &crate::fold::Turn, ts: u64) {
        let above = self.aside.clone();
        let block = self.last_block();
        self.aside = block.filter(|o| !self.held.contains_key(&o.id)).or(above);
        self.new_turn(t, ts);
        let start = (t.id.clone(), t.id.clone(), self.items.len(), false);
        self.starts.push(start);
        self.divider();
    }

    /// The renewal's divider, from its cut or its summary turn's start, running till the fresh
    /// conversation starts: one, for a cut its summary turn follows [D112, D203; rev 3 §2.2].
    pub(super) fn divider(&mut self) {
        // A compaction that failed just before is this seam's one divider, renewed [D31; plan D112].
        let failed = self.items.len().checked_sub(1).filter(|&at| {
            self.items[at]["kind"] == "compaction" && self.items[at]["progress"] == "failed"
        });
        if let Some(at) = failed.filter(|_| self.cutting.is_none()) {
            self.items[at]["progress"] = "running".into();
            self.changed_items.insert(at);
            self.cutting = Some(at);
        }
        if self.cutting.is_none() {
            self.break_group();
            // Another agent picked: its switch row is this renewal's one line [D229].
            let switch = (self.pick_row).is_some_and(|at| self.items[at]["kind"] == "switch");
            let mut row = json!({"kind": "compaction", "summary": null, "progress": "running"});
            if switch {
                row["hidden"] = true.into();
            }
            self.cutting = Some(self.add(row));
        }
    }

    /// A summary turn's end: a renewal at the next message leaves its divider done till then, a
    /// cut's renews at once, and one the user's Stop cancelled fails it, the Stop's line shown in
    /// the hidden turn as `user_stopped` draws it, so called after it [rev 3 §2.2].
    pub(super) fn summary_ended(&mut self, t: &crate::fold::Turn) {
        let Some(at) = self.cutting.filter(|_| t.origin == "summary") else {
            return;
        };
        let progress = match self.fold.renewing.as_ref().map(|r| &r["why"]) {
            None => {
                self.cutting = None;
                "failed"
            }
            Some(why) if why == "rebirth" => "done",
            Some(_) => return,
        };
        self.items[at]["progress"] = progress.into();
        self.changed_items.insert(at);
    }

    /// Forgets what changed: a thread kept to copy from sends nothing itself.
    pub fn settle(&mut self) {
        self.changed_items.clear();
        self.changed_turns.clear();
        self.sent_work = self.work.len();
        self.pending_changed = false;
        self.steps.changed = false;
    }
}

/// The line a stop draws, by who stopped it: none for a rebirth's, whose divider follows [D108];
/// the loop guard's says why, with Continue [D144].
pub(super) fn stop_line(by: Option<&str>) -> Option<&'static str> {
    match by {
        // Brigadier's own, of a summary turn past its minutes or at a tool: its divider says it.
        Some("rebirth" | "summary") => None,
        Some("pause") => Some("paused"),
        Some("stall") => Some("stalled"),
        // Nobody's Stop: of a turn that hung, or a scheduled run's nobody answered.
        Some("overnight" | "unanswered") => Some("interrupted"),
        _ => Some("stopped"),
    }
}

impl super::Open {
    /// Who stopped it, the first to say so, and the session whose stop it was (a lead's) [C76].
    pub(super) fn stopped_by(&mut self, by: &str, from: Option<&str>) {
        if self.stop.0.is_none() {
            (self.stop.0, self.stop_from) = (Some(by.into()), from.map(String::from));
        }
    }
}

/// A stop's line: a lead's names the session that ended it, not the user [C76].
pub(super) fn stop_row(reason: &str, ms: u64, o: &super::Open) -> Value {
    let mut row = json!({"kind": "line", "reason": reason, "ms": ms});
    if o.stop.0.as_deref() == Some("lead") {
        (row["by"], row["from"]) = ("lead".into(), o.stop_from.clone().into());
    }
    row
}

/// A row given what a repeated start adds; a file's changes only while unnamed, so a backend's
/// diffs stay. Whether anything was.
pub(super) fn detailed(row: &mut Value, item: &Value) -> bool {
    let fields: &[(&str, &str)] = match row["kind"].as_str() {
        Some("tool") => &[
            ("input", "input"),
            ("name", "name"),
            ("step", "step"),
            ("description", "description"),
            ("command", "command"),
        ],
        Some("fileChange") if row["changes"][0]["path"] == "" => &[("changes", "changes")],
        Some("childAgent") => &[("title", "input")],
        _ => &[],
    };
    let mut any = false;
    for &(to, from) in fields {
        let new = &item[from];
        let blank = new.is_null() || new == "" || new.as_array().is_some_and(|a| a.is_empty());
        if !blank && row[to] != *new {
            row[to] = new.clone();
            any = true;
        }
    }
    any
}

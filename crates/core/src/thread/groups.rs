//! Steps in a row as one group: its rows, its counts, its end.

use super::Thread;
use serde_json::{Value, json};

impl Thread {
    /// Adds a step's row under the open group, starting one when none is open.
    pub(super) fn step(&mut self, row: Value) -> usize {
        // A subagent is its own row, never a step under a group's header [D115].
        let Some(o) = self.open.as_mut().filter(|_| row["kind"] != "childAgent") else {
            self.break_group();
            return self.add(row);
        };
        let g = match o.group {
            Some(g) => g,
            None => {
                let id = format!("{}:g{}", o.id, o.groups);
                o.groups += 1;
                let g = self.add_as(
                    json!({"kind": "group", "steps": [], "span": [0, 0]}),
                    Some(id),
                );
                if let Some(o) = self.open.as_mut() {
                    o.group = Some(g);
                }
                g
            }
        };
        // The turn's latest run: the UI draws it as its live line only, never its count [D230].
        self.items[g]["run"] = true.into();
        let at = self.add(row);
        self.member.insert(at, g);
        self.items[g]["span"] = json!([g as u64 + 2, at as u64 + 1]);
        self.recount(g);
        at
    }

    /// A group's counts per kind, from its member rows; hidden only while all they are is [D752].
    pub(super) fn recount(&mut self, g: usize) {
        let last = self.items[g]["span"][1].as_u64().unwrap_or(0) as usize;
        let members: Vec<usize> = (g + 1..last.min(self.items.len()))
            .filter(|at| self.member.get(at) == Some(&g))
            .collect();
        let steps = super::subagents::counts(members.iter().map(|&at| &self.items[at]));
        let hidden = members.iter().all(|&at| self.items[at]["hidden"] == true);
        self.items[g]["hidden"] = hidden.into();
        self.items[g]["steps"] = steps.into();
        self.changed_items.insert(g);
    }

    /// Whatever shows after a run ends it: from then on it reads as its header [D230].
    pub(super) fn break_group(&mut self) {
        if let Some(g) = self.open.as_mut().and_then(|o| o.group.take()) {
            self.items[g]["run"] = false.into();
            self.changed_items.insert(g);
        }
    }
}

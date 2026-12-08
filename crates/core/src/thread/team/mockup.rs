//! A mockup's rows in its lead's chat: its moments, and its cards once answered [mockup-rebuild D46, D74].

use super::super::Thread;
use serde_json::{Value, json};

impl Thread {
    /// A mockup's moment in its lead's chat, as a few frozen words, out of the work fold: started,
    /// a round drawn, notes sent, the pick, built, a variant lost, stopped, ended [mockup-rebuild D46].
    pub(in crate::thread) fn mockup_row(&mut self, item: &Value) {
        let letter = item["letter"].as_str().unwrap_or("");
        let n = |k: &str, one: &str| match item[k].as_u64().unwrap_or(0) {
            1 => format!("1 {one}"),
            n => format!("{n} {one}s"),
        };
        let on: Vec<&str> = (item["on"].as_array().into_iter().flatten())
            .filter_map(Value::as_str)
            .collect();
        let on = match on.split_last() {
            Some((last, rest)) if !rest.is_empty() => format!("{} and {last}", rest.join(", ")),
            _ => on.join(""),
        };
        let text = match item["phase"].as_str().unwrap_or("") {
            "started" => format!("Started a mockup · {}", n("count", "variant")),
            "ready" => format!("Round {} drawn", item["ready"].as_u64().unwrap_or(1)),
            "notes" => format!("You sent {} on {on}", n("count", "note")),
            "picked" => format!("You picked {letter}"),
            "built" => format!("{letter} built"),
            "lost" => format!("{letter} couldn’t be drawn"),
            // As the tab's Review says it (`reviewWords`); an older note has no state: done.
            "reviewed" => {
                let by = item["reviewer"]
                    .as_str()
                    .map_or(String::new(), |r| format!(" by {r}"));
                let why = |or: &str| item["why"].as_str().unwrap_or(or).to_string();
                let rejected = match item["rejected"].as_u64().unwrap_or(0) {
                    0 => String::new(),
                    r => format!(", {r} rejected"),
                };
                match (
                    item["state"].as_str().unwrap_or("done"),
                    item["findings"].as_u64().unwrap_or(0),
                ) {
                    ("fixing", _) => {
                        format!("Reviewed{by}: {} · being fixed", n("findings", "finding"))
                    }
                    ("skipped", _) => format!("Not reviewed: {}", why("it wasn’t needed")),
                    ("off", _) => format!("Review didn’t run: {}", why("no reviewer was free")),
                    ("unfinished", _) => {
                        format!("Review didn’t finish: {}", why("its reviewer stopped"))
                    }
                    (_, 0) => format!("Reviewed{by}: no findings"),
                    _ => format!(
                        "Reviewed{by}: {}, {} fixed{rejected}",
                        n("findings", "finding"),
                        item["fixed"]
                    ),
                }
            }
            "stopped" => "Mockup stopped".into(),
            "failed" => "Mockup couldn’t start".into(),
            "ended" => "Mockup ended".into(),
            _ => return,
        };
        if item["phase"] == "started" {
            self.unbatch(&item["id"]);
        }
        // A pick its answered card already tells ("You picked A · building it").
        let told = format!("{text} ·");
        if item["phase"] == "picked"
            && (self.items.iter().rev().take(50)).any(|r| {
                r["kind"] == "mockup"
                    && r["worker"] == item["id"]
                    && r["text"].as_str().is_some_and(|t| t.starts_with(&told))
            })
        {
            return;
        }
        let row = json!({"kind": "mockup", "worker": item["id"], "text": text});
        if let Some(picked) = self.picked.take() {
            self.team_row(picked);
        }
        // The pick is in the block of the build and its review, its first row; between turns it
        // waits for the turn it wakes.
        match item["phase"] == "picked" {
            true if self.open.is_none() && self.held.is_empty() => self.picked = Some(row),
            true => self.team_row(row),
            false => {
                // One while its block is held by the build stays out of that block's fold too.
                let at = self.kept_row(row);
                let turn = self.items[at]["turnId"].as_str().unwrap_or("").to_string();
                if let Some((o, _)) = self.held.get_mut(&turn).filter(|_| self.open.is_none()) {
                    o.kept.push(at as u64 + 1);
                }
            }
        }
    }

    /// A mockup's card once answered reads as what the user did, not as a question the lead asked
    /// and answered: the offer's start goes, "Started a mockup" says it; a pick, a skip or typed
    /// words become the user's row (D74).
    pub(in crate::thread) fn mockup_answered(&mut self, at: usize, item: &Value) {
        let row = &self.items[at];
        let choice = item["choice"].as_str().unwrap_or("").trim();
        let r = &row["request"];
        // A button, or the tab's pick settling the card as "Use A" (`settle_cards`).
        let picked = (row["options"].as_array().into_iter().flatten()).find(|o| {
            o["label"] == choice
                || o["letter"]
                    .as_str()
                    .is_some_and(|l| choice == format!("Use {l}"))
        });
        let text = match (r["mockup"].is_object(), picked) {
            (_, _) if item["typed"] == true => format!("You said: “{choice}”"),
            // The offer: skipped, it says so; else "Started a mockup" or the lead's reply does.
            (false, _) if choice == r["offer"]["skip"] || choice == "Skip, build it" => {
                "You skipped the mockup".into()
            }
            (false, _) => return self.hide(at),
            // An older card's "Use A" on a direction round: its option said the flow came next.
            (true, Some(o))
                if r["mockup"]["step"] == "direction"
                    || o["description"]
                        .as_str()
                        .is_some_and(|d| d.contains("whole flow")) =>
            {
                format!(
                    "You went with {} · drawing its whole flow",
                    o["letter"].as_str().unwrap_or("")
                )
            }
            // The build's pick, here in time order; its own "You picked" row isn't drawn again.
            (true, Some(o)) => format!(
                "You picked {} · building it",
                o["letter"].as_str().unwrap_or("")
            ),
            // Brigadier's own settling ("Stopped", "Deleted", "Left notes"): other rows tell it.
            (true, None) => return self.hide(at),
        };
        let worker = r["mockup"]["worker"].clone();
        let row = &mut self.items[at];
        row["kind"] = "mockup".into();
        row["text"] = text.into();
        if worker.is_string() {
            row["worker"] = worker;
        }
    }
}

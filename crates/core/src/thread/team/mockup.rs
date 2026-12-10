//! Inline mockup cards in the thread: one visible row per `brigadier mockup` call (outside the
//! "Worked for…" fold, like A2UI and images). Legacy log events from older builds fall back to a
//! quiet one-line text row so old sessions keep reading cleanly.

use super::super::Thread;
use serde_json::{Value, json};

impl Thread {
    pub(in crate::thread) fn mockup_row(&mut self, item: &Value) {
        if item["mockup"].is_object() {
            let row = json!({
                "kind": "mockup",
                "mockup": item["mockup"],
            });
            self.kept_row(row);
            return;
        }
        // Backwards compatibility for pre-rethink session logs.
        let text = match item["phase"].as_str().unwrap_or("") {
            "started" => "Started a mockup".to_string(),
            "ready" => format!("Round {} drawn", item["ready"].as_u64().unwrap_or(1)),
            "picked" => format!("You picked {}", item["letter"].as_str().unwrap_or("")),
            "built" => format!("{} built", item["letter"].as_str().unwrap_or("")),
            "ended" => "Mockup ended".to_string(),
            "stopped" => "Mockup stopped".to_string(),
            _ => return,
        };
        self.kept_row(json!({"kind": "mockup", "text": text}));
    }
}

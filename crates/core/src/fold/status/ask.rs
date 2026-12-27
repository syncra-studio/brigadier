//! What a row waits on the user for, cut to what its card shows.

use super::super::Fold;
use serde_json::{Value, json};

/// A card shows a dozen lines at most; the chat's own card has the rest.
const MAX: usize = 1000;

fn clip(text: &Value) -> Value {
    match text.as_str() {
        Some(s) if s.chars().count() > MAX => {
            format!("{}…", s.chars().take(MAX).collect::<String>()).into()
        }
        _ => text.clone(),
    }
}

impl Fold {
    /// The first question or approval only the user answers, of the open turn or left up by an
    /// ended one: `{question: {text, options}}` or `{approval}`, its other fields as asked.
    pub fn users_ask(&self) -> Option<Value> {
        let asks = self
            .turn
            .as_ref()
            .map(|t| &t.asks)
            .filter(|a| !a.is_empty());
        let ask = (asks.unwrap_or(&self.kept).values()).find(|r| r["to"].is_null())?;
        if let Some(items) = ask["items"].as_array() {
            let first = items.first()?;
            let labels = first["options"].as_array().into_iter().flatten();
            let labels: Vec<_> = labels.map(|o| clip(&o["label"])).collect();
            return Some(json!({"question": {"text": clip(&first["text"]), "options": labels}}));
        }
        let paths = ask["paths"].as_array().into_iter().flatten().take(12);
        let paths: Vec<_> = paths.map(clip).collect();
        Some(
            json!({"approval": {"id": ask["id"], "action": ask["action"], "reason": clip(&ask["reason"]),
            "command": clip(&ask["command"]), "host": ask["host"], "paths": paths, "branch": ask["branch"],
            "input": clip(&ask["input"]), "body": clip(&ask["body"]), "grant": ask["grant"]}}),
        )
    }
}

//! What an agent can offer the user on a card in the chat: one table, for the check of a call, the
//! card's words, `brigadier help features` and a lead's launch line. The steps and the undo behind
//! each id are `crates/cli/src/offer`'s.

mod table;

use serde_json::{Map, Value, json};
use std::path::{Path, PathBuf};
pub use table::FEATURES;

/// A detail the user can change before they accept.
pub struct Field {
    pub key: &'static str,
    pub label: &'static str,
    /// `text`, `long`, `time`, `choice`, `days`, `date` or `secret` (`app/shared/offer.ts`).
    pub kind: &'static str,
    pub value: &'static str,
    pub hint: &'static str,
    pub options: &'static [(&'static str, &'static str)],
    pub optional: bool,
    /// Asked only while another detail, by its key, is one of these; always when empty.
    pub only: (&'static str, &'static [&'static str]),
}

impl Field {
    /// Whether it's asked at all with `values` in the other details.
    pub fn asked(&self, values: &Map<String, Value>) -> bool {
        let (key, among) = self.only;
        among.is_empty()
            || (values.get(key).and_then(Value::as_str)).is_some_and(|v| among.contains(&v))
    }
}

pub struct Feature {
    pub id: &'static str,
    /// The card's title, `{}` its target.
    pub title: &'static str,
    pub explain: &'static str,
    /// The task needs it, so its card marks the chat as waiting; else it's only a suggestion.
    pub setup: bool,
    /// When it fits, for the agent.
    pub when: &'static str,
    /// What the agent names after the id, if anything: `ios|android`, or `<server>`.
    pub target: &'static str,
    /// Why this computer can't have it, if it can't.
    pub cannot: fn(target: &str) -> Option<&'static str>,
    pub fields: &'static [Field],
    /// Each thing that may be missing, `(id, words)`, in the order it's done; none for one act.
    pub steps: &'static [(&'static str, &'static str)],
    pub accept: &'static str,
    /// How it went, once done.
    pub done: &'static str,
    /// The word that takes it back, empty where Brigadier can't.
    pub undo: &'static str,
    /// What stays after that.
    pub keeps: &'static str,
}

pub fn find(id: &str) -> Option<&'static Feature> {
    FEATURES.iter().find(|f| f.id == id)
}

/// Times the user said Not now to a suggestion before it's never made again.
pub const NO_MORE: u64 = 2;

/// The whole app's record: `no`, Not nows by feature; `up`, cards not over yet, by id: their chat.
pub fn file(data: &Path) -> PathBuf {
    data.join("offers.json")
}

pub fn read(data: &Path) -> Value {
    (std::fs::read(file(data)).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_else(|| json!({}))
}

/// Whether the user said Not now to it often enough, wherever that was.
pub fn declined(data: &Path, feature: &str) -> bool {
    read(data)["no"][feature].as_u64().unwrap_or(0) >= NO_MORE
}

/// A card's id for a row or a request: the thread keeps one row for each.
pub fn named(id: &str) -> String {
    format!("offer:{id}")
}

/// Whether a card waits on the user: only one the task needs marks its chat.
pub fn waits(offer: &Value) -> bool {
    offer["need"] == "setup"
        && match offer["state"].as_str() {
            Some("open" | "failed") => true,
            Some("running") => {
                (offer["steps"].as_array().into_iter().flatten()).any(|s| s["state"] == "waiting")
            }
            _ => false,
        }
}

/// A lead's line in its launch text.
pub const LINE: &str = "\n\nWhen the talk shows a real need a Brigadier tool fits (one that's off, a sign-in, something to repeat), offer it once with `brigadier offer`, never as an ad: `brigadier help features`. Never send the user to Settings for it.";

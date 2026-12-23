//! The compaction cycle of one conversation [D11, D31]: the compactions it had, Brigadier's ask
//! for the next, the one running, and why it should be reborn before its next crossing. A fresh
//! conversation starts it over; `rebirth::step` reads it.

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Default, Serialize, Deserialize, Clone, Debug)]
pub struct Cycle {
    /// Compactions finished in this conversation, whoever asked: Brigadier, the user's `/compact`
    /// or its CLI itself mid-turn [D31, D60].
    pub done: u64,
    /// When Brigadier or the menu asked its CLI for one (ms), till it ends.
    pub asked: Option<u64>,
    /// One its CLI started and hasn't ended: nothing renews or stops under it (OpenCode #67347).
    pub running: bool,
    /// Why this conversation renews now rather than compacting again: "failed" [D31].
    pub early: Option<String>,
    /// The first reading after its last compaction, the size it left; none till one comes.
    pub after: Option<u64>,
    /// A compaction ended and no reading came since.
    pub unread: bool,
    /// What was sent since, in tokens: the first reading less this is the size it left. Codex
    /// reads only in the next turn, Claude's own `post_tokens` leaves out its system prompt.
    #[serde(default)]
    pub sent: u64,
}

impl super::Fold {
    /// An input: a fresh conversation starts the cycle over; an ask for a compaction is noted,
    /// Brigadier's `/compact` turn or an instant command's.
    pub(super) fn cycle_input(&mut self, item: &Value, ts: u64) {
        if item["switch"]["fresh"] == true {
            self.cycle = Cycle::default();
        }
        if self.cycle.unread && item["control"].is_null() {
            let text = item["text"].as_str().unwrap_or("");
            self.cycle.sent += crate::handoff::estimate::tokens(text) as u64;
        }
        let command = &item["control"];
        if item["origin"] == "compact"
            || command["kind"] == "command" && command["name"] == "compact"
        {
            self.cycle.asked = Some(ts);
        }
    }

    /// Its CLI's compaction, by how far it got.
    pub(super) fn compaction(&mut self, progress: &str) {
        self.compactions += u64::from(progress == "done");
        let c = &mut self.cycle;
        match progress {
            "running" => c.running = true,
            "done" => {
                (c.done, c.running, c.asked, c.unread, c.sent) = (c.done + 1, false, None, true, 0);
                c.after = None;
                // The reading before it is gone with what it shortened: none till the next.
                if let Some(c) = self.context.as_mut() {
                    c["used"] = Value::Null;
                }
            }
            _ => self.compaction_failed(),
        }
    }

    /// One still asked or running when its turn ended, stopped or its process went didn't take.
    pub(super) fn unsettled(&mut self) {
        if self.cycle.running || self.cycle.asked.is_some() {
            self.compaction_failed();
        }
    }

    /// One that failed, or a turn that ended with one still running: the next step is a rebirth.
    pub(super) fn compaction_failed(&mut self) {
        let c = &mut self.cycle;
        (c.running, c.asked) = (false, None);
        c.early.get_or_insert_with(|| "failed".into());
    }

    /// A context reading: the first after a compaction is what it left.
    pub(super) fn reading(&mut self, item: &Value) {
        // An empty one says nothing of what it left: the next real one does.
        let used = item["used"].as_u64().filter(|&u| u > 0);
        if self.cycle.unread && used.is_some() {
            self.cycle.unread = false;
            self.cycle.after = used.map(|u| u.saturating_sub(self.cycle.sent));
        }
        let model = self
            .given
            .as_ref()
            .map_or(Value::Null, |g| g["model"].clone());
        self.context = Some(crate::rebirth::reading(self.context.as_ref(), item, &model));
    }
}

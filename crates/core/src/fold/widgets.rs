//! The widgets the agent showed since the user last wrote: the newest may still wait on them.

use crate::a2ui;
use serde_json::Value;

impl super::Fold {
    pub(super) fn widget(&mut self, item: &Value) {
        let turn = self.turn.as_ref().filter(|t| !t.held && !t.stopping);
        let running = turn.is_some_and(|t| item["turn"] == t.id.as_str());
        let Some(messages) = item["messages"].as_array().filter(|_| running) else {
            return;
        };
        let Ok(surface) = a2ui::messages(messages) else {
            return;
        };
        let has = |op: &str| messages.iter().any(|m| m.get(op).is_some());
        let at = self.widgets.iter().position(|(id, _)| id == surface);
        match at {
            Some(at) if has("deleteSurface") => {
                self.widgets.remove(at);
            }
            Some(at) => self.widgets[at].1.extend_from_slice(messages),
            // An update to one from before the user's last message opens nothing again.
            None if has("createSurface") && !has("deleteSurface") => {
                self.widgets.push((surface.into(), messages.clone()));
            }
            None => {}
        }
    }

    /// Whether the newest widget still waits on the user's answer.
    pub(super) fn open_widget(&self) -> bool {
        (self.widgets.last()).is_some_and(|(_, messages)| a2ui::answer::waits(messages))
    }
}

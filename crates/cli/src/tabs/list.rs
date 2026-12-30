//! The tab list's own edits: finding a tab, or the one already showing what's asked for, and
//! closing tabs, each remembered for ⇧⌘T.

use super::{CHAT, Closed, Tab};

const CLOSED_KEPT: usize = 20;
/// Kinds a session has one of: opening one again brings it to the front, on its new target [D478, D1114].
const ONE: [&str; 7] = [
    "review",
    "background",
    "notes",
    "actions",
    "workers",
    "subagents",
    "scheduled",
];

/// Workers and subagents share one Agents tab: its kind says which its target is.
pub(super) fn same_kind(a: &str, b: &str) -> bool {
    let team = |k: &str| k == "workers" || k == "subagents";
    a == b || (team(a) && team(b))
}

impl super::Tabs {
    pub(super) fn at(&self, id: &str) -> Option<usize> {
        self.tabs.iter().position(|tab| tab.id == id)
    }

    pub(super) fn exists(&self, id: &str) -> bool {
        id == CHAT || self.at(id).is_some()
    }

    /// The tab already showing this file or page, or the session's one tab of its kind, so one never
    /// gets two tabs.
    pub(super) fn same(&self, kind: &str, target: &Option<String>) -> Option<String> {
        let one = ONE.contains(&kind);
        if !one && kind != "mockups" {
            target.as_ref()?;
        }
        // An attachment is one tab by its id, whichever name it was opened by.
        let key = |t: &Option<String>| match kind {
            "attachment" => t
                .as_deref()
                .and_then(|t| t.split('/').next())
                .map(String::from),
            _ => t.clone(),
        };
        let tab = (self.tabs.iter())
            .find(|t| same_kind(&t.kind, kind) && (one || key(&t.target) == key(target)))?;
        Some(tab.id.clone())
    }

    /// Takes the tab at `at` and remembers it for ⇧⌘T.
    pub(super) fn remove(&mut self, at: usize) -> Tab {
        let tab = self.tabs.remove(at);
        self.closed.push(Closed {
            tab: tab.clone(),
            index: at,
            at: brigadier_frames::log::now_ms(),
        });
        let over = self.closed.len().saturating_sub(CLOSED_KEPT);
        self.closed.drain(..over);
        tab
    }

    /// Closes `at`; the tab in front goes to its opener, else the nearest on its right, else its
    /// left.
    pub(super) fn close(&mut self, at: usize) {
        let tab = self.remove(at);
        if self.active != tab.id {
            return;
        }
        self.active = if self.exists(&tab.opener) {
            tab.opener
        } else {
            (self.tabs.get(at).or(self.tabs[..at].last())).map_or(CHAT.into(), |t| t.id.clone())
        };
    }

    /// Closes every tab after `keep` of them, then shows `id` if the one in front went.
    pub(super) fn close_from(&mut self, keep: usize, id: &str) {
        for at in (keep..self.tabs.len()).rev() {
            self.remove(at);
        }
        if !self.exists(&self.active) {
            self.active = id.into();
        }
    }
}

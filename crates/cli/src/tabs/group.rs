//! Agents' tab groups, as a browser's [mockup-rebuild D12]: the tabs one agent drives, side by side,
//! in a colour no other group in the strip has, folded to their chip or not. Only an agent starts
//! one, with its first tab, and it ends with its last.

use super::{CHAT, TERMINAL, Tabs};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

/// Vivid as the system's own dark colours, in the order a new group takes them. The session's own
/// agent's group is orange, and the rest never are; brown and grey only past eleven groups, so
/// none is ever two groups' (lead plus twelve workers).
const COLORS: [&str; 13] = [
    "orange", "blue", "green", "pink", "purple", "yellow", "teal", "red", "indigo", "mint", "cyan",
    "brown", "grey",
];

#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
pub(super) struct Group {
    color: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub(super) folded: bool,
}

impl Tabs {
    fn folded(&self, at: usize) -> bool {
        let group = self.tabs[at]
            .driver
            .as_ref()
            .and_then(|d| self.groups.get(d));
        group.is_some_and(|g| g.folded)
    }

    /// Folds or unfolds `driver`'s group. The tab in front, if folded away, gives the front to the
    /// next tab not folded nor a terminal, right first, then left; Chat is always one.
    pub(super) fn fold(&mut self, driver: &str, folded: bool) {
        let Some(group) = self.groups.get_mut(driver) else {
            return;
        };
        group.folded = folded;
        if let Some(at) = self.at(&self.active).filter(|&at| self.folded(at)) {
            let next = (at..self.tabs.len()).chain((0..at).rev());
            let next = next
                .into_iter()
                .find(|&i| self.tabs[i].kind != TERMINAL && !self.folded(i));
            self.active = next.map_or(CHAT.into(), |i| self.tabs[i].id.clone());
        }
    }

    /// `driver`'s whole group moves to `to` among the other tabs, as a browser's chip dragged;
    /// let go inside another group, `regroup` puts it past that one.
    pub(super) fn move_group(&mut self, driver: &str, to: usize) {
        let (mine, mut rest): (Vec<_>, Vec<_>) = std::mem::take(&mut self.tabs)
            .into_iter()
            .partition(|t| t.driver.as_deref() == Some(driver));
        let to = to.min(rest.len());
        rest.splice(to..to, mine);
        self.tabs = rest;
    }

    /// After every change: each group in one piece, a group per agent with tabs here and none
    /// without, each new one in the first colour free, and the front tab's group unfolded, as a
    /// browser unfolds the group of a tab brought to the front.
    pub(super) fn regroup(&mut self, owner: &str) {
        let key = |t: &super::Tab| t.driver.clone().unwrap_or_else(|| t.id.clone());
        let firsts: Vec<String> = self.tabs.iter().map(key).collect();
        let first = |k: &String| firsts.iter().position(|f| f == k);
        // Stable: only a tab that strayed from its group moves, to its group's end.
        self.tabs.sort_by_key(|t| first(&key(t)));
        let live: BTreeSet<String> = self.tabs.iter().filter_map(|t| t.driver.clone()).collect();
        self.groups
            .retain(|d, g| live.contains(d) && COLORS.contains(&g.color.as_str()));
        for driver in live {
            if self.groups.contains_key(&driver) {
                continue;
            }
            let color = if driver == owner {
                COLORS[0]
            } else {
                let held = |c: &&&str| self.groups.values().filter(|g| g.color == **c).count();
                *COLORS[1..].iter().min_by_key(held).unwrap_or(&COLORS[1])
            };
            let group = Group {
                color: color.into(),
                folded: false,
            };
            self.groups.insert(driver, group);
        }
        let front = self
            .at(&self.active)
            .and_then(|at| self.tabs[at].driver.clone());
        if let Some(group) = front.and_then(|d| self.groups.get_mut(&d)) {
            group.folded = false;
        }
    }
}

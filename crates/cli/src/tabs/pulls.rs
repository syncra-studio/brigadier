//! A tab saved on a pull request, when Brigadier had its own view of one: a web page now.

use super::{Closed, Tab};
use crate::HOME_DRAFT;
use crate::host::link::{link, valid_target};
use brigadier_core::host::REVIEW;
use serde::{Deserialize, Serialize};
use std::path::Path;

/// A valid legacy `pr` tab held back on disk while its checkout or host config is unavailable.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub(super) struct DeferredPr {
    tab: Tab,
    #[serde(default)]
    index: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    closed_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    closed_pos: Option<usize>,
}

enum Outcome {
    Resolved,
    Defer,
    Drop,
}

impl Tab {
    /// Updates a browser tab's address; keeps its legacy `pr` target while still on that PR's page.
    pub(super) fn set_url(&mut self, url: &str) {
        let same_pr = self.target.as_deref().is_some_and(|was| {
            url.strip_prefix(was)
                .is_some_and(|rest| rest.is_empty() || rest.starts_with(['/', '?', '#']))
        });
        if !same_pr {
            self.pr = None;
        }
        // Another page's title comes once it has loaded.
        if self.target.as_deref() != Some(url) {
            self.title = None;
        }
        self.target = Some(url.into());
    }
}

impl super::Tabs {
    /// Whether this strip still holds any legacy or deferred `pr` tab needing migration.
    pub(super) fn has_legacy_prs(&self) -> bool {
        !self.deferred_prs.is_empty()
            || self.tabs.iter().any(|t| t.kind == "pr")
            || self.closed.iter().any(|c| c.tab.kind == "pr")
    }

    /// Each legacy `pr` tab of `id`, open or closed, turns into its host's web page. Valid targets
    /// whose checkout or host is temporarily unavailable are kept in `deferred_prs` on disk for
    /// retry instead of being discarded; invalid targets are dropped. Returns whether any `pr` tab
    /// resolved on this call.
    pub(super) fn pulls_to_pages(&mut self, data: &Path, id: &str) -> bool {
        let of = match id.strip_prefix("@home:") {
            Some(project) => project,
            None if id == HOME_DRAFT => REVIEW,
            None => id,
        };
        let resolve = |tab: &mut Tab| -> Outcome {
            let Some(target) = tab.target.as_deref() else {
                return Outcome::Drop;
            };
            if !valid_target(target) {
                return Outcome::Drop;
            }
            let Some(url) = link(data, of, target) else {
                return Outcome::Defer;
            };
            let pr = tab.target.take();
            tab.kind = "browser".into();
            tab.target = Some(url);
            tab.pr = pr;
            Outcome::Resolved
        };
        let mut resolved = false;
        let mut still_deferred = Vec::new();
        for mut entry in std::mem::take(&mut self.deferred_prs) {
            if entry.tab.kind != "pr" {
                continue;
            }
            match resolve(&mut entry.tab) {
                Outcome::Resolved => {
                    resolved = true;
                    if let Some(at) = entry.closed_at {
                        if !self.closed.iter().any(|c| c.tab.id == entry.tab.id) {
                            let lo = self
                                .closed
                                .iter()
                                .position(|c| c.at >= at)
                                .unwrap_or(self.closed.len());
                            let hi = self
                                .closed
                                .iter()
                                .position(|c| c.at > at)
                                .unwrap_or(self.closed.len());
                            let pos = entry.closed_pos.map_or(lo, |p| p.clamp(lo, hi.max(lo)));
                            self.closed.insert(
                                pos,
                                Closed {
                                    tab: entry.tab,
                                    index: entry.index,
                                    at,
                                },
                            );
                        }
                    } else if !self.exists(&entry.tab.id)
                        && self.same(&entry.tab.kind, &entry.tab.target).is_none()
                    {
                        let at = entry.index.min(self.tabs.len());
                        self.tabs.insert(at, entry.tab);
                    }
                }
                Outcome::Defer => still_deferred.push(entry),
                Outcome::Drop => {}
            }
        }
        let mut open = Vec::with_capacity(self.tabs.len());
        for (index, mut tab) in std::mem::take(&mut self.tabs).into_iter().enumerate() {
            if tab.kind != "pr" {
                open.push(tab);
                continue;
            }
            match resolve(&mut tab) {
                Outcome::Resolved => {
                    resolved = true;
                    open.push(tab);
                }
                Outcome::Defer => still_deferred.push(DeferredPr {
                    tab,
                    index,
                    closed_at: None,
                    closed_pos: None,
                }),
                Outcome::Drop => {}
            }
        }
        self.tabs = open;
        let mut closed = Vec::with_capacity(self.closed.len());
        for (pos, mut entry) in std::mem::take(&mut self.closed).into_iter().enumerate() {
            if entry.tab.kind != "pr" {
                closed.push(entry);
                continue;
            }
            match resolve(&mut entry.tab) {
                Outcome::Resolved => {
                    resolved = true;
                    closed.push(entry);
                }
                Outcome::Defer => still_deferred.push(DeferredPr {
                    tab: entry.tab,
                    index: entry.index,
                    closed_at: Some(entry.at),
                    closed_pos: Some(pos),
                }),
                Outcome::Drop => {}
            }
        }
        self.closed = closed;
        self.deferred_prs = still_deferred;
        resolved
    }
}

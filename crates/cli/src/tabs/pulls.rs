//! A tab saved on a pull request, when Brigadier had its own view of one: a web page now.

use super::Tab;
use crate::HOME_DRAFT;
use crate::host::link::link;
use brigadier_core::host::REVIEW;
use std::path::Path;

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
        self.target = Some(url.into());
    }
}

impl super::Tabs {
    /// Each such tab of `id`, open or closed, on its host's page; one nothing can place any more goes.
    /// Not written here, off the lock: the next change writes it so.
    pub(super) fn pulls_to_pages(&mut self, data: &Path, id: &str) {
        let of = match id.strip_prefix("@home:") {
            Some(project) => project,
            None if id == HOME_DRAFT => REVIEW,
            None => id,
        };
        let stays = |tab: &mut Tab| {
            if tab.kind != "pr" {
                return true;
            }
            let pr = tab.target.take();
            tab.kind = "browser".into();
            tab.target = pr.as_deref().and_then(|target| link(data, of, target));
            tab.pr = tab.target.as_ref().and(pr);
            tab.target.is_some()
        };
        self.tabs.retain_mut(stays);
        self.closed.retain_mut(|closed| stays(&mut closed.tab));
    }
}

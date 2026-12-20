//! A tab saved on a pull request, when Brigadier had its own view of one: a web page now.

use super::Tab;
use crate::HOME_DRAFT;
use crate::host::link::link;
use brigadier_core::host::REVIEW;
use std::path::Path;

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
            tab.kind = "browser".into();
            tab.target = (tab.target.as_deref()).and_then(|target| link(data, of, target));
            tab.target.is_some()
        };
        self.tabs.retain_mut(stays);
        self.closed.retain_mut(|closed| stays(&mut closed.tab));
    }
}

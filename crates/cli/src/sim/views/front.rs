//! The Devices panel follows its chat's agent: the device it takes hold of comes to the front.

use super::{FILE, keep, read};
use crate::sim::lock;
use std::path::Path;

/// `session`'s agent took hold of `device`: it comes to the front of the panel, added if it has no
/// view in this chat, unless the owner has taken the front one over. A picture in picture or window
/// is in sight already. Whether it's in sight now.
pub(in crate::sim) fn front(data: &Path, session: &str, device: &str) -> bool {
    let _one = lock(&FILE);
    let mut all = read(data);
    let mut views = all.sessions.remove(session).unwrap_or_default();
    let shown = (views.active.clone())
        .filter(|a| views.tabs.contains(a))
        .or_else(|| views.tabs.first().cloned());
    let tab = views.tabs.iter().any(|t| t == device);
    if shown.as_deref() == Some(device) || (!tab && views.devices().contains(device)) {
        return true;
    }
    if shown.is_some_and(|now| crate::sim::live::taken(&now)) {
        return false;
    }
    if !tab {
        views.tabs.push(device.into());
    }
    views.active = Some(device.into());
    let rev = views.rev;
    keep(data, all, session, views, rev, None)["ok"] == true
}

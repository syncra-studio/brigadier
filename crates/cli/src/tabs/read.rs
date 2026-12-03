//! What other parts read of a session's strip: the phone's list, the `@` menu's browser tabs, a
//! tab's pin, and whether a mockup's tab is open.

use super::{NEW, Tab, file, read};
use serde_json::{Value, json};
use std::path::Path;

/// Session `id`'s tabs as the phone lists them: the open ones in the strip's order, then those
/// closed, newest first. The phone writes their words; a New tab shows nothing yet, so it's left out.
pub fn phone(data: &Path, id: &str) -> Value {
    let tabs = read(&file(data, id));
    let shown = |t: &Tab| t.kind != NEW;
    let row = |t: &Tab| json!({"id": t.id, "kind": t.kind, "target": t.target, "driver": t.driver});
    let open: Vec<Value> = tabs.tabs.iter().filter(|t| shown(t)).map(row).collect();
    let closed: Vec<Value> = (tabs.closed.iter().rev())
        .filter(|c| shown(&c.tab) && !tabs.exists(&c.tab.id))
        .map(|c| {
            let mut closed = row(&c.tab);
            closed["at"] = c.at.into();
            closed
        })
        .collect();
    json!({"open": open, "closed": closed})
}

/// Session `session`'s browser tabs on a web page, for the `@` menu: id, address and who works it.
pub(crate) fn browser(data: &Path, session: &str) -> Vec<(String, String, Option<String>)> {
    (read(&file(data, session)).tabs.into_iter())
        .filter(|t| t.kind == "browser")
        .filter_map(|t| Some((t.id, t.target.filter(|u| u.starts_with("http"))?, t.driver)))
        .collect()
}

/// A browser tab's saved pin; the registry decides whether it is still live.
pub(crate) fn profile(data: &Path, session: &str, tab: &str) -> Option<String> {
    read(&file(data, session))
        .tabs
        .into_iter()
        .find(|t| t.id == tab && t.kind == "browser")?
        .profile
}

/// Whether any session's strip has mockup worker `wid`'s tab open: its lead's, or one that reused it;
/// or a paired phone's Mockup sheet is.
pub(crate) fn mockup_open(data: &Path, wid: &str) -> bool {
    if crate::relay::mockup::phone_holds(data, wid) {
        return true;
    }
    let all = std::fs::read_dir(data.join("sessions"));
    (all.into_iter().flatten().flatten()).any(|s| {
        let path = s.path().join("tabs.json");
        // Most sessions never showed it: only one naming it is read whole.
        std::fs::read_to_string(&path).is_ok_and(|t| t.contains(wid))
            && (read(&path).tabs.iter())
                .any(|t| t.kind == "mockup" && t.target.as_deref() == Some(wid))
    })
}

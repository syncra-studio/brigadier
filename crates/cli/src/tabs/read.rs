//! Reading a session's strip and its projections: the phone's list, the `@` menu's browser tabs, a
//! tab's pin.

use super::{CHAT, FILE, KINDS, NEW, TERMINAL, Tab, Tabs, file, list};
use brigadier_core as core;
use serde_json::{Value, json};
use std::path::Path;

/// None yet, or not readable as tabs: only the Chat tab, which is never lost.
pub(super) fn read(data: &Path, id: &str) -> Tabs {
    read_migrated(data, id).0
}

/// Reads `id`'s tabs and reports whether any legacy or deferred `pr` tab resolved on this read.
pub(super) fn read_migrated(data: &Path, id: &str) -> (Tabs, bool) {
    let mut tabs: Tabs = crate::workers::read_json(&file(data, id)).unwrap_or_default();
    let migrated = tabs.pulls_to_pages(data, id);
    normalize(&mut tabs);
    (tabs, migrated)
}

/// Reads `id`'s tabs and, when a legacy or deferred `pr` tab resolves, persists the migration under
/// the tab lock with a bumped `rev` so the desktop accepts the newly visible tab.
pub(super) fn read_persisting(data: &Path, id: &str) -> Tabs {
    let path = file(data, id);
    let mut tabs: Tabs = crate::workers::read_json(&path).unwrap_or_default();
    if tabs.has_legacy_prs() {
        let resolved = tabs.pulls_to_pages(data, id);
        if resolved
            && let Ok(_one) = super::lock(data, id)
            && let Some(mut locked) = crate::workers::read_json::<Tabs>(&path)
        {
            let resolved = locked.pulls_to_pages(data, id);
            normalize(&mut locked);
            if resolved {
                locked.regroup(id);
                locked.rev += 1;
                if super::write(&path, &locked).is_err() {
                    locked.rev -= 1;
                }
            }
            return locked;
        }
    }
    normalize(&mut tabs);
    tabs
}

fn normalize(tabs: &mut Tabs) {
    // A saved tab of a kind this build no longer draws would crash the app: it's dropped [D30].
    let known = |t: &Tab| t.kind == FILE || KINDS.contains(&t.kind.as_str());
    tabs.tabs.retain(known);
    // Saved Workers and Subagents tabs are one Agents tab now: the first is kept.
    let mut team = false;
    tabs.tabs
        .retain(|t| !list::same_kind(&t.kind, "workers") || !std::mem::replace(&mut team, true));
    // So are saved simulator tabs, once one for each device.
    let mut device = false;
    tabs.tabs
        .retain(|t| t.kind != "device" || !std::mem::replace(&mut device, true));
    tabs.closed.retain(|c| known(&c.tab));
    // A profile names the browser's storage folder (main's browser/profiles.ts): one that isn't plain is the default.
    let plain = |id: &str| {
        (1..=64).contains(&id.len())
            && (id.bytes()).all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    };
    let saved = tabs.closed.iter_mut().map(|c| &mut c.tab);
    for tab in tabs.tabs.iter_mut().chain(saved) {
        if tab.kind == "device" {
            tab.target = None;
        }
        if !tab.profile.as_deref().is_none_or(plain) {
            tab.profile = None;
        }
        if tab
            .driver
            .as_deref()
            .is_some_and(|d| core::check_id(d).is_err())
        {
            tab.driver = None;
        }
    }
    // Terminals saved before `made` stood in the order they were opened: kept so before one is moved.
    let terminals = tabs.tabs.iter_mut().filter(|t| t.kind == TERMINAL);
    for (n, tab) in (0..).zip(terminals) {
        tab.made.get_or_insert(n);
    }
    if !tabs.tabs.iter().any(|t| t.id == tabs.active) {
        tabs.active = CHAT.into();
    }
    // A tab of an old mockup's group is a plain browser tab of the user's. Not written here, off
    // the lock: the next change writes it so, `group` never serialized.
    let saved = tabs.closed.iter_mut().map(|c| &mut c.tab);
    for tab in tabs.tabs.iter_mut().chain(saved) {
        if tab.group.take().is_some() {
            tab.driver = None;
        }
    }
}

/// Session `id`'s tabs as the phone lists them: the open ones in the strip's order, then those
/// closed, newest first. The phone writes their words; a New tab shows nothing yet, so it's left out.
/// With `running`, each open terminal says whether its shell runs (`live`), which asks its host.
pub fn phone(data: &Path, id: &str, running: bool) -> Value {
    let tabs = read(data, id);
    let shown = |t: &Tab| t.kind != NEW;
    let row = |t: &Tab| {
        if let Some(pr) = t.pr.as_deref().filter(|_| t.kind == "browser") {
            json!({"id": t.id, "kind": "pr", "target": pr, "driver": t.driver, "scope": t.scope})
        } else {
            json!({"id": t.id, "kind": t.kind, "target": t.target, "driver": t.driver, "scope": t.scope})
        }
    };
    let open: Vec<Value> = (tabs.tabs.iter().filter(|t| shown(t)))
        .map(|t| {
            let mut open = row(t);
            if running && t.kind == TERMINAL {
                open["live"] = super::terminal::known_live(data, &t.id).into();
            }
            open
        })
        .collect();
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

/// A browser tab on a web page, as the `@` menu lists it: `driver` is who works it.
pub(crate) struct Page {
    pub id: String,
    pub url: String,
    pub title: Option<String>,
    pub driver: Option<String>,
}

/// Session `session`'s browser tabs on a web page, for the `@` menu.
pub(crate) fn browser(data: &Path, session: &str) -> Vec<Page> {
    (read(data, session).tabs.into_iter())
        .filter(|t| t.kind == "browser")
        .filter_map(|t| {
            Some(Page {
                id: t.id,
                url: t.target.filter(|u| u.starts_with("http"))?,
                title: t.title,
                driver: t.driver,
            })
        })
        .collect()
}

/// A browser or New tab's saved pin; the registry decides whether it is still live.
pub(crate) fn profile(data: &Path, session: &str, tab: &str) -> Option<String> {
    read(data, session)
        .tabs
        .into_iter()
        .find(|t| t.id == tab && matches!(t.kind.as_str(), "browser" | super::NEW))?
        .profile
}

//! The thread's line for an agent's tab handed to the user and back (pause.ts): one
//! `browser_handoff` row, waiting, that its `browser_handoff_done` settles in place.

use super::lock;
use crate::owner;
use brigadier_core as core;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

/// The tabs waiting on the user, with their session: the window going settles them.
static OPEN: LazyLock<Mutex<HashMap<String, (PathBuf, String)>>> = LazyLock::new(Default::default);
/// The connection each tab was paused from, DevTools' pauses too: its window going lets them go on.
static BY: LazyLock<Mutex<HashMap<String, u64>>> = LazyLock::new(Default::default);

/// `tab` was paused from connection `conn`, or let go on (None).
pub(super) fn by(tab: &str, conn: Option<u64>) {
    let mut by = lock(&BY);
    match conn {
        Some(conn) => by.insert(tab.to_string(), conn),
        None => by.remove(tab),
    };
}

/// Whether `tab` waits on the user in one of this daemon's windows.
pub(crate) fn waits(tab: &str) -> bool {
    lock(&OPEN).contains_key(tab)
}

/// `paused` with the app's `meta`: `{site, reason, asked}` as it pauses (`asked`: its agent needs
/// the user there, they didn't take it), `{status, note}` as it's handed back. Without it (DevTools opening and shutting) the thread hears nothing.
pub(super) fn noted(data: &Path, session: &str, tab: &str, paused: bool, meta: &str) {
    let Ok(meta) = serde_json::from_str::<Value>(meta) else {
        return;
    };
    let text = |k: &str, most: usize| -> String {
        meta[k]
            .as_str()
            .unwrap_or("")
            .trim()
            .chars()
            .take(most)
            .collect()
    };
    let item = match paused {
        true => {
            let key = (data.to_path_buf(), session.to_string());
            lock(&OPEN).insert(tab.to_string(), key);
            json!({"kind": "browser_handoff", "tab": tab, "site": text("site", 200), "reason": text("reason", 300),
                "asked": meta["asked"] == true})
        }
        false => {
            lock(&OPEN).remove(tab);
            let status = ["handed_back", "closed"]
                .into_iter()
                .find(|s| meta["status"] == *s);
            json!({"kind": "browser_handoff_done", "tab": tab, "status": status.unwrap_or("handed_back"),
                "note": Some(text("note", 2000)).filter(|n| !n.is_empty())})
        }
    };
    tell(data, session, item);
}

/// No window is left: what waited on the user there waits no more.
pub(super) fn ended() {
    lock(&BY).clear();
    for (tab, (data, session)) in lock(&OPEN).drain() {
        let item = json!({"kind": "browser_handoff_done", "tab": tab, "status": "ended"});
        std::thread::spawn(move || tell(&data, &session, item));
    }
}

/// Connection `conn`'s window went: what waited on the user there waits no more, and the tabs it
/// paused go on.
pub(super) fn closed(conn: u64) {
    let tabs: Vec<_> = lock(&BY)
        .extract_if(|_, c| *c == conn)
        .map(|(t, _)| t)
        .collect();
    let gone: Vec<_> = lock(&OPEN)
        .extract_if(|tab, _| tabs.contains(tab))
        .collect();
    for (tab, (data, session)) in gone {
        let item = json!({"kind": "browser_handoff_done", "tab": tab, "status": "ended"});
        std::thread::spawn(move || tell(&data, &session, item));
    }
    for tab in tabs {
        super::set_paused(&tab, false);
    }
}

/// Writes `item` to the chat, its host started again if it went: one left out would keep the chat
/// waiting on the user.
pub(crate) fn tell(data: &Path, session: &str, item: Value) {
    let _ = core::load(data, session).and_then(|spec| owner::ensure(data, &spec));
    let note = json!({"event": "browser", "item": item});
    let _ = owner::call(data, session, json!({"op": "note", "data": note}));
}

//! One live view per device, whichever windows and chats show it: a view in sight over a chat on
//! screen without it, that over one that isn't, then the chat that last placed it or brought it
//! back. Every other chat's view of it is told where it is (`away`) and shows that with Bring back,
//! taking no frames or input.

use super::place::place_of;
use super::{All, PAGES, Views, broadcast, live_owner, read};
use crate::sim::lock;
use brigadier_core as core;
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::Path;

/// Where a device's live view is: its chat, and `panel`, `pip` or `window` there.
#[derive(Clone, PartialEq, Serialize)]
pub(super) struct Away {
    chat: String,
    #[serde(rename = "in")]
    place: &'static str,
}

type Owners = BTreeMap<String, Away>;

/// Each device more than one live chat shows, and where its live view is: of those whose view of it is
/// in sight, else of those on a main window's screen, else of all, the chat that last placed it, else
/// the first.
pub(super) fn owners(data: &Path, all: &All) -> Owners {
    owners_with(data, all, "")
}

/// `owners`, `also` counted live though it's just been deleted or archived.
fn owners_with(data: &Path, all: &All, also: &str) -> Owners {
    let pages = lock(&PAGES);
    // A window of its own is always open.
    let seen = |id: &str, d: &str| {
        let Some(views) = all.sessions.get(id) else {
            return false;
        };
        let mut home = pages.iter().filter(|p| p.home);
        match place_of(views, d) {
            Some("window") => true,
            Some("pip") => home.any(|p| p.session == id),
            _ => views.active.as_deref() == Some(d) && home.any(|p| p.sees.iter().any(|s| s == id)),
        }
    };
    let on = |id: &str| pages.iter().any(|p| p.home && p.on(id));
    let mut showing: BTreeMap<String, Vec<&str>> = BTreeMap::new();
    for (id, views) in all
        .sessions
        .iter()
        .filter(|(id, _)| *id == also || live_owner(data, id))
    {
        for d in views.devices() {
            showing.entry(d).or_default().push(id);
        }
    }
    let shared = showing.into_iter().filter(|(_, ids)| ids.len() > 1);
    shared
        .filter_map(|(d, ids)| {
            let pick = |ids: &[&str]| {
                let last = all.live.get(&d).filter(|s| ids.contains(&s.as_str()));
                last.cloned().or_else(|| ids.first().map(|s| s.to_string()))
            };
            let in_sight: Vec<&str> = ids.iter().filter(|id| seen(id, &d)).copied().collect();
            let on_screen: Vec<&str> = ids.iter().filter(|id| on(id)).copied().collect();
            let chat = pick(&in_sight)
                .or_else(|| pick(&on_screen))
                .or_else(|| pick(&ids))?;
            let place = place_of(all.sessions.get(&chat)?, &d)?;
            Some((d, Away { chat, place }))
        })
        .collect()
}

/// `session`'s devices whose live view is another chat's.
pub(super) fn away(owners: &Owners, session: &str, views: &Views) -> BTreeMap<String, Away> {
    let other = |d: &String| owners.get(d).filter(|o| o.chat != session).cloned();
    (views.devices().into_iter())
        .filter_map(|d| other(&d).map(|o| (d, o)))
        .collect()
}

/// `views`, `session`'s layout, told which of its devices are live in another chat.
pub(super) fn told(data: &Path, all: &All, session: &str, views: &mut Views) {
    let mut all = all.clone();
    all.sessions.insert(session.into(), views.clone());
    views.away = away(&owners(data, &all), session, views);
}

/// `all` as it will be kept, `session`'s layout `views` in it: `views` told, and every other chat
/// whose devices' live place changed from the kept file's, each a new rev to tell its pages.
pub(super) fn moved(
    data: &Path,
    all: &mut All,
    session: &str,
    views: &mut Views,
) -> Vec<(String, Views)> {
    let (before, after) = (owners_with(data, &read(data), session), owners(data, all));
    views.away = away(&after, session, views);
    retold(all, session, &before, &after)
}

/// Every chat but `session` whose devices' live place moved from `before` to `after`, a new rev each.
fn retold(all: &mut All, session: &str, before: &Owners, after: &Owners) -> Vec<(String, Views)> {
    let others = all.sessions.iter_mut().filter(|(id, _)| *id != session);
    others
        .filter_map(|(id, views)| {
            let now = away(after, id, views);
            (now != away(before, id, views)).then(|| {
                views.rev += 1;
                let mut told = views.clone();
                told.away = now;
                (id.clone(), told)
            })
        })
        .collect()
}

/// A page now shows `session`: told, and any other chat whose devices' live place moved with it.
pub(super) fn seen(data: &Path, mut all: All, session: &str, views: &mut Views, before: &Owners) {
    if views.rev > 0 {
        all.sessions.insert(session.into(), views.clone());
    }
    let after = owners(data, &all);
    views.away = away(&after, session, views);
    let others = retold(&mut all, session, before, &after);
    let bytes = serde_json::to_vec(&all).unwrap_or_default();
    if !others.is_empty() && core::write_atomic(&data.join("sim-views.json"), &bytes).is_ok() {
        for (id, told) in others {
            broadcast(&told, &id, None);
        }
    }
}

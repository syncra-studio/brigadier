//! The sessions list a subscriber gets: the snapshot on subscribe and each pass's update after it.

use super::{Shared, State, git, lock, prs};
use brigadier_core::{host::accounts, projects, spaces};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::Path;

/// Applies one pass's changes, and the projects' (read under the lock, so two readers never send
/// them out of order) and the lid's (none: as it was), as update N+1 and sends it, in order, to every
/// subscriber. Requests that came before the first pass get their snapshot now.
// shortcut: reads `projects.json` every pass, a small file (proposed); stat it first if many
// projects ever make that show in a profile.
pub(crate) fn publish(
    state: &Shared,
    data: &Path,
    mut rows: Vec<Value>,
    gone: Vec<String>,
    lid: Option<Value>,
    indexing: Option<bool>,
) {
    let mut s = lock(state);
    let read = spaces::read(data);
    // Every row and project says its space; a damaged file keeps the last records read.
    let saved = read.unwrap_or_else(|e| {
        eprintln!("brigadierd: spaces: {e}");
        s.spaces.clone()
    });
    let (mut projects, mut projects_gone) = (vec![], vec![]);
    // One that can't be read: Settings shows no profile to follow till it can.
    let profiles = projects::Profiles::read(data).ok();
    match projects::list(data) {
        Ok(list) => {
            // `place`: its spot in projects.json, the order dragged, so a move is a change to send.
            let shown = |(place, p): (usize, projects::Project)| {
                let mut shown = json!(p);
                shown["place"] = json!(place);
                shown["github"] = accounts::known(data, &p);
                shown["follows"] = projects::follows(data, &p, &saved, profiles.as_ref());
                // Its folder's icon, looked for off this pass and sent by the one after [D505].
                shown["logo"] = projects::logo::known(&p);
                saved.mark_project(&mut shown);
                (p.id, shown)
            };
            let list: BTreeMap<String, Value> = list.into_iter().enumerate().map(shown).collect();
            // One just added, by the app or a CLI, or whose account was cleared, finds its account [D631].
            for p in list
                .values()
                .filter(|p| s.ready && p["github_found"].is_null())
            {
                let old = s.projects.get(p["id"].as_str().unwrap_or(""));
                let keys = ["folder", "github_account", "github_found"];
                if old.is_none_or(|o| keys.iter().any(|key| o[key] != p[key])) {
                    accounts::find_behind(data, p["id"].as_str().unwrap_or(""));
                }
            }
            projects_gone = s
                .projects
                .keys()
                .filter(|id| !list.contains_key(*id))
                .cloned()
                .collect();
            projects = list
                .iter()
                .filter(|(id, p)| s.projects.get(*id) != Some(p))
                .map(|(_, p)| p.clone())
                .collect();
            s.projects = list;
        }
        // A damaged file keeps the last list it read.
        Err(e) => eprintln!("brigadierd: projects: {e}"),
    }
    for row in &mut rows {
        saved.mark_row(row);
    }
    // A move of spaces or folders sends again each row it moved.
    if saved != s.spaces {
        let sent: std::collections::HashSet<String> = (rows.iter())
            .filter_map(|r| r["id"].as_str().map(String::from))
            .chain(gone.iter().cloned())
            .collect();
        for old in s
            .rows
            .iter()
            .filter(|(id, _)| !sent.contains(*id))
            .map(|(_, r)| r)
        {
            let mut row = old.clone();
            saved.mark_row(&mut row);
            if row != *old {
                rows.push(row);
            }
        }
    }
    let spaces_moved = saved.spaces != s.spaces.spaces;
    let inbox_moved = saved.inbox_sent() != s.spaces.inbox_sent();
    let folders_moved = saved.folders != s.spaces.folders;
    let pulls_moved = saved.pull_prefs != s.spaces.pull_prefs;
    // A turn's start or end reads its session's checkout again [D48]: `running` is whether the fold
    // has a turn open, and `finished` moves at each end, so a turn begun and ended within one pass
    // still counts.
    let turned: Vec<String> = (rows.iter())
        .filter(|row| {
            let old = s.rows.get(row["id"].as_str().unwrap_or(""));
            old.is_none_or(|old| {
                old["running"] != row["running"] || old["finished"] != row["finished"]
            })
        })
        .filter_map(|row| row["id"].as_str().map(String::from))
        .collect();
    // A row first seen now is read as the watch's first anyway: marking it would read it twice.
    let seen: Vec<String> = (turned.iter())
        .filter(|id| s.rows.contains_key(id.as_str()))
        .cloned()
        .collect();
    // The accounts as kept moved (a check, a run's report, an account added or used): readers read
    // them again, from the cache, at once [D213].
    let usage = brigadier::usage::stamp(data);
    let routing = brigadier::routing::stamp(data);
    let pulls = brigadier_core::host::pulls_stamp();
    let picks = brigadier_core::picks::read(data);
    let picks_moved = picks != s.picks;
    let flipped = indexing.is_some_and(|i| i != s.indexing);
    s.indexing = indexing.unwrap_or(s.indexing);
    let delta = flipped
        || !rows.is_empty()
        || !gone.is_empty()
        || !projects.is_empty()
        || !projects_gone.is_empty()
        || spaces_moved
        || inbox_moved
        || folders_moved
        || pulls_moved
        || picks_moved
        || lid.as_ref().is_some_and(|lid| s.lid != *lid)
        || usage != s.usage
        || routing != s.routing
        || pulls != s.pulls;
    s.usage = usage;
    s.routing = routing;
    s.pulls = pulls;
    if let Some(lid) = lid {
        s.lid = lid;
    }
    for row in &rows {
        s.rows
            .insert(row["id"].as_str().unwrap_or("").into(), row.clone());
    }
    for id in &gone {
        s.rows.remove(id);
    }
    s.n += delta as u64;
    s.ready = true;
    let update = delta.then(|| {
        let mut update = json!({"n": s.n, "rows": rows, "gone": gone, "projects": projects,
            "projects_gone": projects_gone, "lid": s.lid, "indexing": s.indexing, "usage": s.usage,
            "routing": s.routing, "pulls": s.pulls});
        // Each whole when it changed (spaces.ts).
        if spaces_moved {
            update["spaces"] = json!(saved.spaces);
        }
        if inbox_moved {
            update["inbox"] = saved.inbox_sent();
        }
        if folders_moved {
            update["folders"] = json!(saved.folders);
        }
        if pulls_moved {
            update["pull_prefs"] = json!(saved.pull_prefs);
        }
        if picks_moved {
            update["picks"] = json!(picks);
        }
        update.to_string()
    });
    if picks_moved {
        s.picks = picks;
    }
    s.spaces = saved;
    let mut subs = std::mem::take(&mut s.subs);
    subs.retain(|_, sub| match sub.waiting.take() {
        Some(re) if s.indexing && !sub.partial => {
            sub.waiting = Some(re);
            true
        }
        Some(re) => sub.out.send(snapshot(&re, &s)).is_ok(),
        None => update
            .as_ref()
            .is_none_or(|msg| sub.out.send(msg.clone()).is_ok()),
    });
    s.subs = subs;
    // Release `state.lock()` before running git/filesystem lookups in `git::turned` and `prs::turned`.
    drop(s);
    if !turned.is_empty() {
        let turned_refs: Vec<&str> = turned.iter().map(String::as_str).collect();
        git::turned(data, &turned_refs);
    }
    if !seen.is_empty() {
        let seen_refs: Vec<&str> = seen.iter().map(String::as_str).collect();
        prs::turned(&seen_refs);
    }
}

pub(crate) fn snapshot(re: &Value, s: &State) -> String {
    let (rows, projects) = (s.rows.values(), s.projects.values());
    json!({"re": re, "n": s.n, "rows": rows.collect::<Vec<_>>(), "projects": projects.collect::<Vec<_>>(),
        "spaces": s.spaces.spaces, "inbox": s.spaces.inbox_sent(), "folders": s.spaces.folders,
        "pull_prefs": s.spaces.pull_prefs, "lid": s.lid, "picks": s.picks,
        "indexing": s.indexing, "usage": s.usage, "routing": s.routing, "pulls": s.pulls})
    .to_string()
}

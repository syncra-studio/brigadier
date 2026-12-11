//! The sessions list a subscriber gets: the snapshot on subscribe and each pass's update after it.

use super::{Shared, State, git, prs, switch};
use brigadier_core::{host::accounts, projects};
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
    switch::hold(data, &mut rows);
    let mut s = state.lock().unwrap();
    let (mut projects, mut projects_gone) = (vec![], vec![]);
    match projects::list(data) {
        Ok(list) => {
            // `place`: its spot in projects.json, the order dragged, so a move is a change to send.
            let shown = |(place, p): (usize, projects::Project)| {
                let mut shown = json!(p);
                shown["place"] = json!(place);
                shown["github"] = accounts::known(data, &p);
                // Its folder's icon, looked for off this pass and sent by the one after [D505].
                shown["logo"] = projects::logo::known(&p);
                (p.id, shown)
            };
            let list: BTreeMap<String, Value> = list.into_iter().enumerate().map(shown).collect();
            // One just added, by the app or a CLI, or whose account was cleared, finds its account [D631].
            for p in list
                .values()
                .filter(|p| s.ready && p["github_account"].is_null())
            {
                let old = s.projects.get(p["id"].as_str().unwrap_or(""));
                if old.is_none_or(|o| o["folder"] != p["folder"] || !o["github_account"].is_null())
                {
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
    let flipped = indexing.is_some_and(|i| i != s.indexing);
    s.indexing = indexing.unwrap_or(s.indexing);
    let delta = flipped
        || !rows.is_empty()
        || !gone.is_empty()
        || !projects.is_empty()
        || !projects_gone.is_empty()
        || lid.as_ref().is_some_and(|lid| s.lid != *lid)
        || usage != s.usage;
    s.usage = usage;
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
    let State {
        n,
        rows: all,
        projects: all_projects,
        lid,
        subs,
        indexing,
        usage,
        ..
    } = &mut *s;
    let update = json!({"n": *n, "rows": rows, "gone": gone, "projects": projects,
        "projects_gone": projects_gone, "lid": lid, "indexing": indexing, "usage": usage});
    let update = update.to_string();
    subs.retain(|_, sub| match sub.waiting.take() {
        Some(re) if *indexing && !sub.partial => {
            sub.waiting = Some(re);
            true
        }
        Some(re) => (sub.out)
            .send(snapshot(&re, *n, all, all_projects, lid, *indexing, *usage))
            .is_ok(),
        None => !delta || sub.out.send(update.clone()).is_ok(),
    });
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

pub(crate) fn snapshot(
    re: &Value,
    n: u64,
    rows: &BTreeMap<String, Value>,
    projects: &BTreeMap<String, Value>,
    lid: &Value,
    indexing: bool,
    usage: u64,
) -> String {
    let (rows, projects) = (rows.values(), projects.values());
    json!({"re": re, "n": n, "rows": rows.collect::<Vec<_>>(), "projects": projects.collect::<Vec<_>>(), "lid": lid, "indexing": indexing, "usage": usage})
        .to_string()
}

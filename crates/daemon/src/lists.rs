//! The sessions list a subscriber gets: the snapshot on subscribe and each pass's update after it.

use super::{Shared, State, Sub, git, lock, prs};
use brigadier_core::{host::accounts, projects, spaces};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::fs;
use std::path::Path;
use std::sync::{LazyLock, mpsc::Sender};
use std::time::SystemTime;

type FileStamp = Option<(SystemTime, u64)>;

#[derive(Default)]
pub(super) struct Cache {
    spaces: Option<FileStamp>,
    projects: Option<(FileStamp, FileStamp, FileStamp, u64, u64)>,
    picks: Option<FileStamp>,
}

fn file_stamp(path: &Path) -> FileStamp {
    let m = fs::metadata(path).ok()?;
    Some((m.modified().ok()?, m.len()))
}

/// Applies one pass's changes, and the projects' (read under the lock, so two readers never send
/// them out of order) and the lid's (none: as it was), as update N+1 and sends it, in order, to every
/// subscriber. Requests that came before the first pass get their snapshot now.
pub(crate) fn publish(
    state: &Shared,
    data: &Path,
    mut rows: Vec<Value>,
    gone: Vec<String>,
    lid: Option<Value>,
    indexing: Option<bool>,
) {
    let mut s = lock(state);
    let spaces_stamp = file_stamp(&data.join("spaces.json"));
    let saved = if s.ready && s.lists_cache.spaces == Some(spaces_stamp) {
        s.spaces.clone()
    } else {
        match spaces::read(data) {
            Ok(saved) => {
                s.lists_cache.spaces = Some(spaces_stamp);
                saved
            }
            // Every row and project says its space; a damaged file keeps the last records read.
            Err(e) => {
                eprintln!("brigadierd: spaces: {e}");
                s.spaces.clone()
            }
        }
    };
    let (mut projects, mut projects_gone) = (vec![], vec![]);
    let proj_stamp = (
        file_stamp(&data.join("projects.json")),
        file_stamp(&data.join("browser/browser-profiles.json")),
        spaces_stamp,
        projects::logo::stamp(),
        accounts::stamp(),
    );
    if !s.ready || s.lists_cache.projects != Some(proj_stamp) {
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
                s.lists_cache.projects = Some(proj_stamp);
            }
            // A damaged file keeps the last list it read.
            Err(e) => eprintln!("brigadierd: projects: {e}"),
        }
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
    let picks_stamp = file_stamp(&data.join("picks.json"));
    let (picks, picks_moved) = if s.ready && s.lists_cache.picks == Some(picks_stamp) {
        (None, false)
    } else {
        let picks = brigadier_core::picks::read(data);
        s.lists_cache.picks = Some(picks_stamp);
        let moved = picks != s.picks;
        (Some(picks), moved)
    };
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
        if picks_moved && let Some(ref picks) = picks {
            update["picks"] = json!(picks);
        }
        s.history.push_back(Change {
            rows: ids(&rows, &gone),
            projects: ids(&projects, &projects_gone),
            layout: spaces_moved || inbox_moved || folders_moved || pulls_moved || picks_moved,
        });
        if s.history.len() > 256 {
            s.history.pop_front();
        }
        update.to_string()
    });
    if picks_moved && let Some(picks) = picks {
        s.picks = picks;
    }
    s.spaces = saved;
    let mut subs = std::mem::take(&mut s.subs);
    subs.retain(|_, sub| match sub.waiting.take() {
        Some(waiting) if s.indexing && !sub.partial => {
            sub.waiting = Some(waiting);
            true
        }
        Some((re, since)) => sub.out.send(snapshot(&re, &s, since.as_deref())).is_ok(),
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

// Only changed ids are kept. A reconnect gets their current values once, even after many pushes.
pub(super) type History = VecDeque<Change>;
pub(super) struct Change {
    rows: Vec<String>,
    projects: Vec<String>,
    layout: bool,
}

fn ids(rows: &[Value], gone: &[String]) -> Vec<String> {
    rows.iter()
        .filter_map(|row| row["id"].as_str().map(String::from))
        .chain(gone.iter().cloned())
        .collect()
}

pub(super) fn subscribe(s: &mut State, conn: u64, out: &Sender<String>, re: Value, req: &Value) {
    let partial = req["partial"] == true;
    let since = req["since"].as_str();
    let waiting = if s.ready && (partial || !s.indexing) {
        let _ = out.send(snapshot(&re, s, since));
        None
    } else {
        Some((re, since.map(String::from)))
    };
    s.subs.insert(
        conn,
        Sub {
            out: out.clone(),
            waiting,
            partial,
        },
    );
}

// Numbers start again when the daemon restarts. A different process or expired history needs a snapshot.
static EPOCH: LazyLock<String> = LazyLock::new(super::watch::cursor);

fn snapshot(re: &Value, s: &State, since: Option<&str>) -> String {
    let mut reply = json!({"re": re, "n": s.n, "indexing": s.indexing,
        "usage": s.usage, "routing": s.routing, "pulls": s.pulls, "lid": s.lid});
    if let Some(since) = since {
        reply["cursor"] = EPOCH.as_str().into();
        if let Some((epoch, n)) = since.split_once(':')
            && epoch == *EPOCH
            && let Ok(n) = n.parse::<u64>()
            && let Some(count) = s.n.checked_sub(n).filter(|&c| c <= s.history.len() as u64)
        {
            reply["delta"] = true.into();
            let changes = || s.history.iter().rev().take(count as usize);
            let mut changed =
                |key: &str, gone: &str, held: &BTreeMap<String, Value>, ids: BTreeSet<&String>| {
                    reply[key] = json!(
                        ids.iter()
                            .filter_map(|id| held.get(*id))
                            .collect::<Vec<_>>()
                    );
                    reply[gone] = json!(
                        ids.iter()
                            .filter(|id| !held.contains_key(**id))
                            .collect::<Vec<_>>()
                    );
                };
            changed(
                "rows",
                "gone",
                &s.rows,
                changes().flat_map(|c| &c.rows).collect(),
            );
            changed(
                "projects",
                "projects_gone",
                &s.projects,
                changes().flat_map(|c| &c.projects).collect(),
            );
            if !changes().any(|c| c.layout) {
                return reply.to_string();
            }
        }
    }
    if reply["delta"] != true {
        reply["rows"] = json!(s.rows.values().collect::<Vec<_>>());
        reply["projects"] = json!(s.projects.values().collect::<Vec<_>>());
    }
    reply["spaces"] = json!(s.spaces.spaces);
    reply["inbox"] = s.spaces.inbox_sent();
    reply["folders"] = json!(s.spaces.folders);
    reply["pull_prefs"] = json!(s.spaces.pull_prefs);
    reply["picks"] = json!(s.picks);
    reply.to_string()
}

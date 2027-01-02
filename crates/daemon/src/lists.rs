//! The sessions list a subscriber gets: the snapshot on subscribe and each pass's update after it.

use super::pace::Window;
use super::{Shared, State, Sub, git, lock, prs};
use brigadier_core::{host::accounts, projects, spaces};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::sync::{Arc, LazyLock, mpsc::Sender};

/// Each file's stamp when it was last read well: one that hasn't moved isn't read again.
#[derive(Default)]
pub(super) struct Read {
    spaces: String,
    picks: String,
    /// `projects.json`, the browser profiles, and every listed project's `github.json`: all
    /// a project is built from but the spaces, which are compared by value.
    projects: Option<(String, String, Vec<String>)>,
}

fn stamp(path: &Path) -> String {
    fs::metadata(path).map_or_else(|_| "-".into(), |m| brigadier_core::os::stamp(&m))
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
    // Every stamp is taken before its read, so a write meanwhile is read on the next pass.
    let now = stamp(&data.join("spaces.json"));
    let saved = match s.read.spaces == now {
        true => s.spaces.clone(),
        false => match spaces::read(data) {
            Ok(saved) => {
                s.read.spaces = now;
                saved
            }
            // Every row and project says its space; a damaged file keeps the last records read.
            Err(e) => {
                eprintln!("brigadierd: spaces: {e}");
                s.spaces.clone()
            }
        },
    };
    let (mut projects, mut projects_gone) = (vec![], vec![]);
    let now = Some((
        stamp(&data.join("projects.json")),
        stamp(&data.join("browser/browser-profiles.json")),
        (s.projects.keys())
            .map(|id| accounts::stamp(data, id))
            .collect(),
    ));
    let same = s.read.projects == now && saved == s.spaces;
    // One that can't be read: Settings shows no profile to follow till it can.
    let profiles = (!same)
        .then(|| projects::Profiles::read(data).ok())
        .flatten();
    match (!same).then(|| projects::list(data)).transpose() {
        Ok(None) => {}
        Ok(Some(list)) => {
            // `place`: its spot in projects.json, the order dragged, so a move is a change to send.
            let shown = |(place, p): (usize, projects::Project)| {
                let mut shown = json!(p);
                shown["place"] = json!(place);
                shown["github"] = accounts::known(data, &p);
                shown["follows"] = projects::follows(data, &p, &saved, profiles.as_ref());
                // Its folder's icon as last found; another one, looked for off this pass, wakes the next [D505].
                shown["logo"] = projects::logo::known(data, &p, brigadier::queue::wake::now);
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
            s.read.projects = now.filter(|_| profiles.is_some());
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
    let folders_moved = saved.folders != s.spaces.folders;
    let pulls_moved = saved.pull_prefs != s.spaces.pull_prefs;
    let splits_moved = saved.splits != s.spaces.splits;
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
    // A watch turned on takes its first look at once: only what's new after that look wakes a chat.
    let watched = rows.iter().any(|row| {
        let old = s.rows.get(row["id"].as_str().unwrap_or(""));
        old.map_or(&Value::Null, |old| &old["prWatch"]) != &row["prWatch"]
    });
    // The accounts as kept moved (a check, a run's report, an account added or used): readers read
    // them again, from the cache, at once [D213].
    let usage = brigadier::usage::stamp(data);
    let routing = brigadier::routing::stamp(data);
    let pulls = brigadier_core::host::pulls_stamp();
    let now = stamp(&data.join("picks.json"));
    let picks = (s.read.picks != now).then(|| brigadier_core::picks::read(data));
    // None is also what a failed read gives: read again on the next pass.
    if picks.as_ref().is_some_and(|picks| !picks.is_empty()) {
        s.read.picks = now;
    }
    let picks = picks.filter(|picks| *picks != s.picks);
    let picks_moved = picks.is_some();
    let flipped = indexing.is_some_and(|i| i != s.indexing);
    s.indexing = indexing.unwrap_or(s.indexing);
    let delta = flipped
        || !rows.is_empty()
        || !gone.is_empty()
        || !projects.is_empty()
        || !projects_gone.is_empty()
        || spaces_moved
        || folders_moved
        || pulls_moved
        || splits_moved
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
        if folders_moved {
            update["folders"] = json!(saved.folders);
        }
        if pulls_moved {
            update["pull_prefs"] = json!(saved.pull_prefs);
        }
        if splits_moved {
            update["splits"] = json!(saved.splits);
        }
        if picks_moved {
            update["picks"] = json!(picks);
        }
        let s = &mut *s;
        s.history.rows.note(s.n, &rows, &gone, &s.rows);
        (s.history.projects).note(s.n, &projects, &projects_gone, &s.projects);
        if spaces_moved || folders_moved || pulls_moved || splits_moved || picks_moved {
            s.history.layout = s.n;
        }
        update.to_string()
    });
    if let Some(picks) = picks {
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
    if watched {
        prs::poke();
    }
}

/// The update each thing last changed in: a reconnect gets the current value of each one that
/// changed since, however long it was away.
#[derive(Default)]
pub(super) struct History {
    rows: Changes,
    projects: Changes,
    layout: u64,
}

/// By id: every one held, and the last ones removed.
#[derive(Default)]
struct Changes {
    at: BTreeMap<String, u64>,
    /// The newest removal forgotten: a cursor from before it can't be told of it.
    forgotten: u64,
}

const REMOVALS_KEPT: usize = 256;

impl Changes {
    fn note(&mut self, n: u64, now: &[Value], gone: &[String], held: &BTreeMap<String, Value>) {
        let now = now.iter().filter_map(|v| v["id"].as_str());
        for id in now.chain(gone.iter().map(String::as_str)) {
            self.at.insert(id.into(), n);
        }
        while self.at.len() > held.len() + REMOVALS_KEPT {
            let removed = self.at.iter().filter(|(id, _)| !held.contains_key(*id));
            let Some((id, n)) = removed.min_by_key(|(_, n)| **n) else {
                break;
            };
            let (id, n) = (id.clone(), *n);
            self.at.remove(&id);
            self.forgotten = n;
        }
    }
}

pub(super) fn subscribe(
    s: &mut State,
    conn: u64,
    out: &Sender<String>,
    window: &Arc<Window>,
    re: Value,
    req: &Value,
) {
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
            window: window.clone(),
        },
    );
}

// Numbers start again when the daemon restarts. Another process, or a removal forgotten, needs a snapshot.
static EPOCH: LazyLock<String> = LazyLock::new(super::watch::cursor);

fn snapshot(re: &Value, s: &State, since: Option<&str>) -> String {
    let mut reply = json!({"re": re, "n": s.n, "indexing": s.indexing,
        "usage": s.usage, "routing": s.routing, "pulls": s.pulls, "lid": s.lid});
    if let Some(since) = since {
        reply["cursor"] = EPOCH.as_str().into();
        if let Some((epoch, n)) = since.split_once(':')
            && epoch == *EPOCH
            && let Ok(n) = n.parse::<u64>()
            && (s.history.rows.forgotten.max(s.history.projects.forgotten)..=s.n).contains(&n)
        {
            reply["delta"] = true.into();
            let mut changed =
                |key: &str, gone: &str, held: &BTreeMap<String, Value>, changes: &Changes| {
                    let ids = || {
                        changes
                            .at
                            .iter()
                            .filter(|(_, at)| **at > n)
                            .map(|(id, _)| id)
                    };
                    reply[key] = json!(ids().filter_map(|id| held.get(id)).collect::<Vec<_>>());
                    let removed = ids().filter(|id| !held.contains_key(*id));
                    reply[gone] = json!(removed.collect::<Vec<_>>());
                };
            changed("rows", "gone", &s.rows, &s.history.rows);
            let projects = &s.history.projects;
            changed("projects", "projects_gone", &s.projects, projects);
            if s.history.layout <= n {
                return reply.to_string();
            }
        }
    }
    if reply["delta"] != true {
        reply["rows"] = json!(s.rows.values().collect::<Vec<_>>());
        reply["projects"] = json!(s.projects.values().collect::<Vec<_>>());
    }
    reply["spaces"] = json!(s.spaces.spaces);
    reply["folders"] = json!(s.spaces.folders);
    reply["pull_prefs"] = json!(s.spaces.pull_prefs);
    reply["splits"] = json!(s.spaces.splits);
    reply["picks"] = json!(s.picks);
    reply.to_string()
}

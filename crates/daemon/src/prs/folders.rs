//! Keeps the sidebar's pull requests folders live while a window or phone is subscribed: each active
//! folder's search, as its own filter asks it, is read again every few minutes and kept for
//! `host @ search … --kept`.

use crate::Shared;
use brigadier_core::{folder, host, os, projects, spaces};
use brigadier_frames::log::now_ms;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// How often active live folders are refreshed while a window or phone is subscribed.
const SHOWN: Duration = Duration::from_secs(3 * 60);
/// Skip re-fetching a query whose kept read succeeded recently (below `STALE_MS - SHOWN`).
const FRESH: Duration = Duration::from_secs(90);
/// Max age for cached per-project repo slugs; local `.git` edits invalidate sooner via stamp.
const REPOS_TTL: Duration = Duration::from_secs(15 * 60);
/// Bounded query batch size per account, matching the PR page's own concurrency.
const BATCH: usize = 4;

struct CachedRepos {
    stamp: String,
    at: Instant,
    repos: Vec<String>,
}

static REPO_CACHE: Mutex<Option<HashMap<String, CachedRepos>>> = Mutex::new(None);

fn has_subs(state: &Shared) -> bool {
    !state
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .subs
        .is_empty()
}

/// Reads active folders again when it's time, off the watch's own thread and one pass at a time.
/// Does nothing while idle (no desktop window or phone subscribed), and waits a full interval
/// after each pass ends so a slow backlog never triggers back-to-back cycles.
pub(super) fn poll(data: &Path, state: &Shared) {
    /// When the last pass ended; None while one runs.
    static LAST: Mutex<Option<Option<Instant>>> = Mutex::new(Some(None));
    if !has_subs(state) {
        return;
    }
    let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
    if !last.is_some_and(|at| at.is_none_or(|at| at.elapsed() >= SHOWN)) {
        return;
    }
    *last = None;
    drop(last);
    let data = data.to_path_buf();
    let state = state.clone();
    std::thread::spawn(move || {
        let read =
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| refresh(&data, &state)));
        if let Ok(Err(e)) = read {
            eprintln!("brigadierd: pull requests folders: {e}");
        }
        *LAST.lock().unwrap_or_else(|e| e.into_inner()) = Some(Some(Instant::now()));
    });
}

fn live_pr_folders_on(data: &Path) -> bool {
    std::fs::read(data.join("settings.json"))
        .ok()
        .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
        .and_then(|v| {
            v["live_pr_folders"]
                .as_str()
                .map(|s| s != "false")
                .or_else(|| v["live_pr_folders"].as_bool())
        })
        .unwrap_or(true)
}

fn file_stamp(path: &Path) -> String {
    std::fs::metadata(path).map_or_else(|_| "-".into(), |m| os::stamp(&m))
}

fn git_dir_of(dir: &Path) -> Option<PathBuf> {
    if !dir.is_dir() {
        return None;
    }
    for ancestor in dir.ancestors() {
        let dot = ancestor.join(".git");
        if dot.is_dir() {
            return Some(dot);
        }
        if dot.is_file() {
            let text = std::fs::read_to_string(&dot).ok()?;
            let raw = text.trim().strip_prefix("gitdir:")?.trim();
            return Some(ancestor.join(raw));
        }
    }
    None
}

fn git_stamp(git_dir: &Path) -> String {
    let head = file_stamp(&git_dir.join("HEAD"));
    let own = file_stamp(&git_dir.join("config"));
    let wt = file_stamp(&git_dir.join("config.worktree"));
    let common = std::fs::read_to_string(git_dir.join("commondir"))
        .ok()
        .map(|s| file_stamp(&git_dir.join(s.trim()).join("config")))
        .unwrap_or_default();
    format!("{head}|{own}|{wt}|{common}")
}

fn project_stamp(project: &projects::Project) -> String {
    let home = Path::new(&project.folder);
    if project.kind == folder::KIND {
        let mut out = format!("folder|{}", project.folder);
        for name in folder::repos(home) {
            let g = git_dir_of(&home.join(&name))
                .map(|d| git_stamp(&d))
                .unwrap_or_else(|| "-".into());
            out.push('\n');
            out.push_str(&name);
            out.push('=');
            out.push_str(&g);
        }
        return out;
    }
    let g = git_dir_of(home)
        .map(|d| git_stamp(&d))
        .unwrap_or_else(|| "-".into());
    format!("repo|{}|{g}", project.folder)
}

fn prune_repo_cache(list: &[projects::Project]) {
    let mut guard = REPO_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(map) = guard.as_mut() {
        map.retain(|id, _| list.iter().any(|p| p.id == *id));
    }
}

fn cached_project_repos(data: &Path, project: &projects::Project) -> Vec<String> {
    let stamp = project_stamp(project);
    {
        let guard = REPO_CACHE.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = guard.as_ref().and_then(|m| m.get(&project.id))
            && entry.stamp == stamp
            && entry.at.elapsed() < REPOS_TTL
        {
            return entry.repos.clone();
        }
    }
    let repos = host::project_repos(data, &project.id);
    let mut guard = REPO_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    let map = guard.get_or_insert_with(HashMap::new);
    map.insert(
        project.id.clone(),
        CachedRepos {
            stamp,
            at: Instant::now(),
            repos: repos.clone(),
        },
    );
    repos
}

fn is_fresh(kept: &serde_json::Value, now: u64, fresh_ms: u64) -> bool {
    kept["error"].is_null()
        && kept["okAt"]
            .as_u64()
            .is_some_and(|ok_at| now >= ok_at && now - ok_at < fresh_ms)
}

fn is_rate_limited(kept: &serde_json::Value, now: u64) -> bool {
    kept["authIssue"]["kind"] == "rate_limited"
        && kept["authIssue"]["resetAtMs"]
            .as_u64()
            .is_some_and(|until| until > now)
}

fn refresh(data: &Path, state: &Shared) -> std::io::Result<()> {
    if !has_subs(state) || host::search_waits() {
        return Ok(());
    }
    let saved = spaces::read(data)?;
    let mut active: Vec<(&str, &str)> = Vec::new();
    let mut kept_spaces: HashSet<&str> = HashSet::new();
    // Saved (including favorited) live Pulls folders stay active regardless of auto-folder settings.
    for folder in (saved.folders.iter()).filter(|f| f.live == Some(spaces::Live::Pulls)) {
        kept_spaces.insert(folder.space.as_str());
        active.push((folder.id.as_str(), folder.space.as_str()));
    }
    if live_pr_folders_on(data) {
        for space in &saved.spaces {
            if !kept_spaces.contains(space.id.as_str())
                && !space.hidden_live.iter().any(|k| k == "pulls")
            {
                active.push((space.id.as_str(), space.id.as_str()));
            }
        }
    }
    if active.is_empty() {
        return Ok(());
    }
    let folder_prefs: Vec<(&str, spaces::PullFolderPrefs)> = active
        .iter()
        .map(|&(id, space)| (space, saved.pull_prefs.get(id).cloned().unwrap_or_default()))
        .collect();
    let needs_repos = folder_prefs.iter().any(|(_, prefs)| {
        !matches!(
            prefs.project.as_deref(),
            Some("all") if prefs.filter != spaces::PullFilter::All || !prefs.query.trim().is_empty()
        )
    });
    // In the projects' order: the words are the key the search is kept by.
    let mut by_space: HashMap<String, Vec<String>> = HashMap::new();
    let mut by_project: HashMap<String, Vec<String>> = HashMap::new();
    let mut all_repos: Vec<String> = Vec::new();
    if needs_repos {
        let list = projects::list(data).unwrap_or_default();
        prune_repo_cache(&list);
        let project_ids: HashSet<&str> = list.iter().map(|p| p.id.as_str()).collect();
        let mut need_all = false;
        let mut needed_projects: HashSet<&str> = HashSet::new();
        let mut needed_spaces: HashSet<&str> = HashSet::new();
        for (space, prefs) in &folder_prefs {
            match prefs.project.as_deref() {
                Some("all") => {
                    if prefs.filter == spaces::PullFilter::All && prefs.query.trim().is_empty() {
                        need_all = true;
                    }
                }
                Some(project_id) if project_ids.contains(project_id) => {
                    needed_projects.insert(project_id);
                }
                _ => {
                    needed_spaces.insert(*space);
                }
            }
        }
        for p in &list {
            if !has_subs(state) {
                return Ok(());
            }
            let space = saved.of_project(&p.id);
            let want_project = needed_projects.contains(p.id.as_str());
            let want_space = needed_spaces.contains(space);
            if !need_all && !want_project && !want_space {
                continue;
            }
            let repos = cached_project_repos(data, p);
            if want_space {
                by_space
                    .entry(space.to_string())
                    .or_default()
                    .extend(repos.iter().cloned());
            }
            if need_all {
                all_repos.extend(repos.iter().cloned());
            }
            if want_project {
                by_project.insert(p.id.clone(), repos);
            }
        }
    }
    let review_dir = host::dir(data, host::REVIEW);
    let now = now_ms();
    let fresh_ms = FRESH.as_millis() as u64;
    let mut seen: HashSet<String> = HashSet::new();
    let mut by_account: Vec<(Option<String>, Vec<String>)> = Vec::new();
    for (space, prefs) in &folder_prefs {
        let here = by_space.get(*space).map_or(&[][..], Vec::as_slice);
        let (scope, unscoped): (&[String], bool) = match prefs.project.as_deref() {
            Some("all") => (
                if prefs.filter != spaces::PullFilter::All || !prefs.query.trim().is_empty() {
                    &[]
                } else {
                    &all_repos
                },
                true,
            ),
            Some(project_id) => match by_project.get(project_id) {
                Some(project_repos) => (project_repos.as_slice(), false),
                None => (here, false),
            },
            None => (here, false),
        };
        let account = prefs
            .account
            .as_deref()
            .map(str::trim)
            .filter(|a| !a.is_empty() && *a != "all")
            .map(String::from);
        for query in prefs.queries_with(scope, unscoped) {
            let key = host::kept_key(&query, account.as_deref());
            if !seen.insert(key.clone()) {
                continue;
            }
            let kept = host::kept_search(&review_dir, &key);
            if is_fresh(&kept, now, fresh_ms) || is_rate_limited(&kept, now) {
                continue;
            }
            if let Some((_, list)) = by_account.iter_mut().find(|(a, _)| *a == account) {
                list.push(query);
            } else {
                by_account.push((account.clone(), vec![query]));
            }
        }
    }
    for (account, queries) in by_account {
        let mut pr = host::pr(data, host::REVIEW)?;
        pr.account = account;
        for chunk in queries.chunks(BATCH) {
            // Stop once every window/phone leaves, or what's left of the hour's reads is the user's own.
            if !has_subs(state) || host::search_waits() {
                return Ok(());
            }
            let refs: Vec<&str> = chunk.iter().map(String::as_str).collect();
            let found = pr.search(&refs, None)?;
            if found
                .iter()
                .any(|entry| entry["authIssue"]["kind"] == "rate_limited")
            {
                break;
            }
        }
    }
    Ok(())
}

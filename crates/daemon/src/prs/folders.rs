//! Keeps the sidebar's pull requests folders live while a window or phone is subscribed: each active
//! folder's search, as its own filter asks it, is read again on a short wait and kept for
//! `host @ search … --kept`.

use super::every::{OPEN, QUIET};
use crate::ops_run::sessions_with_pr;
use crate::pace::Pace;
use crate::{Shared, lock};
use brigadier_core::{host, projects, spaces};
use brigadier_frames::log::now_ms;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// The least wait between passes, longer with many searches: `EACH` keeps one account well inside its
/// host's hourly limit.
const SHOWN: Duration = Duration::from_secs(30);
const EACH: Duration = Duration::from_secs(5);
/// The least wait before one a changed pull request asks for, so many at once share it.
const ASKED: Duration = Duration::from_secs(10);
/// A search younger than this isn't read again: one its host answers in a request.
const FRESH: Duration = Duration::from_secs(8);
/// One that takes a request for each repository, or whose last read failed.
const COSTLY: Duration = Duration::from_secs(170);

struct Passes {
    running: bool,
    ended: Option<Instant>,
    wait: Duration,
    /// A pull request changed since the last pass began.
    asked: bool,
    /// The PR writes the last pass began after (`host::pulls_written`).
    written: u64,
    /// When each search, by its key, was last tried.
    tried: BTreeMap<String, Instant>,
}

static PASSES: Mutex<Passes> = Mutex::new(Passes {
    running: false,
    ended: None,
    wait: SHOWN,
    asked: false,
    written: 0,
    tried: BTreeMap::new(),
});

fn has_subs(state: &Shared) -> bool {
    !lock(state).subs.is_empty()
}

/// A pull request changed: the folders are read again soon.
pub(super) fn ask() {
    lock(&PASSES).asked = true;
}

/// Reads active folders again when it's time, off the watch's own thread and one pass at a time: at
/// once after a PR write, soon after a chat's PRs changed, else once the last pass's wait is over.
/// Does nothing while idle (no desktop window or phone subscribed).
pub(super) fn poll(data: &Path, state: &Shared) {
    let pace = lock(state).pace();
    if pace == Pace::Closed {
        return;
    }
    let written = host::pulls_written(data);
    let mut passes = lock(&PASSES);
    let wrote = written != passes.written;
    let wait = match pace {
        Pace::Hidden => QUIET,
        _ if passes.asked => ASKED,
        Pace::Battery => passes.wait.max(OPEN),
        _ => passes.wait,
    };
    if passes.running || !(wrote || passes.ended.is_none_or(|at| at.elapsed() >= wait)) {
        return;
    }
    (passes.running, passes.asked, passes.written) = (true, false, written);
    drop(passes);
    let data = data.to_path_buf();
    let state = state.clone();
    std::thread::spawn(move || {
        let read = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            refresh(&data, &state, wrote)
        }));
        if let Ok(Err(e)) = &read {
            eprintln!("brigadierd: pull requests folders: {e}");
        }
        let requests = read.ok().and_then(Result::ok).unwrap_or(0);
        if wrote {
            // Writes close together share the next pass, which also finds what the host's search had
            // yet to list.
            std::thread::sleep(EACH);
            ask();
        }
        let mut passes = lock(&PASSES);
        passes.running = false;
        passes.ended = Some(Instant::now());
        passes.wait = SHOWN.max(EACH * requests);
        drop(passes);
        // One written meanwhile is read now.
        super::poke();
    });
}

/// The open pull requests a search holds.
fn open_refs(search: &serde_json::Value) -> HashSet<String> {
    (search["prs"].as_array().into_iter().flatten())
        .filter(|p| p["state"] == "open")
        .filter_map(|p| p["url"].as_str().and_then(host::ref_of))
        .collect()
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

/// Reads the active folders' searches that are due, all of them once a PR was `wrote`; how many requests they take
/// at least.
fn refresh(data: &Path, state: &Shared, wrote: bool) -> std::io::Result<u32> {
    if !has_subs(state) {
        return Ok(0);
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
        return Ok(0);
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
                return Ok(0);
            }
            let space = saved.of_project(&p.id);
            let want_project = needed_projects.contains(p.id.as_str());
            let want_space = needed_spaces.contains(space);
            if !need_all && !want_project && !want_space {
                continue;
            }
            let repos = host::project_repos(data, &p.id);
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
    let mut seen: HashSet<String> = HashSet::new();
    let mut pages = 0u32;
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
            pages += kept["pages"].as_u64().unwrap_or(1) as u32;
            if is_rate_limited(&kept, now) {
                continue;
            }
            if !wrote {
                let failed = !kept["error"].is_null();
                let cheap = !failed && host::search_cheap(data, &query, account.as_deref());
                let fresh = if cheap { FRESH } else { COSTLY };
                let tried = lock(&PASSES).tried.get(&key).copied();
                if is_fresh(&kept, now, fresh.as_millis() as u64)
                    || failed && tried.is_some_and(|at| at.elapsed() < fresh)
                {
                    continue;
                }
            }
            if let Some((_, list)) = by_account.iter_mut().find(|(a, _)| *a == account) {
                list.push(query);
            } else {
                by_account.push((account.clone(), vec![query]));
            }
        }
    }
    lock(&PASSES).tried.retain(|key, _| seen.contains(key));
    for (account, queries) in by_account {
        let mut pr = host::pr(data, host::REVIEW)?;
        pr.account = account;
        let mut limited_hosts: HashSet<String> = HashSet::new();
        for query in queries {
            // Stop once every window/phone leaves; back off only queries that need a rate-limited source.
            if !has_subs(state) {
                return Ok(0);
            }
            if host::search_waits(data, &query, pr.account.as_deref(), &limited_hosts) {
                continue;
            }
            let key = host::kept_key(&query, pr.account.as_deref());
            let was = host::kept_search(&review_dir, &key);
            lock(&PASSES).tried.insert(key, Instant::now());
            // Search one query at a time so one query's partial error never attaches to another folder.
            let found = pr.search_again(&query)?;
            if let Some(entry) = found.first() {
                // One no longer open there was merged or closed: a chat still holding it as open would put it back.
                let now_open = open_refs(entry);
                for gone in open_refs(&was).difference(&now_open) {
                    for id in sessions_with_pr(state, gone) {
                        super::changed(data, &id);
                    }
                }
            }
            if let Some(entry) = found.first()
                && entry["authIssue"]["kind"] == "rate_limited"
                && let Some(host) = entry["authIssue"]["host"]
                    .as_str()
                    .filter(|h| !h.is_empty())
            {
                limited_hosts.insert(host.to_ascii_lowercase());
            }
        }
    }
    Ok(pages)
}

//! Keeps the sidebar's pull requests folders live while a window or phone is subscribed: each active
//! folder's search, as its own filter asks it, is read again every few minutes and kept for
//! `host @ search … --kept`.

use crate::Shared;
use brigadier_core::{host, projects, spaces};
use brigadier_frames::log::now_ms;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// How often active live folders are refreshed while a window or phone is subscribed.
const SHOWN: Duration = Duration::from_secs(3 * 60);
/// Skip re-fetching a query whose kept read succeeded recently (below `STALE_MS - SHOWN`).
const FRESH: Duration = Duration::from_secs(90);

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

fn unquote(s: &str) -> &str {
    s.strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .or_else(|| s.strip_prefix('\'').and_then(|s| s.strip_suffix('\'')))
        .unwrap_or(s)
}

fn tokenize(input: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quote = None;
    for ch in input.chars() {
        match (quote, ch) {
            (Some(q), c) if c == q => {
                quote = None;
                cur.push(c);
            }
            (Some(_), c) => cur.push(c),
            (None, '"' | '\'') => {
                quote = Some(ch);
                cur.push(ch);
            }
            (None, c) if c.is_whitespace() => {
                if !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
            }
            (None, c) => cur.push(c),
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

/// Whether `query` (searched as `account`) will contact `host`, matching `host::query`'s `repo:`
/// filtering so one forge's rate limit only backs off later queries that need that source.
fn query_needs_host(query: &str, account: Option<&str>, host: &str) -> bool {
    if host.is_empty() {
        return true;
    }
    let host = host.to_ascii_lowercase();
    if let Some(acc) = account {
        let acc_lc = acc.to_ascii_lowercase();
        if acc_lc.starts_with("github:") && host != "github.com" {
            return false;
        }
        if acc_lc.starts_with("gitlab:") && (host == "github.com" || host == "bitbucket.org") {
            return false;
        }
        if acc_lc.starts_with("bitbucket:") && (host == "github.com" || host == "gitlab.com") {
            return false;
        }
    }
    let mut saw_repo = false;
    let mut matched = false;
    for tok in tokenize(query) {
        if let Some((k, v)) = tok.split_once(':')
            && k.eq_ignore_ascii_case("repo")
        {
            let val = unquote(v).trim_matches('/');
            if let Some((h, rest)) = val.split_once('/')
                && !h.is_empty()
                && !rest.is_empty()
            {
                saw_repo = true;
                let repo_host = if (h.contains('.') || h.contains(':')) && rest.contains('/') {
                    h
                } else {
                    "github.com"
                };
                if repo_host.eq_ignore_ascii_case(&host) {
                    matched = true;
                }
            }
        }
    }
    !saw_repo || matched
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
    if !has_subs(state) {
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
        let mut limited_hosts: HashSet<String> = HashSet::new();
        for query in queries {
            // Stop once every window/phone leaves; back off only queries that need a rate-limited source.
            if !has_subs(state) {
                return Ok(());
            }
            if host::search_waits() && query_needs_host(&query, pr.account.as_deref(), "github.com")
            {
                continue;
            }
            if limited_hosts
                .iter()
                .any(|host| query_needs_host(&query, pr.account.as_deref(), host))
            {
                continue;
            }
            // Search one query at a time so one query's partial error never attaches to another folder.
            let found = pr.search(&[query.as_str()], None)?;
            if let Some(entry) = found.first()
                && entry["authIssue"]["kind"] == "rate_limited"
            {
                let host = entry["authIssue"]["host"]
                    .as_str()
                    .unwrap_or("")
                    .to_ascii_lowercase();
                limited_hosts.insert(host);
            }
        }
    }
    Ok(())
}

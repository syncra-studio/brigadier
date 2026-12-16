//! Keeps the sidebar's pull requests folders live with no window on them: each one's search, as its
//! own filter asks it, is read again every few minutes and kept for `host @ search … --kept`.

use crate::Shared;
use brigadier_core::{host, projects, spaces};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Proposed: how often they're read, with a window open and without.
const SHOWN: Duration = Duration::from_secs(3 * 60);
const HIDDEN: Duration = Duration::from_secs(5 * 60);

/// Reads the folders again when it's time, off the watch's own thread and one pass at a time.
pub(super) fn poll(data: &Path, state: &Shared) {
    /// When the last pass ended; None while one runs.
    static LAST: Mutex<Option<Option<Instant>>> = Mutex::new(Some(None));
    let shown = {
        let s = state.lock().unwrap_or_else(|e| e.into_inner());
        !s.subs.is_empty()
    };
    let every = if shown { SHOWN } else { HIDDEN };
    let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
    if !last.is_some_and(|at| at.is_none_or(|at| at.elapsed() >= every)) {
        return;
    }
    *last = None;
    drop(last);
    let data = data.to_path_buf();
    std::thread::spawn(move || {
        let read = std::panic::catch_unwind(|| refresh(&data));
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
        .and_then(|v| v["live_pr_folders"].as_str().map(|s| s != "false"))
        .unwrap_or(true)
}

fn refresh(data: &Path) -> std::io::Result<()> {
    let saved = spaces::read(data)?;
    let list = projects::list(data).unwrap_or_default();
    // In the projects' order: the words are the key the search is kept by.
    let mut by_space: HashMap<String, Vec<String>> = HashMap::new();
    let mut all_repos: Vec<String> = vec![];
    for p in &list {
        let space = saved.of_project(&p.id).to_string();
        for repo in host::project_repos(data, &p.id) {
            let word = format!(" repo:{repo}");
            by_space
                .entry(space.clone())
                .or_default()
                .push(word.clone());
            all_repos.push(word);
        }
    }
    let mut queries: Vec<String> = vec![];
    let mut push = |id: &str, repos: &[String]| {
        if repos.is_empty() {
            return;
        }
        let prefs = saved.pull_prefs.get(id).cloned().unwrap_or_default();
        let query = prefs.query() + &repos.concat();
        if !queries.contains(&query) {
            queries.push(query);
        }
    };
    let mut kept_spaces = std::collections::HashSet::new();
    for folder in (saved.folders.iter()).filter(|f| f.live == Some(spaces::Live::Pulls)) {
        kept_spaces.insert(folder.space.as_str());
        if let Some(here) = by_space.get(&folder.space) {
            push(&folder.id, here);
        }
    }
    if live_pr_folders_on(data) {
        for space in &saved.spaces {
            if !kept_spaces.contains(space.id.as_str())
                && let Some(here) = by_space.get(&space.id)
            {
                push(&space.id, here);
            }
        }
        push(spaces::INBOX, &all_repos);
    }
    for query in queries {
        // What's left of the hour's reads is the user's own.
        if host::search_waits() {
            break;
        }
        host::pr(data, host::REVIEW)?.search(&[&query], None)?;
    }
    Ok(())
}

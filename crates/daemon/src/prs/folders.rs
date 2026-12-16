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

fn refresh(data: &Path) -> std::io::Result<()> {
    let saved = spaces::read(data)?;
    let folders = (saved.folders.iter()).filter(|f| f.live == Some(spaces::Live::Pulls));
    let mut repos: HashMap<&str, Vec<String>> = HashMap::new();
    let mut queries: Vec<String> = vec![];
    for folder in folders {
        // In the projects' order: the words are the key the search is kept by.
        let here = repos.entry(&folder.space).or_insert_with(|| {
            (projects::list(data).unwrap_or_default().iter())
                .filter(|p| saved.of_project(&p.id) == folder.space)
                .flat_map(|p| host::project_repos(data, &p.id))
                .map(|repo| format!(" repo:{repo}"))
                .collect()
        });
        if here.is_empty() {
            continue;
        }
        let prefs = saved.pull_prefs.get(&folder.id).cloned();
        let query = prefs.unwrap_or_default().query() + &here.concat();
        if !queries.contains(&query) {
            queries.push(query);
        }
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

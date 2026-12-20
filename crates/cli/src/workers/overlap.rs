//! The overlap radar: each live worker's changed files, its commits since it forked from its base
//! and its uncommitted ones, kept in `files.json` in its folder. Read by its row, refreshed off the
//! index's thread at most every 2 s, and written only when it changed, which redraws the row. Its
//! row's overlaps are the files a sibling (a worker of the same lead) touches too.

use super::{Link, read_json, records, write_json};
use brigadier_core as core;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const FILE: &str = "files.json";
const TTL: Duration = Duration::from_secs(2);
/// The most files one worker's row lists.
const MOST: usize = 200;

/// What a worker's branch holds now.
#[derive(Serialize, Deserialize, Clone, Default, PartialEq)]
pub(crate) struct Touched {
    pub branch: String,
    pub base: String,
    /// Its commits past where it forked from its base.
    pub commits: u64,
    /// Its uncommitted files.
    pub dirty: u64,
    pub files: Vec<String>,
}

/// When each worker was last looked at, and whether that look still runs.
static LOOKED: Mutex<Option<HashMap<String, (Instant, bool)>>> = Mutex::new(None);

/// What worker `wid` touches, from its worktree now: none without a branch of its own.
pub(crate) fn now(data: &Path, wid: &str) -> Option<Touched> {
    let lands = core::worktrees::lands(&core::session_dir(data, wid)).ok()??;
    let branch = lands.branch?;
    let cwd = core::load(data, wid).ok()?.cwd;
    let git = |args: &[&str]| super::git(&cwd, args);
    // Where it forked, so the base's own work merged into it since doesn't count as its.
    let from = git(&["merge-base", &lands.base, "HEAD"]).unwrap_or(lands.base_commit);
    let status = git(&["status", "--porcelain", "-z", "--untracked-files=all"])?;
    let dirty = paths(&status);
    let mut files: BTreeSet<String> = (git(&["diff", "--name-only", "-z", &from, "HEAD"]))
        .unwrap_or_default()
        .split('\0')
        .filter(|p| !p.is_empty())
        .map(String::from)
        .collect();
    files.extend(dirty.iter().cloned());
    let commits = git(&["rev-list", "--count", &format!("{from}..HEAD")]);
    Some(Touched {
        branch,
        base: lands.base,
        commits: commits.and_then(|n| n.parse().ok()).unwrap_or(0),
        dirty: dirty.len() as u64,
        files: files.into_iter().take(MOST).collect(),
    })
}

/// What `wid` touches, as last kept, else from its worktree now.
pub(crate) fn touched(data: &Path, wid: &str) -> Option<Touched> {
    read_json(&core::session_dir(data, wid).join(FILE)).or_else(|| now(data, wid))
}

/// The paths in `git status --porcelain -z`, a rename's both.
pub(crate) fn paths(z: &str) -> Vec<String> {
    let mut out = vec![];
    let mut all = z.split('\0').filter(|e| !e.is_empty());
    while let Some(e) = all.next() {
        let (Some(xy), Some(path)) = (e.get(..2), e.get(3..)) else {
            continue;
        };
        out.push(path.to_string());
        if xy.contains(['R', 'C'])
            && let Some(from) = all.next()
        {
            out.push(from.to_string());
        }
    }
    out
}

/// Looks again at `wid` off this thread, at most every `TTL`, one look at a time.
fn refresh(data: &Path, wid: &str) {
    {
        let mut looked = LOOKED.lock().unwrap_or_else(|e| e.into_inner());
        let looked = looked.get_or_insert_with(HashMap::new);
        if looked
            .get(wid)
            .is_some_and(|(at, running)| *running || at.elapsed() < TTL)
        {
            return;
        }
        looked.insert(wid.into(), (Instant::now(), true));
    }
    let (data, wid) = (data.to_path_buf(), wid.to_string());
    std::thread::spawn(move || {
        let path = core::session_dir(&data, &wid).join(FILE);
        if let Some(t) = now(&data, &wid)
            && read_json::<Touched>(&path).as_ref() != Some(&t)
        {
            let _ = write_json(&path, &t);
        }
        let mut looked = LOOKED.lock().unwrap_or_else(|e| e.into_inner());
        looked
            .get_or_insert_with(HashMap::new)
            .insert(wid, (Instant::now(), false));
    });
}

/// A worker's row facts of its branch: branch, base, commits, dirty, merge, mergeNote, files and
/// overlaps. `kind`: its row's, in a word; one that's live is looked at again.
pub(super) fn facts(dir: &Path, l: &Link, kind: &str) -> Value {
    let (Some(data), Some(wid)) = (
        dir.parent().and_then(Path::parent),
        dir.file_name().and_then(|n| n.to_str()),
    ) else {
        return json!({});
    };
    let live = matches!(
        kind,
        "working" | "needsYou" | "limit" | "paused" | "doneNotMerged"
    ) && !l.review["of"].is_string();
    let path = dir.join(FILE);
    let mine = live.then(|| read_json::<Touched>(&path)).flatten();
    if live {
        refresh(data, wid);
    } else if path.exists() {
        let _ = fs::remove_file(&path);
    }
    let lands = core::worktrees::lands(dir).ok().flatten();
    let (branch, base) = match (&mine, &lands) {
        (Some(t), _) => (Some(t.branch.clone()), Some(t.base.clone())),
        (None, Some(l)) => (l.branch.clone(), Some(l.base.clone())),
        _ => (None, None),
    };
    let m = super::merge::read(dir);
    let merge = match m.state.as_str() {
        // At work again: only a merge of its last task that runs now.
        s if kind == "working" => matches!(s, "queued" | "merging").then_some(s),
        _ if kind == "merged" || l.last["merged"] == true => Some("merged"),
        "" => None,
        // A merge that waited, and its lead merged it meanwhile.
        _ if l.last["landed"] == true && !live => Some("merged"),
        s => Some(s),
    };
    let note = (!m.note.is_empty() && merge != Some("merged")).then_some(m.note);
    let files = mine.as_ref().map(|t| t.files.clone()).unwrap_or_default();
    json!({"branch": branch, "base": base,
        "commits": mine.as_ref().map_or(l.last["commits"].clone(), |t| t.commits.into()),
        "dirty": mine.as_ref().map(|t| t.dirty), "merge": merge, "mergeNote": note,
        "overlaps": overlaps(data, wid, &l.parent, &files), "files": files})
}

/// The files of `mine` a live sibling of `wid` under `parent` touches too, each with who.
fn overlaps(data: &Path, wid: &str, parent: &str, mine: &[String]) -> Value {
    if mine.is_empty() {
        return json!([]);
    }
    let mine: BTreeSet<&String> = mine.iter().collect();
    let mut by: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for r in records(data, parent).iter().filter(|r| r.wid != wid) {
        let theirs = core::session_dir(data, &r.wid).join(FILE);
        for f in read_json::<Touched>(&theirs).map_or(vec![], |t| t.files) {
            if mine.contains(&f) {
                by.entry(f).or_default().push(r.wid.clone());
            }
        }
    }
    (by.into_iter())
        .map(|(file, workers)| json!({"file": file, "workers": workers}))
        .collect()
}

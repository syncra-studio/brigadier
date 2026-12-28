//! The overlap radar: each live worker's changed files, its commits since it forked from its base
//! and its uncommitted ones, kept in `files.json` in its folder; a folder chat's claimed repos'
//! too, each path under its repo's name. Read by its row, refreshed off the index's thread at most
//! every 10 s, and written only when it changed, which redraws the row, and each sibling's (a
//! worker of the same lead) whose overlaps with it changed. Its row's overlaps are the files a
//! sibling touches too, over both whole lists; the row shows at most `MOST` of each. A look that
//! finds a file new to a pair tells their lead and both of them, once per pair and file (`tell`).

use super::{Link, read_json, records, write_json};
use brigadier_core as core;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const FILE: &str = "files.json";
const TTL: Duration = Duration::from_secs(10);
/// The most files, and overlaps, one worker's row lists.
const MOST: usize = 200;
/// In its lead's folder: the files each pair of its workers was told of.
const TOLD: &str = "overlaps.json";
/// The most files one message lists, and lines one file.
const SAID: usize = 5;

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

/// Each lead's live workers' files, read once for all its rows in a pass.
type Family = Arc<Vec<(String, BTreeSet<String>)>>;
static FAMILY: Mutex<Option<HashMap<String, (Instant, Family)>>> = Mutex::new(None);

/// What worker `wid` touches, from its worktree and its claimed repos' now: none without a branch,
/// nor while its worktree is still being made, when every file not there yet reads as deleted.
pub(crate) fn now(data: &Path, wid: &str) -> Option<Touched> {
    let dir = core::session_dir(data, wid);
    let making = |dir: &Path| {
        core::worktree_setup::setup_state(dir, false)["steps"][0]["state"] == "running"
    };
    if making(&dir) {
        return None;
    }
    let own = core::worktrees::lands(&dir).ok().flatten();
    let mut t = match own.filter(|l| l.branch.is_some()) {
        Some(l) => one(&core::load(data, wid).ok()?.cwd, l, "")?,
        None => Touched::default(),
    };
    for (name, rec) in core::folder::claims(&dir) {
        if making(&rec) {
            continue;
        }
        let (Some(l), Some(cwd)) = (
            core::worktrees::lands(&rec).ok().flatten(),
            core::worktrees::folder(&rec),
        ) else {
            continue;
        };
        let Some(c) = one(&cwd.display().to_string(), l, &format!("{name}/")) else {
            continue;
        };
        if t.branch.is_empty() {
            (t.branch, t.base) = (c.branch, c.base);
        }
        (t.commits, t.dirty) = (t.commits + c.commits, t.dirty + c.dirty);
        t.files.extend(c.files);
    }
    (!t.branch.is_empty()).then_some(t)
}

/// One repository's: its files each under `prefix`.
fn one(cwd: &str, lands: core::worktrees::Lands, prefix: &str) -> Option<Touched> {
    let branch = lands.branch?;
    let git = |args: &[&str]| super::git(cwd, args);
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
        files: files.into_iter().map(|f| format!("{prefix}{f}")).collect(),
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
        let was = read_json::<Touched>(&path);
        let new = now(&data, &wid).filter(|t| was.as_ref() != Some(t));
        if let Some(t) = &new {
            let _ = write_json(&path, t);
            redraw(
                &data,
                &wid,
                was.map(|w| w.files).unwrap_or_default(),
                &t.files,
            );
        }
        (LOOKED.lock().unwrap_or_else(|e| e.into_inner()))
            .get_or_insert_with(HashMap::new)
            .insert(wid.clone(), (Instant::now(), false));
        if let Some(t) = new {
            tell(&data, &wid, &t.files);
        }
    });
}

/// Tells worker `wid`'s lead, and it and each live sibling that touches one of `files` too, once
/// per pair and file: the lead with its next input, never woken (`told::notice`), each worker in
/// the turn it runs, else with its next input, so a finished or paused one isn't woken.
fn tell(data: &Path, wid: &str, files: &[String]) {
    static TELLING: Mutex<()> = Mutex::new(());
    let Some(l) = super::link(data, wid) else {
        return;
    };
    for (other, theirs) in family(data, &l.parent).iter().filter(|(w, _)| w != wid) {
        let both: Vec<&String> = files.iter().filter(|f| theirs.contains(*f)).collect();
        if both.is_empty() {
            continue;
        }
        let Some(o) = super::link(data, other) else {
            continue;
        };
        let one = TELLING.lock().unwrap_or_else(|e| e.into_inner());
        let path = core::session_dir(data, &l.parent).join(TOLD);
        let mut told: BTreeMap<String, BTreeSet<String>> = read_json(&path).unwrap_or_default();
        let pair = format!("{}.{}", wid.min(other), wid.max(other));
        let said = told.entry(pair).or_default();
        // Its place in what the pair was told: a crash before it's kept can't say it twice.
        let nth = said.len();
        let new: Vec<&String> = both.into_iter().filter(|f| !said.contains(*f)).collect();
        if new.is_empty() {
            continue;
        }
        said.extend(new.iter().map(|f| f.to_string()));
        let at: Vec<(String, String)> = (new.iter().take(SAID))
            .map(|f| (lines(data, wid, f), lines(data, other, f)))
            .collect();
        let list = |row: &dyn Fn(&(String, String)) -> String| {
            let mut out: String = at.iter().map(|a| format!("\n- {}", row(a))).collect();
            if new.len() > SAID {
                out += &format!("\n- and {} more", new.len() - SAID);
            }
            out
        };
        let text = format!(
            "[Workers {} ({wid}) and {} ({other}) both changed the same files, so their branches may conflict:{}\nBrigadier tells both. Step in only if one should leave a file to the other: `brigadier send <id> \"…\"`.]",
            l.title,
            o.title,
            list(&|(mine, its)| format!("{mine} in {wid}, {its} in {other}")),
        );
        let key = format!("overlap-{}-{nth}", wid.min(other));
        let kept = super::result::told::notice(data, &l.parent, wid.max(other), &key, &text)
            .and_then(|_| write_json(&path, &told));
        drop(one);
        if let Err(e) = kept {
            eprintln!("brigadierd: telling {} of an overlap: {e}", l.parent);
            continue;
        }
        let word = |to: &str, from: &str, title: &str, rows: String| {
            let text = format!(
                "[Worker {title} ({from}), of the same lead, changed files you changed too:{rows}\nKeep your edits there to what your task needs. If you both need the same lines, agree on who changes them: `brigadier send {from} \"…\"`. Your lead knows. This needs no reply: go on with your task.]"
            );
            let key = format!("overlap-{from}-{nth}");
            let (d, t, f) = (data.to_path_buf(), to.to_string(), from.to_string());
            let (k, words) = (key.clone(), text.clone());
            crate::control::tell_or(data, to, &key, &text, false, move || {
                if let Err(e) = super::result::told::notice(&d, &t, &f, &k, &words) {
                    eprintln!("brigadierd: telling {t} of an overlap: {e}");
                }
            });
        };
        let rows = list(&|(mine, its)| format!("yours {mine}, theirs {its}"));
        word(wid, other, &o.title, rows);
        let rows = list(&|(mine, its)| format!("yours {its}, theirs {mine}"));
        word(other, wid, &l.title, rows);
    }
}

/// `file` with the lines where worker `wid` changed it, in its own copy: "src/a.rs:12,40".
fn lines(data: &Path, wid: &str, file: &str) -> String {
    let dir = core::session_dir(data, wid);
    let claimed = core::folder::claims(&dir).into_iter().find_map(|(n, rec)| {
        let path = file.strip_prefix(&format!("{n}/"))?;
        let cwd = core::worktrees::folder(&rec)?.display().to_string();
        Some((cwd, core::worktrees::lands(&rec).ok()??, path))
    });
    let own = || {
        Some((
            core::load(data, wid).ok()?.cwd,
            core::worktrees::lands(&dir).ok()??,
            file,
        ))
    };
    let diff = claimed.or_else(own).and_then(|(cwd, l, path)| {
        let from = super::git(&cwd, &["merge-base", &l.base, "HEAD"]).unwrap_or(l.base_commit);
        let path = format!(":(top,literal){path}");
        let args = [
            "diff",
            "-U0",
            "--no-ext-diff",
            "--no-color",
            &from,
            "--",
            &path,
        ];
        super::git(&cwd, &args)
    });
    let mut at: Vec<String> = (diff.unwrap_or_default().lines())
        .filter_map(|l| l.strip_prefix("@@ ")?.split(' ').nth(1)?.strip_prefix('+'))
        .filter_map(|l| l.split(',').next()?.parse::<u64>().ok())
        .map(|n| n.max(1).to_string())
        .take(SAID + 1)
        .collect();
    if at.len() > SAID {
        at[SAID] = "…".into();
    }
    // A new file git doesn't track yet has no diff: all of it is its own.
    if at.is_empty() {
        at.push("1".into());
    }
    format!("{file}:{}", at.join(","))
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
    ) && !l.review["of"].is_string()
        // Nor a Mockups board's reviewer, which changes nothing of its own.
        && l.asked["board"] != "reviewer"
        && !dir.join("archived").exists();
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
    let files = mine.as_ref().map_or(&[][..], |t| &t.files[..]);
    json!({"branch": branch, "base": base,
        "commits": mine.as_ref().map_or(l.last["commits"].clone(), |t| t.commits.into()),
        "dirty": mine.as_ref().map(|t| t.dirty), "merge": merge, "mergeNote": note,
        "overlaps": overlaps(data, wid, &l.parent, files),
        "files": files.iter().take(MOST).collect::<Vec<_>>()})
}

/// Lead `parent`'s live workers' files, as last kept: read every 5 s at most, so a pass over
/// its rows reads each once, and again once one's files change.
fn family(data: &Path, parent: &str) -> Family {
    let mut kept = FAMILY.lock().unwrap_or_else(|e| e.into_inner());
    let kept = kept.get_or_insert_with(HashMap::new);
    if let Some((_, f)) = kept.get(parent).filter(|(at, _)| at.elapsed() < TTL / 2) {
        return f.clone();
    }
    let all = (records(data, parent).into_iter()).filter_map(|r| {
        let dir = core::session_dir(data, &r.wid);
        let t = read_json::<Touched>(&dir.join(FILE)).filter(|_| !dir.join("archived").exists())?;
        Some((r.wid, t.files.into_iter().collect()))
    });
    let f: Family = Arc::new(all.collect());
    kept.insert(parent.into(), (Instant::now(), f.clone()));
    f
}

/// Worker `wid`'s files went from `was` to `now`: each live sibling one of them touches is drawn
/// again, its file kept as it is, so its overlaps never go stale.
fn redraw(data: &Path, wid: &str, was: Vec<String>, now: &[String]) {
    let Some(parent) = super::link(data, wid).map(|l| l.parent) else {
        return;
    };
    let was: BTreeSet<String> = was.into_iter().collect();
    let now: BTreeSet<String> = now.iter().cloned().collect();
    let moved: BTreeSet<&String> = was.symmetric_difference(&now).collect();
    if let Some(kept) = FAMILY.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        kept.remove(&parent);
    }
    for (w, theirs) in family(data, &parent).iter() {
        if w != wid && theirs.iter().any(|f| moved.contains(f)) {
            let path = core::session_dir(data, w).join(FILE);
            if let Some(t) = read_json::<Touched>(&path) {
                let _ = write_json(&path, &t);
            }
        }
    }
}

/// The files of `mine` a live sibling of `wid` under `parent` touches too, each with who.
fn overlaps(data: &Path, wid: &str, parent: &str, mine: &[String]) -> Value {
    if mine.is_empty() {
        return json!([]);
    }
    let all = family(data, parent);
    let mut by: BTreeMap<&String, Vec<&String>> = BTreeMap::new();
    for (w, theirs) in all.iter().filter(|(w, _)| w != wid) {
        for f in mine.iter().filter(|f| theirs.contains(*f)) {
            by.entry(f).or_default().push(w);
        }
    }
    (by.into_iter().take(MOST))
        .map(|(file, workers)| json!({"file": file, "workers": workers}))
        .collect()
}

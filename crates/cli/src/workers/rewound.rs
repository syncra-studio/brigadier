//! A rewind cuts off the workers its dropped turns started [D384]: each stops with its own
//! workers, no result of theirs goes on, and what they merged into the session's branch goes back
//! with the agent's other changes when the files do. Their sessions stay, marked, to open or
//! archive. Workers started before the point keep running; one the dropped turns sent a message
//! is told once to drop that part [D57].

use super::{below, end, ended, git, link, read_json, records, working};
use brigadier_core::{self as core, rewind::Merged};
use serde_json::json;
use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::path::Path;

/// In a cut-off worker's own folder: the rewind that cut it off.
pub(crate) const MARK: &str = "rewound";

/// In a lead's folder, one per rewind from before it runs to the end of its cut: the workers it
/// cuts off, so a daemon that dies between the two, or a stop that fails, finishes the cut later.
const PENDING: &str = "rewind-cut";

/// Before rewind `op` of session `id`: the workers it will cut off, kept till `finish`.
pub(crate) fn begin(data: &Path, id: &str, op: &str, wids: &[String]) -> io::Result<()> {
    let dir = core::session_dir(data, id).join(PENDING);
    std::fs::create_dir_all(&dir)?;
    core::write_atomic(&dir.join(op), json!(wids).to_string().as_bytes())
}

/// Whether session `id` has a cut to finish.
pub(crate) fn pending(data: &Path, id: &str) -> bool {
    !journals(&core::session_dir(data, id)).is_empty()
}

/// The rewinds with a cut kept in session `dir`, by op.
fn journals(dir: &Path) -> Vec<String> {
    (std::fs::read_dir(dir.join(PENDING))
        .into_iter()
        .flatten()
        .flatten())
    .filter_map(|e| e.file_name().into_string().ok())
    .filter(|n| !n.starts_with('.'))
    .collect()
}

/// Under session `id`'s queue lock, which every rewind runs under, so none is under way here: of
/// the cuts pending, `op`'s alone or all (`None`), the rewinds that went through. One whose rewind
/// didn't is forgotten; none while a rewind cut short is still to settle, which may yet apply it.
pub(crate) fn due(data: &Path, id: &str, op: Option<&str>) -> Vec<String> {
    let dir = core::session_dir(data, id);
    if core::rewind::pending(&dir) {
        return vec![];
    }
    let ops: Vec<String> = match op {
        Some(op) => vec![op.into()],
        None => journals(&dir),
    };
    let Ok(f) = core::fold(&dir, true) else {
        return vec![];
    };
    let mut due = vec![];
    for op in ops {
        let at = dir.join(PENDING).join(&op);
        if f.fold.rewinds.contains(&op) {
            // Before the queue's lock goes, so no result of theirs goes in ahead of the cut.
            let wids: Vec<String> = read_json(&at).unwrap_or_default();
            mark(data, id, &op, &wids);
            due.push(op);
        } else if let Err(e) = std::fs::remove_file(&at)
            && e.kind() != io::ErrorKind::NotFound
        {
            eprintln!("brigadierd: rewind {id}: {e}");
        }
    }
    due
}

/// Outside the queue's lock, as a worker's stop takes its family's: cuts off each rewind of `due`
/// still pending, then forgets it, keeping any worker whose stop failed for the next try. One at
/// a time, by a lock of its own, so two callers that found the same never both stop its workers.
pub(crate) fn finish(data: &Path, id: &str, due: Vec<String>) {
    let dir = core::session_dir(data, id).join(PENDING);
    if due.is_empty() {
        return;
    }
    let one = std::fs::create_dir_all(&dir).and_then(|()| {
        let lock = std::fs::File::create(dir.join(".lock"))?;
        lock.lock().map(|()| lock)
    });
    if let Err(e) = one {
        return eprintln!("brigadierd: rewind {id}: {e}");
    }
    for op in due {
        let at = dir.join(&op);
        let Some(wids) = read_json::<Vec<String>>(&at) else {
            continue;
        };
        let failed = cut(data, id, &op, &wids);
        let kept = match failed.is_empty() {
            true => std::fs::remove_file(&at),
            false => core::write_atomic(&at, json!(failed).to_string().as_bytes()),
        };
        if let Err(e) = kept {
            eprintln!("brigadierd: rewind {id}: {e}");
        }
    }
}

/// Whether a rewind of its lead's, or of a lead above it, cut worker `wid` off.
pub(crate) fn cut_off(data: &Path, wid: &str) -> bool {
    core::session_dir(data, wid).join(MARK).exists()
}

/// The workers session `id` started at or after its message `cid`, as its chat stands now: those
/// a rewind to `cid` cuts off. A mockup's worker ends with its mockup [mockup-rebuild D107]; a
/// reviewer of work from before the point stays with that work [D3026].
pub(crate) fn after(data: &Path, id: &str, cid: &str) -> Vec<String> {
    let dir = core::session_dir(data, id);
    let all = started(&dir);
    let at = all.iter().position(|(_, c)| c == cid).unwrap_or(all.len());
    let mut ids: Vec<String> = all.into_iter().skip(at).filter_map(|(w, _)| w).collect();
    let all = ids.clone();
    let cut = |w: &str| all.iter().any(|a| a == w);
    ids.retain(|w| {
        let mark = link(data, w).map(|l| l.review).unwrap_or_default();
        mark["of"]
            .as_str()
            .is_none_or(|of| of == "session" || cut(of))
    });
    ids
}

/// Session `dir`'s chat as it stands now, each turn (`None`, its cid) and each worker started in
/// it (with that cid). A steer or an answer has a cid of its own but runs in the turn it joins.
fn started(dir: &Path) -> Vec<(Option<String>, String)> {
    let Ok(f) = core::fold(dir, true) else {
        return vec![];
    };
    let turns: BTreeSet<&str> = f.fold.boundaries.iter().map(|b| b.cid.as_str()).collect();
    let (mut cid, mut all) = (String::new(), vec![]);
    let _ = core::rewind::read_active(dir, |i| {
        if i["kind"] == "input"
            && let Some(c) = i["cid"].as_str().filter(|c| turns.contains(c))
        {
            cid = c.into();
            all.push((None, cid.clone()));
        }
        if i["event"] == "worker" && i["phase"] == "started" {
            all.extend(i["id"].as_str().map(|w| (Some(w.to_string()), cid.clone())));
        }
    });
    all
}

/// Of session `id`'s workers still at work and not in `cut`, each with what the turns from its
/// message `cid` on sent it, by message id, read before the rewind drops them [D57].
pub(crate) fn sent(data: &Path, id: &str, cid: &str, cut: &[String]) -> Sent {
    let dir = core::session_dir(data, id);
    let Ok(f) = core::fold(&dir, true) else {
        return Sent::new();
    };
    let turns: BTreeSet<&str> = f.fold.boundaries.iter().map(|b| b.cid.as_str()).collect();
    let (mut past, mut sent) = (false, Sent::new());
    let mut held: BTreeMap<String, (String, String)> = BTreeMap::new();
    let _ = core::rewind::read_active(&dir, |i| {
        past |= i["kind"] == "input" && i["cid"] == cid && turns.contains(cid);
        if i["event"] != "peer" {
            return;
        }
        let mid = i["mid"].as_str().unwrap_or("").to_string();
        // A Send anyway's note names only the message its stopped one held.
        let (to, text) = match (i["to"].as_str(), i["text"].as_str()) {
            (Some(to), Some(text)) if i["worker"] == true => (to.to_string(), text.to_string()),
            _ => match held.get(&mid) {
                Some(m) => m.clone(),
                None => return,
            },
        };
        held.insert(mid.clone(), (to.clone(), text.clone()));
        if past && i["phase"] == "sent" {
            sent.entry(to).or_default().push((mid, text));
        }
    });
    let now = working(data, id);
    sent.retain(|w, _| !cut.contains(w) && busy(data, &now, w));
    sent
}

/// By worker, each message the dropped turns sent it: its id and words.
pub(crate) type Sent = BTreeMap<String, Vec<(String, String)>>;

/// Tells each worker of `sent` once, by rewind `op` of lead `id`, that the user rewound past what
/// it was sent there, so it drops that part and carries on [D57]: at once, or with its next input
/// where it's paused or one of those messages still waits, so it never comes first.
// shortcut: a daemon that dies between the rewind and these tells doesn't tell them; keep them in
// the cut's journal if that shows.
pub(crate) fn tell(data: &Path, id: &str, op: &str, sent: Sent) {
    for (w, msgs) in sent {
        let x = (msgs.iter())
            .map(|(_, t)| format!("\"{t}\""))
            .collect::<Vec<_>>();
        let text = format!(
            "[The user rewound past the turns that sent you {}; drop that part and carry on with the rest.]",
            x.join(", ")
        );
        let dir = core::session_dir(data, &w);
        let waits = msgs.iter().any(|(mid, _)| crate::queue::pending(&dir, mid));
        if waits || link(data, &w).is_some_and(|l| l.paused) {
            let key = format!("rw-{op}");
            if let Err(e) = super::result::told::notice(data, &w, id, &key, &text) {
                eprintln!("brigadierd: rewind {id}: telling {w}: {e}");
            }
        } else {
            crate::control::tell(data, &w, &format!("rw-{op}"), &text, true);
        }
    }
}

/// Workers below `id` at work or held on a quota card, so a rewind cancels their hold too.
fn active(data: &Path, id: &str) -> Vec<String> {
    let mut now = working(data, id);
    for r in below(data, id) {
        if r.state == "held" && !now.contains(&r.wid) {
            now.push(r.wid);
        }
    }
    now
}

/// Whether worker `w` has anything to stop: it, or one of its own, works now (`now`), or it's paused.
fn busy(data: &Path, now: &[String], w: &str) -> bool {
    now.iter().any(|n| n == w)
        || link(data, w).is_some_and(|l| l.paused)
        || below(data, w).iter().any(|r| now.contains(&r.wid))
}

/// Of `wids`, the titles of those a rewind would stop: what its confirmation names.
pub(crate) fn stops(data: &Path, id: &str, wids: &[String]) -> Vec<String> {
    let now = active(data, id);
    (records(data, id).into_iter())
        .filter(|r| wids.contains(&r.wid) && busy(data, &now, &r.wid))
        .map(|r| r.title)
        .collect()
}

/// What the workers a rewind cuts off brought into its session's branch: each path with the
/// message the first of them to change it started under, and by worker the paths each changed.
#[derive(Default)]
pub(crate) struct Landed {
    pub paths: Merged,
    pub by: BTreeMap<String, BTreeSet<String>>,
}

/// Of the workers in `landed`, the titles of those with a path of `going`, what the restore puts
/// back: what its confirmation names beside those it stops.
pub(crate) fn merges(
    data: &Path,
    id: &str,
    landed: &Landed,
    going: &BTreeSet<String>,
) -> Vec<String> {
    (records(data, id).into_iter())
        .filter(|r| (landed.by.get(&r.wid)).is_some_and(|p| !p.is_disjoint(going)))
        .map(|r| r.title)
        .collect()
}

/// The paths `wids`' own commits brought into session `id`'s branch, where they landed: a restore
/// takes them back as the agent's, even where they landed between turns after the first of them
/// to change one started. Only workers' own commits, by their reflogs, never what they rebased
/// onto or merged in; only a path no other commit, nor a merge by an edit of its own, changed
/// since that first one started, and one the checkout still has as the commit of theirs the branch
/// has it from left it, so an edit of the user's stays theirs.
pub(crate) fn merged(data: &Path, id: &str, wids: &[String]) -> Landed {
    let dir = core::session_dir(data, id);
    let Ok(cwd) = core::load(data, id).map(|s| s.cwd) else {
        return Landed::default();
    };
    let names = |out: Option<String>| -> Vec<String> {
        (out.iter().flat_map(|n| n.split('\0')))
            .filter(|p| !p.is_empty())
            .map(String::from)
            .collect()
    };
    // What commit `c` changed; of a merge, what it changed itself, as no side had it.
    let changed = |c: &str| {
        let args = [
            "diff-tree",
            "-c",
            "--no-commit-id",
            "--name-only",
            "--no-renames",
            "-r",
            "-z",
            c,
        ];
        names(git(&cwd, &args))
    };
    // In the order they started: each with its start's message and its base.
    let order: Vec<(String, String)> = (started(&dir).into_iter())
        .filter_map(|(w, c)| w.filter(|w| wids.contains(w)).map(|w| (w, c)))
        .collect();
    // Each landed commit of theirs with what it changed; each path with the workers that changed
    // it, in the order they started.
    let (mut mine, mut base) = (BTreeMap::new(), BTreeMap::new());
    let mut touched: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for (n, (w, _)) in order.iter().enumerate() {
        let (Ok(Some(l)), Ok(spec)) = (
            core::worktrees::lands(&core::session_dir(data, w)),
            core::load(data, w),
        ) else {
            continue;
        };
        let Some(own) = super::result::own(&spec.cwd, &l.base_commit) else {
            continue;
        };
        base.insert(n, l.base_commit);
        for c in own {
            if git(&cwd, &["merge-base", "--is-ancestor", &c, "HEAD"]).is_none() {
                continue;
            }
            let paths = changed(&c);
            for p in &paths {
                let by = touched.entry(p.clone()).or_default();
                if !by.contains(&n) {
                    by.push(n);
                }
            }
            mine.insert(c, paths);
        }
    }
    // A path someone else changed since the first of them started stays as it is.
    let (mut other, mut newest) = (BTreeSet::new(), BTreeMap::new());
    let mut groups: BTreeMap<usize, Vec<&String>> = BTreeMap::new();
    for (p, by) in &touched {
        groups.entry(by[0]).or_default().push(p);
    }
    for (first, paths) in &groups {
        let range = format!("{}..HEAD", base[first]);
        let mut args = vec!["rev-list", "--full-history", &range, "--"];
        args.extend(paths.iter().map(|p| p.as_str()));
        let since = git(&cwd, &args).unwrap_or_default();
        for c in since.lines().filter(|c| !mine.contains_key(*c)) {
            other.extend(changed(c).into_iter().filter(|p| paths.contains(&p)));
        }
    }
    // The rest by the commit the branch has each from, as its history follows the side of a
    // merge that kept it: one of theirs, whoever started first and whatever landed after.
    for p in touched.keys().filter(|p| !other.contains(*p)) {
        if let Some(c) = git(&cwd, &["log", "-1", "--format=%H", "HEAD", "--", p])
            && mine.contains_key(&c)
        {
            newest.insert(p.clone(), c);
        }
    }
    // And one the checkout has otherwise than that commit left it.
    let mut last: BTreeMap<&String, Vec<&String>> = BTreeMap::new();
    for (p, c) in &newest {
        last.entry(c).or_default().push(p);
    }
    for (c, paths) in last {
        let mut args = vec![
            "diff",
            "--name-only",
            "--no-renames",
            "-z",
            c.as_str(),
            "--",
        ];
        args.extend(paths.iter().map(|p| p.as_str()));
        other.extend(names(git(&cwd, &args)));
    }
    let mut landed = Landed::default();
    let kept = |p: &String| newest.contains_key(p) && !other.contains(p);
    for (p, by) in touched.into_iter().filter(|(p, _)| kept(p)) {
        for &n in &by {
            landed
                .by
                .entry(order[n].0.clone())
                .or_default()
                .insert(p.clone());
        }
        landed.paths.insert(p, order[by[0]].1.clone());
    }
    landed
}

/// Marks `wids` and their own workers as cut off by rewind `op`, so no result of theirs goes on or
/// wakes a stopped one.
fn mark(data: &Path, id: &str, op: &str, wids: &[String]) {
    for w in wids {
        for x in std::iter::once(w.clone()).chain(below(data, w).into_iter().map(|r| r.wid)) {
            let dir = core::session_dir(data, &x);
            if dir.exists()
                && let Err(e) = core::write_atomic(&dir.join(MARK), op.as_bytes())
            {
                eprintln!("brigadierd: rewind {id}: marking {x}: {e}");
            }
        }
    }
}

/// Cuts off `wids` for rewind `op`: marked again for any worker one started since, then those at
/// work ended as the user's Stop ends them, the lead's row saying the rewind ended those it did.
/// Those whose stop failed.
fn cut(data: &Path, id: &str, op: &str, wids: &[String]) -> Vec<String> {
    mark(data, id, op, wids);
    let now = active(data, id);
    let mine: Vec<String> = (wids.iter())
        .filter(|w| busy(data, &now, w))
        .cloned()
        .collect();
    let (mut stopped, mut failed) = (vec![], vec![]);
    for w in mine {
        match end(data, id, &w, "user") {
            Ok(()) => stopped.push(w),
            Err(e) => {
                eprintln!("brigadierd: rewind {id}: stopping {w}: {e}");
                failed.push(w);
            }
        }
    }
    if !stopped.is_empty() {
        ended(data, id, &stopped, "rewind");
    }
    failed
}

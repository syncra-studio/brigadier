//! A rewind cuts off the workers its dropped turns started [D384]: each stops with its own
//! workers, no result of theirs goes on, and what they merged into the session's branch goes back
//! with the agent's other changes when the files do. Their sessions stay, marked, to open or
//! archive. Workers started before the point are left as they are.

use super::{below, end, ended, git, link, read_json, records, working};
use brigadier_core::{self as core, rewind::Merged};
use serde_json::json;
use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::path::Path;

/// In a cut-off worker's own folder: the rewind that cut it off.
pub(crate) const MARK: &str = "rewound";

/// In a lead's folder, one per rewind from before it runs to the end of its cut: the workers it
/// cuts off, so a daemon that dies between the two finishes the cut when it's back.
const PENDING: &str = "rewind-cut";

/// Before rewind `op` of session `id`: the workers it will cut off, kept till `finish`.
pub(crate) fn begin(data: &Path, id: &str, op: &str, wids: &[String]) -> io::Result<()> {
    let dir = core::session_dir(data, id).join(PENDING);
    std::fs::create_dir_all(&dir)?;
    core::write_atomic(&dir.join(op), json!(wids).to_string().as_bytes())
}

/// Whether session `id` has a cut to finish.
pub(crate) fn pending(data: &Path, id: &str) -> bool {
    std::fs::read_dir(core::session_dir(data, id).join(PENDING))
        .is_ok_and(|mut d| d.next().is_some())
}

/// After rewind `op` of session `id`, or every one there once it's settled after a crash (`None`):
/// its workers cut off if it went through, then forgotten. Over again, it does nothing twice.
pub(crate) fn finish(data: &Path, id: &str, op: Option<&str>) {
    let dir = core::session_dir(data, id);
    let ops: Vec<String> = match op {
        Some(op) => vec![op.into()],
        None => (std::fs::read_dir(dir.join(PENDING))
            .into_iter()
            .flatten()
            .flatten())
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| !n.starts_with('.'))
        .collect(),
    };
    for op in ops {
        let at = dir.join(PENDING).join(&op);
        let Some(wids) = read_json::<Vec<String>>(&at) else {
            continue;
        };
        if core::fold(&dir, true).is_ok_and(|f| f.fold.rewinds.contains(&op)) {
            cut(data, id, &op, &wids);
        }
        if let Err(e) = std::fs::remove_file(&at) {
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
/// reviewer of work from before the point stays with that work, and a verifier with the discovery
/// reviewer it checks [D3026].
pub(crate) fn after(data: &Path, id: &str, cid: &str) -> Vec<String> {
    let dir = core::session_dir(data, id);
    let all = started(&dir);
    let at = all.iter().position(|(_, c)| c == cid).unwrap_or(all.len());
    let mut ids: Vec<String> = all.into_iter().skip(at).filter_map(|(w, _)| w).collect();
    ids.retain(|w: &String| core::mockup::of_worker(&dir, w).is_none());
    let all = ids.clone();
    let cut = |w: &str| all.iter().any(|a| a == w);
    ids.retain(|w| {
        let mark = link(data, w).map(|l| l.review).unwrap_or_default();
        // A verifier goes with the discovery reviewer it checks, whenever it started.
        match (mark["found"].as_str(), mark["of"].as_str()) {
            (Some(find), _) => cut(find),
            (None, Some(of)) => of == "session" || cut(of),
            _ => true,
        }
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

/// Whether worker `w` has anything to stop: it, or one of its own, works now (`now`), or it's paused.
fn busy(data: &Path, now: &[String], w: &str) -> bool {
    now.iter().any(|n| n == w)
        || link(data, w).is_some_and(|l| l.paused)
        || below(data, w).iter().any(|r| now.contains(&r.wid))
}

/// Of `wids`, the titles of those a rewind would stop: what its confirmation names.
pub(crate) fn stops(data: &Path, id: &str, wids: &[String]) -> Vec<String> {
    let now = working(data, id);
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
/// onto or merged in; only a path no other commit changed since that first one started, and one
/// the checkout still has as the last of them left it, so an edit of the user's stays theirs.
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
    let changed = |c: &str| {
        let args = [
            "diff-tree",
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
    let (mut mine, mut base) = (BTreeSet::new(), BTreeMap::new());
    // Each path: the workers that changed it in landed commits of their own, in order, and the
    // newest such commit of the last of them.
    let mut touched: BTreeMap<String, (Vec<usize>, String)> = BTreeMap::new();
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
        // Newest first.
        for c in own {
            if git(&cwd, &["merge-base", "--is-ancestor", &c, "HEAD"]).is_none() {
                continue;
            }
            for p in changed(&c) {
                let (by, last) = touched.entry(p).or_insert_with(|| (vec![], c.clone()));
                if by.last() != Some(&n) {
                    if by.last().is_some() {
                        *last = c.clone();
                    }
                    by.push(n);
                }
            }
            mine.insert(c);
        }
    }
    // A path someone else changed since the first of them started, or the checkout has otherwise
    // than the last of them left it, stays as it is.
    let mut other = BTreeSet::new();
    let mut groups: BTreeMap<(usize, &String), Vec<&String>> = BTreeMap::new();
    for (p, (by, last)) in &touched {
        groups.entry((by[0], last)).or_default().push(p);
    }
    for ((first, last), paths) in &groups {
        let paths = paths.iter().map(|p| p.as_str());
        let mut args = vec![
            "diff",
            "--name-only",
            "--no-renames",
            "-z",
            last.as_str(),
            "--",
        ];
        args.extend(paths.clone());
        other.extend(names(git(&cwd, &args)));
        let range = format!("{}..HEAD", base[first]);
        let mut args = vec!["rev-list", "--no-merges", "--full-history", &range, "--"];
        args.extend(paths);
        let since = git(&cwd, &args).unwrap_or_default();
        for c in since.lines().filter(|c| !mine.contains(*c)) {
            other.extend(changed(c));
        }
    }
    let mut landed = Landed::default();
    for (p, (by, _)) in touched.into_iter().filter(|(p, _)| !other.contains(p)) {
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

/// Cuts off `wids` for rewind `op`: each and its own workers marked first, so no result of theirs
/// goes on or wakes a stopped one, then those at work ended as the user's Stop ends them, the
/// lead's row saying the rewind ended them.
fn cut(data: &Path, id: &str, op: &str, wids: &[String]) {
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
    let now = working(data, id);
    let mine: Vec<String> = (wids.iter())
        .filter(|w| busy(data, &now, w))
        .cloned()
        .collect();
    for w in &mine {
        if let Err(e) = end(data, id, w, "user") {
            eprintln!("brigadierd: rewind {id}: stopping {w}: {e}");
        }
    }
    if !mine.is_empty() {
        ended(data, id, &mine, "rewind");
    }
}

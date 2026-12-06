//! A rewind cuts off the workers its dropped turns started [D384]: each stops with its own
//! workers, no result of theirs goes on, and what they merged into the session's branch goes back
//! with the agent's other changes when the files do. Their sessions stay, marked, to open or
//! archive. Workers started before the point are left as they are.

use super::{below, end, ended, git, link, read_json, records, working};
use brigadier_core::{self as core, rewind::Merged};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::path::Path;

/// In a cut-off worker's own folder: the rewind that cut it off.
pub(crate) const MARK: &str = "rewound";

/// In a lead's folder from before its rewind to the end of the cut: the rewind and the workers it
/// cuts off, so a daemon that dies between the two finishes the cut when it's back.
const PENDING: &str = "rewind-cut.json";

/// Before rewind `op` of session `id`: the workers it will cut off, kept till `finish`.
pub(crate) fn begin(data: &Path, id: &str, op: &str, wids: &[String]) -> io::Result<()> {
    let at = core::session_dir(data, id).join(PENDING);
    core::write_atomic(&at, json!({"op": op, "wids": wids}).to_string().as_bytes())
}

/// Whether session `id` has a cut to finish.
pub(crate) fn pending(data: &Path, id: &str) -> bool {
    core::session_dir(data, id).join(PENDING).exists()
}

/// After a rewind of session `id`, or once it's settled after a crash: its workers cut off if it
/// went through, then forgotten. Over again, it does nothing twice.
pub(crate) fn finish(data: &Path, id: &str) {
    let dir = core::session_dir(data, id);
    let Some(v) = read_json::<Value>(&dir.join(PENDING)) else {
        return;
    };
    let op = v["op"].as_str().unwrap_or_default();
    let wids: Vec<String> = serde_json::from_value(v["wids"].clone()).unwrap_or_default();
    if core::fold(&dir, true).is_ok_and(|f| f.fold.rewinds.contains(op)) {
        cut(data, id, op, &wids);
    }
    if let Err(e) = std::fs::remove_file(dir.join(PENDING)) {
        eprintln!("brigadierd: rewind {id}: {e}");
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

/// Session `dir`'s chat as it stands now, each message (`None`, its cid) and each worker it
/// started (with the cid of the last message before it).
fn started(dir: &Path) -> Vec<(Option<String>, String)> {
    let (mut cid, mut all) = (String::new(), vec![]);
    let _ = core::rewind::read_active(dir, |i| {
        if i["kind"] == "input"
            && let Some(c) = i["cid"].as_str()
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

/// Of the workers in `by` (as `merged` gives them), the titles of those with paths a restore would
/// take back: what its confirmation names beside those it stops.
pub(crate) fn merges(data: &Path, id: &str, by: &BTreeMap<String, Merged>) -> Vec<String> {
    (records(data, id).into_iter())
        .filter(|r| by.get(&r.wid).is_some_and(|p| !p.is_empty()))
        .map(|r| r.title)
        .collect()
}

/// Each of `wids`' paths its own commits brought into session `id`'s branch, where they landed,
/// with the message it started under: a restore takes them back as the agent's, even where they
/// landed between turns after it started. Only a worker's own commits, by its reflog, never what
/// it rebased onto or merged in; only a path no one else changed between its start and its first
/// commit of it; and only one the checkout still has as its last such commit left it, so an edit
/// of the user's, before or since, stays theirs.
pub(crate) fn merged(data: &Path, id: &str, wids: &[String]) -> BTreeMap<String, Merged> {
    let Ok(cwd) = core::load(data, id).map(|s| s.cwd) else {
        return BTreeMap::new();
    };
    let from: BTreeMap<String, String> = (started(&core::session_dir(data, id)).into_iter())
        .filter_map(|(w, c)| Some((w?, c)))
        .collect();
    let blob =
        |at: &str, p: &str| git(&cwd, &["rev-parse", "--verify", "-q", &format!("{at}:{p}")]);
    let names = |out: Option<String>| -> Vec<String> {
        (out.iter().flat_map(|n| n.split('\0')))
            .filter(|p| !p.is_empty())
            .map(String::from)
            .collect()
    };
    let mut each = BTreeMap::new();
    for w in wids {
        let (Ok(Some(l)), Ok(spec), Some(cid)) = (
            core::worktrees::lands(&core::session_dir(data, w)),
            core::load(data, w),
            from.get(w),
        ) else {
            continue;
        };
        let Some(own) = super::result::own(&spec.cwd, &l.base_commit) else {
            continue;
        };
        // Newest first: each path by the last of its commits that landed and changed it, and by
        // the first of them all.
        let (mut by, mut first) = (BTreeMap::<String, Vec<String>>::new(), BTreeMap::new());
        let mut seen = BTreeSet::new();
        for c in &own {
            let landed = git(&cwd, &["merge-base", "--is-ancestor", c, "HEAD"]).is_some();
            let args = [
                "diff-tree",
                "--no-commit-id",
                "--name-only",
                "--no-renames",
                "-r",
                "-z",
                c,
            ];
            for p in names(git(&cwd, &args)) {
                first.insert(p.clone(), c.clone());
                if landed && seen.insert(p.clone()) {
                    by.entry(c.clone()).or_default().push(p);
                }
            }
        }
        let paths: &mut Merged = each.entry(w.clone()).or_default();
        for (c, all) in by {
            let mut args = vec!["diff", "--name-only", "--no-renames", "-z", &c, "--"];
            args.extend(all.iter().map(String::as_str));
            let since = names(git(&cwd, &args));
            let alone = |p: &String| blob(&format!("{}^", first[p]), p) == blob(&l.base_commit, p);
            let mine = all.into_iter().filter(|p| !since.contains(p) && alone(p));
            paths.extend(mine.map(|p| (p, cid.clone())));
        }
    }
    each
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

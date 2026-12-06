//! A rewind cuts off the workers its dropped turns started [D384]: each stops with its own
//! workers, no result of theirs goes on, and what they merged into the session's branch goes back
//! with the agent's other changes when the files do. Their sessions stay, marked, to open or
//! archive. Workers started before the point are left as they are.

use super::{below, end, ended, git, link, records, working};
use brigadier_core as core;
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

/// In a cut-off worker's own folder: the rewind that cut it off.
pub(crate) const MARK: &str = "rewound";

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
    let (mut seen, mut ids) = (false, vec![]);
    let _ = core::rewind::read_active(&dir, |i| {
        seen |= i["kind"] == "input" && i["cid"] == cid;
        if seen && i["event"] == "worker" && i["phase"] == "started" {
            ids.extend(i["id"].as_str().map(String::from));
        }
    });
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

/// The paths `wids`' own commits brought into session `id`'s branch, where they landed: a restore
/// takes them back as the agent's, even where they landed between turns. Only a worker's own
/// commits, by its reflog, never what it rebased onto or merged in; and only a path the checkout
/// still has as its last such commit left it, so a later edit of the user's stays theirs.
pub(crate) fn merged(data: &Path, id: &str, wids: &[String]) -> BTreeSet<String> {
    let Ok(cwd) = core::load(data, id).map(|s| s.cwd) else {
        return BTreeSet::new();
    };
    let names = |out: Option<String>| -> Vec<String> {
        (out.iter().flat_map(|n| n.split('\0')))
            .filter(|p| !p.is_empty())
            .map(String::from)
            .collect()
    };
    let mut paths = BTreeSet::new();
    for w in wids {
        let (Ok(Some(l)), Ok(spec)) = (
            core::worktrees::lands(&core::session_dir(data, w)),
            core::load(data, w),
        ) else {
            continue;
        };
        let Some(own) = super::result::own(&spec.cwd, &l.base_commit) else {
            continue;
        };
        // Newest first: each path by the last of its commits that landed and changed it.
        let mut by: BTreeMap<String, Vec<String>> = BTreeMap::new();
        let mut seen = BTreeSet::new();
        for c in &own {
            if git(&cwd, &["merge-base", "--is-ancestor", c, "HEAD"]).is_none() {
                continue;
            }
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
                if seen.insert(p.clone()) {
                    by.entry(c.clone()).or_default().push(p);
                }
            }
        }
        for (c, all) in by {
            let mut args = vec!["diff", "--name-only", "--no-renames", "-z", &c, "--"];
            args.extend(all.iter().map(String::as_str));
            let since = names(git(&cwd, &args));
            paths.extend(all.into_iter().filter(|p| !since.contains(p)));
        }
    }
    paths
}

/// Cuts off `wids` for rewind `op`: each and its own workers marked first, so no result of theirs
/// goes on or wakes a stopped one, then those at work ended as the user's Stop ends them.
pub(crate) fn cut(data: &Path, id: &str, op: &str, wids: &[String]) {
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
        ended(data, id, &mine, "user");
    }
}

//! A rewind cuts off the workers its dropped turns started [D384]: each stops with its own
//! workers, no result of theirs goes on, and what they merged into the session's branch goes back
//! with the agent's other changes when the files do. Their sessions stay, marked, to open or
//! archive. Workers started before the point are left as they are.

use super::{below, end, ended, git, link, records, working};
use brigadier_core as core;
use std::collections::BTreeSet;
use std::path::Path;

/// In a cut-off worker's own folder: the rewind that cut it off.
pub(crate) const MARK: &str = "rewound";

/// Whether a rewind of its lead's, or of a lead above it, cut worker `wid` off.
pub(crate) fn cut_off(data: &Path, wid: &str) -> bool {
    core::session_dir(data, wid).join(MARK).exists()
}

/// The workers session `id` started at or after its message `cid`, as its chat stands now: those
/// a rewind to `cid` cuts off. A mockup's worker ends with its mockup [mockup-rebuild D107]; a
/// reviewer of a worker from before the point stays with that worker [D3026].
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
    let of = |w: &str| link(data, w).and_then(|l| l.review["of"].as_str().map(String::from));
    let all = ids.clone();
    ids.retain(|w| of(w).is_none_or(|o| o == "session" || all.contains(&o)));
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

/// The paths `wids`' own commits brought into session `id`'s branch, where they merged: a restore
/// takes them back as the agent's, even where they landed between turns.
pub(crate) fn merged(data: &Path, id: &str, wids: &[String]) -> BTreeSet<String> {
    let Ok(cwd) = core::load(data, id).map(|s| s.cwd) else {
        return BTreeSet::new();
    };
    let mut paths = BTreeSet::new();
    for w in wids {
        let Ok(Some(l)) = core::worktrees::lands(&core::session_dir(data, w)) else {
            continue;
        };
        // Its last commit the branch holds: its start where none of its own did.
        let Some(at) = (l.branch.as_deref()).and_then(|b| git(&cwd, &["merge-base", "HEAD", b]))
        else {
            continue;
        };
        if at == l.base_commit {
            continue;
        }
        let names = git(
            &cwd,
            &[
                "diff",
                "--no-renames",
                "--name-only",
                "-z",
                &l.base_commit,
                &at,
            ],
        );
        paths.extend(
            names
                .iter()
                .flat_map(|n| n.split('\0'))
                .filter(|p| !p.is_empty())
                .map(String::from),
        );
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

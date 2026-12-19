//! What a restore would put back, from the turn snapshots [D384].

use super::repos::{self, Part};
use super::shared::{Lives, sharer};
use super::snap::{Shot, Store};
use crate::Spec;
use crate::fold::{Boundary, Fold};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

/// What the workers a rewind cuts off merged in, each path with the message its worker started
/// under: the agent's, where it landed between turns after that [D384].
pub type Merged = BTreeMap<String, String>;

/// What a restore would do: in the session's folder, and in each repo a folder chat claimed.
#[derive(Default)]
pub(super) struct Files {
    pub pre: Option<Shot>,
    pub target: Option<String>,
    /// The target's permissions, as its capture keeps them [D26].
    pub modes: Option<String>,
    pub paths: BTreeSet<String>,
    pub repos: Vec<Part>,
    /// The claimed repos that stay as they are: a turn of theirs has no snapshot [D3105].
    pub stale: Vec<String>,
    pub hand: Vec<String>,
    pub left_out: Vec<String>,
    /// Of `left_out`, the nested repositories; the rest are untracked files too big to keep.
    pub nested: Vec<String>,
    pub commits: bool,
}

/// `Err` says why the folder can't go back. Only what the agent changed in these turns goes, and
/// only where the user hasn't edited the same path since (proposed). `merged`: what the workers
/// these turns started merged in, the agent's too, wherever between turns after its worker's
/// start it landed; what the user changed between turns before that stays theirs [D384].
pub(super) fn plan(
    store: &Store,
    turns: &[Boundary],
    merged: &Merged,
) -> Result<Files, &'static str> {
    let unread = |_| "unreadable";
    // No snapshot is ever taken of a folder outside git: said as such [D384].
    let missing = || {
        if store.is_repo() {
            "missing"
        } else {
            "not_git"
        }
    };
    // Each turn's index with its edges. A steer mid-turn has none of its own: the turn before
    // it spans it, to its end.
    let mut shots: Vec<(usize, Shot, Shot)> = vec![];
    for (idx, t) in turns.iter().enumerate() {
        match store.load(&t.cid) {
            Some(r) => shots.push((idx, r.before, r.end.ok_or_else(missing)?)),
            None if !t.whole && !shots.is_empty() => continue,
            None => return Err(missing()),
        }
    }
    if shots.is_empty() {
        return Err(missing());
    }
    let pre = store.capture().map_err(unread)?;
    // Between the turns, where what changed is the user's: how each path was then last left.
    let (mut agent, mut theirs) = (BTreeSet::new(), BTreeMap::new());
    let mut between = vec![];
    let (folds, lower) = (store.folds(), |p: &String| p.to_lowercase());
    // The same for permissions alone.
    let (mut bits, mut since) = (BTreeSet::new(), BTreeSet::new());
    // The folders the user made between them, which a restore leaves [C37].
    let mut made = BTreeMap::new();
    // Whether path `p` changed between turn `i` and the next by its worker, started by then.
    let worker = |p: &String, i: usize| {
        let from = merged
            .get(p)
            .and_then(|c| turns.iter().position(|t| t.cid == *c));
        from.is_some_and(|k| k <= i)
    };
    for (i, (_, before, end)) in shots.iter().enumerate() {
        agent.extend(store.diff(before, end).map_err(unread)?);
        let next = shots.get(i + 1).map_or(&pre, |s| &s.1);
        let upto = (shots.get(i + 1)).map_or(turns.len() - 1, |s| s.0.saturating_sub(1));
        let mut gap = store.diff(end, next).map_err(unread)?;
        gap.retain(|p| !worker(p, upto));
        // On a disk that takes two letter cases for one, the later is the file's.
        let later: BTreeSet<String> = (gap.iter().filter(|_| folds)).map(lower).collect();
        theirs.retain(|p, _| !later.contains(&lower(p)));
        theirs.extend(gap.iter().cloned().map(|p| (p, next)));
        between.push((gap, next));
        bits.extend(store.modes_differ(before, end).map_err(unread)?);
        let modes = store.modes_differ(end, next).map_err(unread)?;
        since.extend(modes.into_iter().filter(|p| !worker(p, upto)));
        made.extend(store.dirs_made(end, next).map_err(unread)?);
    }
    agent.extend(merged.keys().cloned());
    let mut gaps: BTreeSet<String> = between.iter().flat_map(|b| b.0.clone()).collect();
    let alone = bits.difference(&agent).filter(|p| since.contains(*p));
    gaps.extend(alone.cloned());
    agent.extend(bits);
    let all = shots.iter().flat_map(|(_, b, e)| [b, e]).chain([&pre]);
    let out: BTreeSet<String> = all.flat_map(|s| s.out.keys().cloned()).collect();
    // One the agent took away since goes back as the user left it.
    let gone = (theirs.iter())
        .filter(|(p, _)| agent.contains(*p) && !out.contains(*p) && store.absent(p))
        .map(|(p, shot)| (p, *shot))
        .collect();
    let (target, put) = store.with(&shots[0].1, &gone).map_err(unread)?;
    let mut moved = store.diff(&target, &pre).map_err(unread)?;
    moved.extend(store.modes_differ(&target, &pre).map_err(unread)?);
    let mut hand: BTreeSet<String> = agent.intersection(&gaps).cloned().collect();
    // The same file, where the disk has it under another letter case.
    let cased: Vec<String> = hand.iter().filter_map(|p| store.spelled(p)).collect();
    hand.extend(cased);
    // The file of a path the user changed stays under any name: two ways to write an accent, or a
    // turn an older build took with both.
    let own: BTreeSet<_> = (gaps.difference(&put))
        .filter_map(|p| store.file(p))
        .collect();
    let held = |p: &String| !put.contains(p) && store.file(p).is_some_and(|f| own.contains(&f));
    hand.extend((agent.intersection(&moved)).filter(|p| held(p)).cloned());
    // What the user left where something else is now stays, wherever the agent put it.
    let mut kept = vec![];
    for (gap, shot) in between {
        let lost = &(&gap & &agent) - &put;
        kept.extend(store.copies(shot, &pre, &lost).map_err(unread)?);
    }
    hand.extend(kept.into_iter().filter(|p| moved.contains(p)));
    // So the user's is the one written.
    let theirs: BTreeSet<String> = (put.iter().filter(|_| folds)).map(lower).collect();
    let other = |p: &String| hand.contains(p) || out.contains(p) || theirs.contains(&lower(p));
    let mut wanted: BTreeSet<String> = (agent.intersection(&moved))
        .filter(|p| put.contains(*p) || !other(p))
        .cloned()
        .collect();
    let (paths, blocked) = loop {
        let (paths, blocked) = store.open(&wanted);
        // So does what can't go back.
        let kept = store.copies(&target, &pre, &blocked).map_err(unread)?;
        let before = wanted.len();
        wanted.retain(|p| !kept.contains(p) || put.contains(p));
        if wanted.len() == before {
            break (paths, blocked);
        }
        hand.extend(kept);
    };
    // The agent's copy must not go without it.
    if !put.is_disjoint(&blocked) {
        return Err("unreadable");
    }
    // A file whose permissions alone were changed since goes back no more open than it is now.
    let eased = paths.intersection(&since);
    let modes = store.stricter(&target, eased).map_err(unread)?;
    let modes = store.with_dirs(modes, &made).map_err(unread)?;
    hand.extend(blocked);
    let left_out: Vec<String> = (out.iter())
        .filter(|p| target.out.get(*p) != pre.out.get(*p))
        .cloned()
        .collect();
    // A big file's stamp is "size:time"; a nested repository's is its commit.
    let nested = (left_out.iter())
        .filter(|p| {
            [target.out.get(*p), pre.out.get(*p)]
                .iter()
                .flatten()
                .any(|v| !v.contains(':'))
        })
        .cloned()
        .collect();
    Ok(Files {
        commits: target.head != pre.head,
        target: Some(target.tree),
        modes,
        pre: Some(pre),
        paths,
        hand: hand.into_iter().collect(),
        left_out,
        nested,
        ..Files::default()
    })
}

/// Why a folder can't go back, and the session holding its files, if one does.
pub(super) type Why = (&'static str, Option<String>);

/// What the confirmation shows: whether the folder can go back, and what it would and wouldn't do.
pub fn preview(
    data: &Path,
    spec: &Spec,
    f: &Fold,
    cid: &str,
    live: Lives,
    merged: &Merged,
) -> Value {
    if !f.points().iter().any(|p| p == cid) {
        return super::refused("gone", "This message can't be rewound to any more.");
    }
    if live(spec, f).jobs > 0 {
        return super::refused(
            "jobs",
            "Background work from this chat is still running. Stop it first.",
        );
    }
    if !f.agents.is_empty() {
        return super::refused(
            "agents",
            "A subagent is still running. Stop or let it finish first.",
        );
    }
    match plan_for(data, spec, f, cid, live, merged) {
        Ok(p) => {
            let paths = (p.paths.iter().cloned()).chain(repos::named(&p.repos));
            json!({"ok": true, "restore": true, "paths": paths.collect::<Vec<_>>(), "hand": p.hand,
            "leftOut": p.left_out, "nested": p.nested, "commits": p.commits, "stale": p.stale})
        }
        Err((why, with)) => json!({"ok": true, "restore": false, "why": why, "with": with}),
    }
}

/// What a restore to `cid` would do, or why it can't.
pub(super) fn plan_for(
    data: &Path,
    spec: &Spec,
    f: &Fold,
    cid: &str,
    live: Lives,
    merged: &Merged,
) -> Result<Files, Why> {
    // A project whose folder is gone is said apart from a chat with none [D1247].
    let none = match spec.project.is_some() && !Path::new(&spec.cwd).exists() {
        true => "no_folder",
        false => "no_project",
    };
    let (_, turns) = f.range(cid).ok_or(("missing", None))?;
    // A folder chat's own folder isn't a repo: its claimed ones go back, each by itself [D3105].
    if crate::folder::chat(spec) {
        return repos::plan_all(data, spec, &turns, live, merged);
    }
    let store = Store::of(spec).ok_or((none, None))?;
    let files = plan(&store, &turns, merged).map_err(|why| (why, None))?;
    // Only files that would go back are any sharer's business [D481].
    if !files.paths.is_empty()
        && let Some((why, with)) = sharer(data, spec, &store, &turns, live)
    {
        return Err((why, Some(with)));
    }
    Ok(files)
}

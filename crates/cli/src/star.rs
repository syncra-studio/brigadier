//! `star ID`: the one ask for a star on GitHub, due as chat ID's job ends well with at least `JOBS`
//! chats' work done here. Answers the work so far, and never again once it has; never to someone
//! whose own GitHub sign-in says the star is there.

use crate::{arg, settings, workers};
use brigadier_core::{self as core, Spec, fold::Fold};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::io;
use std::path::Path;

const ASKED: &str = "star_asked";
const REPO: &str = "syncra-studio/brigadier";
/// How many jobs before it asks, and the most it draws: the latest.
const JOBS: usize = 25;

/// A chat the user started: no worker, note's chat, schedule's run or schedule being set up.
fn own(data: &Path, spec: &Spec) -> bool {
    let aside = ["note", "schedule", "scheduling"];
    !aside.iter().any(|key| spec.opts.contains_key(*key)) && workers::link(data, &spec.id).is_none()
}

/// When its last turn that ended well did, and how long it worked in all of those (ms): not while it
/// waited on an answer or behind another turn, nor in the turns a fork took from its first chat.
fn worked(f: &Fold, created: u64) -> Option<(u64, u64)> {
    let mut ends: Vec<_> = (f.ends.values().flatten())
        .filter(|e| e.how == "done" && e.at > created)
        .collect();
    ends.sort_by_key(|e| e.at);
    let (mut last, mut ms) = (0, 0);
    for e in ends {
        ms += (e.at - e.began.clamp(last, e.at)).saturating_sub(e.waited);
        last = e.at;
    }
    (ms > 0).then_some((last, ms))
}

pub fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    let id = arg(args, 1)?;
    let none = json!({"ok": true, "star": null});
    if settings::get(data, ASKED) == "true" {
        return Ok(none);
    }
    let chats: Vec<Spec> = (core::sessions(data).iter())
        .filter_map(|id| core::load(data, id).ok())
        .filter(|spec| own(data, spec))
        .collect();
    if chats.len() < JOBS || !chats.iter().any(|spec| spec.id == id) {
        return Ok(none);
    }
    let here = core::fold(&core::session_dir(data, id), true)?.fold;
    let well = here.last.as_ref().is_some_and(|l| l["outcome"] == "done");
    if !well || here.turn.is_some() || here.users_ask().is_some() {
        return Ok(none);
    }
    // In the order they ended, the one asked about last.
    let jobs: BTreeSet<(bool, u64, u64, usize)> = (chats.iter().enumerate())
        .filter_map(|(n, spec)| {
            let f = core::fold(&spec.dir, true).ok()?.fold;
            let (last, ms) = worked(&f, spec.created)?;
            Some((spec.id == id, last, ms, n))
        })
        .collect();
    let due = jobs.len() >= JOBS && jobs.last().is_some_and(|j| j.0);
    if !due || !settings::once(data, ASKED)? || core::host::starred(REPO) {
        return Ok(none);
    }
    let latest: Vec<Value> = (jobs.iter().skip(jobs.len() - JOBS))
        .map(|&(_, _, ms, n)| json!({"title": core::share::title(&chats[n]), "ms": ms}))
        .collect();
    let ms: u64 = jobs.iter().map(|j| j.2).sum();
    Ok(json!({"ok": true, "star": {"count": jobs.len(), "ms": ms, "jobs": latest}}))
}

//! What a result says Brigadier measured: the turn's time, computer calls and its last test or
//! build, and the worker's own `Not checked:` line.

use brigadier_core::{self as core};
use serde_json::Value;
use std::collections::HashSet;
use std::{fs, path::Path};

/// The turn's time and computer calls as Brigadier measured them, not as the worker tells them,
/// with each turn it carried on: a rebirth's `rb-<turn>`, a switch's or reconnect's [D51, D339].
/// shortcut: an earlier turn's wait on an answer counts as work, as `End` keeps no wait; add one
/// if it matters. The calls log is the worker's own folder's, so a worker could write lines in it:
/// log in the daemon if one does.
pub(super) fn measured(
    dir: &Path,
    f: &core::fold::Fold,
    turn: &str,
    ended: Option<&Value>,
) -> (String, String) {
    let Some(e) = ended else {
        return Default::default();
    };
    let (from, to) = (
        e["began_at"].as_u64().unwrap_or(0),
        e["ts"].as_u64().unwrap_or(0),
    );
    if from == 0 || to < from {
        return Default::default();
    }
    let mut spans = vec![(from, to)];
    let (mut t, mut seen) = (turn.to_string(), HashSet::new());
    // The recorded link first: a reborn turn's reconnect is `rb-<turn>.n1` [D339].
    let of = |t: &str| {
        (f.carried.iter())
            .find_map(|(of, to)| (to == t).then(|| of.clone()))
            .or_else(|| t.strip_prefix("rb-").map(String::from))
    };
    while let Some(was) = of(&t).filter(|was| seen.insert(was.clone())) {
        let own = (f.ends.get(&was).into_iter().flatten()).filter(|e| e.id == was);
        spans.extend(
            own.filter(|e| e.began > 0 && e.at >= e.began)
                .map(|e| (e.began, e.at)),
        );
        t = was;
    }
    let calls = fs::read_to_string(dir.join("computer").join("calls")).unwrap_or_default();
    let verbs: Vec<&str> = (calls.lines())
        .filter_map(|l| l.split_once(' '))
        .filter(|(at, _)| {
            at.parse::<u64>()
                .is_ok_and(|at| spans.iter().any(|s| (s.0..=s.1).contains(&at)))
        })
        // "<verb>", with "<driver calls> <ms>" after it in an older line; a "spent …" line is no call.
        .map(|(_, rest)| rest.split(' ').next().unwrap_or(rest))
        .filter(|v| crate::computer::VERBS.contains(v))
        .collect();
    // Its time working: what it waited on an answer is left out.
    let waited = e["waited"].as_u64().unwrap_or(0).min(to - from);
    let work: u64 = spans.iter().map(|(a, b)| b - a).sum::<u64>() - waited;
    let mins = work as f64 / 60_000.0;
    let mut said =
        format!("Measured by Brigadier: {mins:.1} min of work from its input to its end");
    if waited >= 6_000 {
        said += &format!(
            ", and {:.1} min more waiting on an answer",
            waited as f64 / 60_000.0
        );
    }
    if !verbs.is_empty() {
        let looks = (verbs.iter())
            .filter(|v| ["apps", "read", "screenshot"].contains(v))
            .count();
        said += &format!(
            ", {} computer calls ({} actions, {looks} reads or screenshots)",
            verbs.len(),
            verbs.len() - looks
        );
    }
    // Its last test or build, as the fold saw it [B-3], in this turn or one it carried on: none from
    // a later turn, when a `wait` writes this one while the next runs, nor an earlier one's.
    let began = spans.iter().map(|s| s.0).min().unwrap_or(from);
    let checks = match f
        .runs
        .last
        .as_ref()
        .filter(|r| (began..=to).contains(&r.at))
    {
        Some(r) => format!("{}.\n", r.said(to)),
        None => "Checks: no test or build command recorded in this turn.\n".into(),
    };
    (said + ".\n", checks)
}

/// The worker's own last `Not checked:` line, as it wrote it, to go up with the Checks line.
pub(super) fn unchecked(last: Option<&str>) -> Option<String> {
    let line = last?
        .lines()
        .rev()
        .map(|l| l.trim().trim_start_matches(['-', '*', ' ']))
        .find(|l| l.starts_with("Not checked:"))?;
    Some(format!(
        "{}\n",
        line.trim_end_matches('*')
            .chars()
            .take(600)
            .collect::<String>()
    ))
}

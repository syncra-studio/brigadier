//! Routing as a whole, on or off in Settings › Routing. Off, no job is told, named or followed:
//! work runs on its caller's own agent and model unless the user names another, and moves only at
//! a limit, to the next agent's default. The user's rules hold either way, as limits.

use super::*;

/// Whether Routing is on: unless the user turned it off.
pub(crate) fn on(data: &Path) -> bool {
    read(&data.join(FILE))["on"] != false
}

/// Whether Settings › Routing's Adversarial review is on [D3026, C4]: on unless the user turned it
/// or Routing off, so it's on by default; a saved choice stands [beat-competitors D46]. Saved as
/// `reviews`, not the old `review`, so every install starts on once [beat-competitors D49].
pub(crate) fn review_on(data: &Path) -> bool {
    let saved = read(&data.join(FILE));
    saved["on"] != false && saved["reviews"] != false
}

/// Agent text as this setting has it: a line marked `[on] ` only while Routing is on, `[off] ` only
/// while it's off.
pub(crate) fn worded(text: &str, on: bool) -> String {
    let (keep, drop) = match on {
        true => ("[on] ", "[off] "),
        false => ("[off] ", "[on] "),
    };
    (text.split_inclusive('\n'))
        .filter(|l| !l.starts_with(drop))
        .map(|l| l.strip_prefix(keep).unwrap_or(l))
        .collect()
}

/// The `--job` a lead's start for driving takes, by the words its line has: none while Routing is
/// off; None where the user has no job at all.
pub(crate) fn driver(data: &Path, words: &[&str]) -> Option<String> {
    match on(data) {
        true => job_for(data, words).map(|j| format!("--job \"{j}\" ")),
        false => Some(String::new()),
    }
}

/// What a start that names no model runs on while Routing is off: `agent`'s default where another
/// than the caller's is named, else the caller's own agent and model, at its effort unless one was
/// asked for (`effort`).
pub(super) fn entry(
    data: &Path,
    me: &str,
    parent: &Spec,
    f: &Fold,
    agent: Option<&str>,
    effort: bool,
) -> Option<Value> {
    let run = crate::side::next_run(parent, f);
    if let Some(a) = agent.filter(|a| *a != run.backend) {
        return Some(json!({"agent": a, "model": default_model(data, me, a)?, "effort": null}));
    }
    let model = (run.model.clone()).or_else(|| default_model(data, me, &run.backend))?;
    let effort = run.effort.clone().filter(|_| !effort);
    Some(json!({"agent": run.backend, "model": model, "effort": effort, "own": true}))
}

/// Where work on `agent` goes at a limit while Routing is off, once the user lets it move to the
/// next agent: each other agent's default model, in the agents' order, as job entries.
pub(super) fn nexts(data: &Path, groups: &[Value], rules: &[Value], agent: &str) -> Vec<Value> {
    (groups.iter().map(|g| str_of(g, "provider")))
        .filter(|a| *a != agent)
        .filter_map(|a| {
            let model = default_in(data, groups, rules, a)?;
            Some(json!({"agent": a, "model": model, "effort": null}))
        })
        .collect()
}

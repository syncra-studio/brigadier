//! The checks kept for a commit: listed for a lead or reviewer, and credited to a piped check.

use super::{CACHE, Slot, top_and_head};
use serde_json::{Value, json};
use std::path::Path;

/// `check --list`: the checks kept for `dir`'s commit, for a lead or reviewer before it reports [D23].
pub(super) fn list(dir: &Path) -> Value {
    let Some((_, head, _)) = top_and_head(dir) else {
        return json!({"ok": false, "error": "This folder isn't in a git checkout, so no check is kept for it."});
    };
    let head10 = &head[..head.len().min(10)];
    let kept = kept_at(dir, &head);
    let text = match kept.is_empty() {
        true => format!(
            "No check is kept for HEAD {head10} in this repository. Results are kept a day, for a clean tree only."
        ),
        false => format!(
            "Kept for HEAD {head10} in this repository:\n- {}",
            kept.join("\n- ")
        ),
    };
    json!({"ok": true, "head": head, "kept": kept, "text": text})
}

/// The checks kept for `dir`'s repository at commit `head`, each by its command, its folder in the
/// checkout and its exit: for a reviewer's brief [D45, D149].
pub fn kept_at(dir: &Path, head: &str) -> Vec<String> {
    let Some((_, _, repo)) = top_and_head(dir) else {
        return vec![];
    };
    let cache = CACHE.0.lock().unwrap();
    let mut lines: Vec<String> = (cache.values())
        .filter_map(|s| match s {
            Slot::Done {
                head: h,
                what: (r, place, cmd),
                exit,
                ..
            } if *r == repo && h == head => {
                let at = match place.as_os_str().is_empty() {
                    true => "its top folder".to_string(),
                    false => format!("`{}`", place.display()),
                };
                // The command as it was, not a shell line: each CLI's shell quotes it its own way.
                Some(format!("`{cmd}` in {at}, which exited {exit}"))
            }
            _ => None,
        })
        .collect();
    lines.sort();
    lines.dedup();
    lines
}

/// The exit kept for HEAD now in `dir`'s repository for each of `cmds`, run here or reused: the
/// first failure's, else 0. None unless every one is kept: a `brigadier check … | tail`'s own [D45].
pub fn kept_for(dir: &Path, cmds: &[String]) -> Option<i64> {
    let (_, head, repo) = top_and_head(dir)?;
    let cache = CACHE.0.lock().unwrap();
    let exit = |cmd: &String| {
        (cache.values())
            .filter_map(|s| match s {
                Slot::Done {
                    head: h,
                    what: (r, _, c),
                    exit,
                    at,
                    ..
                } if *r == repo && *h == head && c == cmd => Some((*at, *exit)),
                _ => None,
            })
            .max()
            .map(|(_, e)| e)
    };
    let exits = (cmds.iter()).map(exit).collect::<Option<Vec<i64>>>()?;
    (!exits.is_empty()).then(|| exits.into_iter().find(|&e| e != 0).unwrap_or(0))
}

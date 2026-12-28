//! The checks kept for a commit: listed for a lead or reviewer, credited to a piped check, and taken
//! again for a night's last commit.

use super::{CACHE, Slot, now_ms, shell, top_and_head};
use brigadier_core::{background, worktree_setup, worktrees::lost};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

/// Each check's exit, a JSON line per run, in its caller's session folder.
const RECORD: &str = "checks.jsonl";

/// Each check's own exit, kept in its caller's session folder whatever its tree, clean or not: what
/// that session's turn ran trusts it over a piped line's exit, across commits and restarts.
pub(super) fn record(cmd: &str, exit: i64, dir: &Path) {
    let Some(session) = std::env::var_os(brigadier_core::agent::SESSION) else {
        return;
    };
    let top = top_and_head(dir);
    let tree = (top.as_ref()).and_then(|(t, ..)| lost::fingerprint(t).ok().flatten());
    let head = top.map(|(_, h, _)| h);
    let line =
        json!({"cmd": cmd, "exit": exit, "head": head, "tree": tree, "dir": dir, "ts": now_ms()});
    let file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(Path::new(&session).join(RECORD));
    let _ = file.and_then(|mut f| writeln!(f, "{line}"));
}

/// The exit session folder `dir` recorded for each of `cmds` from `from` to `to` (ms), each its
/// latest: the first failure's, else 0. None unless every one is recorded. `timed`: those are one
/// line's own times, so as many runs as it has checks are its, though its shell filled in what they
/// name (`brigadier check "$t"`).
pub fn recorded(dir: &Path, cmds: &[String], from: u64, to: u64, timed: bool) -> Option<i64> {
    let runs = runs(dir, from, to);
    let exit =
        |cmd: &String| runs.iter().rev().find(|r| r["cmd"] == cmd.as_str())?["exit"].as_i64();
    let named = (cmds.iter()).map(exit).collect::<Option<Vec<i64>>>();
    let exits = match named {
        None if timed && runs.len() >= cmds.len() => {
            (runs.iter().map(|r| r["exit"].as_i64())).collect::<Option<_>>()?
        }
        named => named?,
    };
    (!exits.is_empty()).then(|| exits.into_iter().find(|&e| e != 0).unwrap_or(0))
}

/// The checks session folder `dir` recorded up to `to` (ms) on the very code `cwd`'s checkout holds
/// now, each by its command with its latest exit there. None of a tree with uncommitted edits.
pub fn recorded_now(dir: &Path, cwd: &Path, to: u64) -> Vec<(String, i64)> {
    let tree = top_and_head(cwd).and_then(|(top, ..)| lost::fingerprint(&top).ok().flatten());
    let Some(tree) = tree else {
        return vec![];
    };
    let mut last: Vec<Value> = vec![];
    for r in runs(dir, 0, to).into_iter().filter(|r| r["tree"] == *tree) {
        last.retain(|l| l["cmd"] != r["cmd"] || l["dir"] != r["dir"]);
        last.push(r);
    }
    (last.iter())
        .filter_map(|r| Some((r["cmd"].as_str()?.to_string(), r["exit"].as_i64()?)))
        .collect()
}

/// Session folder `dir`'s recorded runs that ended from `from` to `to` (ms), oldest first.
fn runs(dir: &Path, from: u64, to: u64) -> Vec<Value> {
    (std::fs::read_to_string(dir.join(RECORD)).unwrap_or_default())
        .lines()
        .filter_map(|l| serde_json::from_str(l).ok())
        .filter(|r: &Value| r["ts"].as_u64().is_some_and(|t| (from..=to).contains(&t)))
        .collect()
}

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
    let cache = CACHE.0.lock().unwrap_or_else(|e| e.into_inner());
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
    let cache = CACHE.0.lock().unwrap_or_else(|e| e.into_inner());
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

/// Like `kept_for`, falling back to checks kept by `wid` in another checkout (e.g. a sibling repo
/// or folder-chat worktree it `cd`'d into), still verifying that checkout's HEAD hasn't moved.
pub fn kept_for_worker(dir: &Path, wid: &str, cmds: &[String]) -> Option<i64> {
    if let Some(code) = kept_for(dir, cmds) {
        return Some(code);
    }
    if cmds.is_empty() || wid.is_empty() {
        return None;
    }
    let found: Vec<(std::path::PathBuf, String, i64)> = {
        let cache = CACHE.0.lock().unwrap_or_else(|e| e.into_inner());
        cmds.iter()
            .map(|cmd| {
                (cache.values())
                    .filter_map(|s| match s {
                        Slot::Done {
                            by,
                            top,
                            head,
                            what: (_, _, c),
                            exit,
                            at,
                            ..
                        } if by == wid && c == cmd => Some((*at, top.clone(), head.clone(), *exit)),
                        _ => None,
                    })
                    .max_by_key(|x| x.0)
                    .map(|(_, top, head, exit)| (top, head, exit))
            })
            .collect::<Option<Vec<_>>>()?
    };
    let fresh = found
        .iter()
        .all(|(top, head, _)| top_and_head(top).is_some_and(|(_, h, _)| h == *head));
    fresh.then(|| {
        found
            .iter()
            .find_map(|(_, _, e)| (*e != 0).then_some(*e))
            .unwrap_or(0)
    })
}

/// Of the checks that one of `by`, a session and its workers, saw pass on an ancestor of `dir`'s
/// commit now in its repository, those that fail at this commit, each as it's named and with its
/// output's end: as kept for that commit, else run here. One that never passed on work already in
/// this commit says nothing of it: it was mistyped, broken before, or passed only on an unmerged
/// branch. Nor does one run under settings its worker made for itself (`seen::own`): run here,
/// without them, it fails whatever the work. `session`: whose folder has their logs.
/// shortcut: what this daemon remembers, so a day, and only since it last started.
pub fn broke(dir: &Path, by: &[String], session: &Path) -> Vec<(String, String)> {
    /// When it ran, its exit and its output's end.
    type Ran = (u64, i64, String);
    /// A check that prints nothing for this long is stuck, and fails.
    const QUIET: Duration = Duration::from_secs(1800);
    let Some((top, now, repo)) = top_and_head(dir) else {
        return vec![];
    };
    // Each passing check with the commits it passed on, and its newest run at `now`.
    let mut passed: BTreeMap<(PathBuf, String), HashSet<String>> = BTreeMap::new();
    let mut at_now: BTreeMap<(PathBuf, String), Ran> = BTreeMap::new();
    {
        let cache = CACHE.0.lock().unwrap_or_else(|e| e.into_inner());
        for s in cache.values() {
            if let Slot::Done {
                exit: 0,
                own: false,
                by: who,
                top: its,
                head,
                what: (r, place, cmd),
                ..
            } = s
                && *r == repo
                && by.contains(who)
                // One that names another checkout's folder checks that one, not this.
                && (*its == top || !cmd.contains(&*its.to_string_lossy()))
            {
                passed
                    .entry((place.clone(), cmd.clone()))
                    .or_default()
                    .insert(head.clone());
            }
        }
        for s in cache.values() {
            if let Slot::Done {
                exit,
                own: false,
                output,
                at,
                head,
                what: (r, place, cmd),
                ..
            } = s
                && *r == repo
                && *head == now
                && passed.contains_key(&(place.clone(), cmd.clone()))
                && at_now
                    .get(&(place.clone(), cmd.clone()))
                    .is_none_or(|(was, ..)| was < at)
            {
                at_now.insert((place.clone(), cmd.clone()), (*at, *exit, output.clone()));
            }
        }
    }
    let mut ancestors: HashMap<String, bool> = HashMap::new();
    let mut is_in = |head: &str| -> bool {
        if let Some(&yes) = ancestors.get(head) {
            return yes;
        }
        let yes = head == now || ancestor(&top, head, &now);
        ancestors.insert(head.to_string(), yes);
        yes
    };
    let checks: Vec<_> = passed
        .into_iter()
        .filter(|(_, heads)| heads.iter().any(|h| is_in(h)))
        .map(|(k, _)| {
            let ran = at_now.remove(&k);
            (k, ran)
        })
        .collect();
    if checks.is_empty() {
        return vec![];
    }
    let tmp = background::temp(session);
    worktree_setup::copied(&top, QUIET);
    (checks.into_iter())
        .filter_map(|((place, cmd), ran)| {
            let (exit, output) = match ran {
                Some((_, exit, output)) => (exit, output),
                None => {
                    let log = tmp.join(format!("check-{}.log", now_ms()));
                    shell(&cmd, &log, Some((&top.join(&place), QUIET))).ok()?
                }
            };
            let name = match place.as_os_str().is_empty() {
                true => format!("`{cmd}`"),
                false => format!("`{cmd}` in `{}`", place.display()),
            };
            let lines: Vec<&str> = output.lines().collect();
            let end = lines[lines.len().saturating_sub(20)..].join("\n");
            // 127: a command wasn't found, which says nothing of the work.
            (!matches!(exit, 0 | 127)).then_some((name, end))
        })
        .collect()
}

/// Whether `commit` is an ancestor of `head` in `top`'s repository.
fn ancestor(top: &Path, commit: &str, head: &str) -> bool {
    let mut cmd = brigadier_frames::spawn::git();
    for k in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_COMMON_DIR",
        "GIT_INDEX_FILE",
    ] {
        cmd.env_remove(k);
    }
    cmd.env("GIT_TERMINAL_PROMPT", "0")
        .arg("-C")
        .arg(top)
        .args(["merge-base", "--is-ancestor", commit, head])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

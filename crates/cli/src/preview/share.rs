//! Sharing a task lead's running preview across its workers, one turn at a time.
//!
//! Workers in the same project borrow their lead's live preview instead of starting duplicate
//! builds or test copies. Separate projects, mockup workers, overnight verifiers, and unrelated
//! sessions stay independent.

mod turn;

pub(super) use turn::{active_holder, clear_turn, note_holder};
pub(crate) use turn::{holds_stale, release_held, release_stale};

use super::{Preview, all, group, id, read, url, valid_name};
use brigadier_core as core;
use brigadier_frames::{lock_held, procs};
use serde_json::{Value, json};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::Instant;

/// Task lead `(lead_dir, lead_id)` for worker `dir`, or `None` for non-workers or missing leads.
fn root_of(dir: &Path) -> Option<(PathBuf, String)> {
    let data = dir.parent()?.parent()?;
    let me = id(dir);
    let link = crate::workers::link(data, &me)?;
    if link.root.is_empty() || link.root == me {
        return None;
    }
    let lead_dir = core::session_dir(data, &link.root);
    lead_dir
        .join("session.json")
        .exists()
        .then_some((lead_dir, link.root))
}

/// Same-project task lead `(lead_dir, lead_id)` for session `dir`, or `None` for non-workers,
/// separate projects, or sessions whose lead no longer exists.
fn lead_of(dir: &Path) -> Option<(PathBuf, String)> {
    let data = dir.parent()?.parent()?;
    let (lead_dir, root) = root_of(dir)?;
    let mine = core::load(data, &id(dir)).ok()?;
    let lead = core::load(data, &root).ok()?;
    (mine.project == lead.project).then_some((lead_dir, root))
}

/// Same-project task lead id for `wid` (used by browser local-preview auto-approval).
pub(super) fn lead_id(data: &Path, wid: &str) -> Option<String> {
    lead_of(&core::session_dir(data, wid)).map(|(_, lead)| lead)
}

/// Adds `dir`'s same-project lead folder to `others` for `brigadier preview` listing.
pub(super) fn add_lead(dir: &Path, others: &mut Vec<PathBuf>) {
    if let Some((lead, _)) = lead_of(dir)
        && lead.as_path() != dir
        && !others.contains(&lead)
    {
        others.push(lead);
    }
}

/// Formats the optional ` · in use by …` suffix for a preview list line.
pub(super) fn holder_tag(me: &str, p: &Value) -> String {
    match p["holder"].as_str() {
        Some(h) if h == me => " · in use by you".into(),
        Some(h) => format!(" · in use by {h}"),
        None => String::new(),
    }
}

/// Whether worker `dir` is exempt from sharing the lead's preview: mockup workers (serving
/// `mockup-fixtures` from their own worktree) and overnight verifiers (`overnight::tries`).
fn exempt(data: &Path, dir: &Path, me: &str) -> bool {
    if crate::overnight::tries(data, me) || dir.join("mockup-app").exists() {
        return true;
    }
    let Some(link) = crate::workers::link(data, me) else {
        return false;
    };
    if link.asked["board"].is_string() {
        return true;
    }
    let Ok(view) = crate::relay::mockup::app(data, &["mockup".into(), link.parent]) else {
        return false;
    };
    let Some(sets) = view["mockups"].as_array() else {
        let more = view["board"]["more"].as_array().into_iter().flatten();
        return (std::iter::once(&view["board"]).chain(more))
            .flat_map(|b| b["agents"].as_array().into_iter().flatten())
            .any(|a| a["id"] == me);
    };
    // Before the first set is posted, setup leaves an ignored folder in the worker's checkout.
    sets.iter().any(|m| m["worker"] == me)
        || core::load(data, me).is_ok_and(|spec| {
            Path::new(&spec.cwd).join("mockup-fixtures").is_dir()
                || crate::workers::git(
                    &spec.cwd,
                    &[
                        "ls-files",
                        "--others",
                        "--ignored",
                        "--exclude-standard",
                        "--directory",
                        "--",
                        ":(glob)**/mockup-fixtures/**",
                    ],
                )
                .is_some_and(|s| !s.is_empty())
        })
}

/// Task lead `(lead_dir, lead_id)` when `dir` is a non-exempt worker that should borrow its lead's
/// test copy rather than start its own.
fn task_lead(dir: &Path) -> Option<(PathBuf, String)> {
    let data = dir.parent()?.parent()?;
    (!exempt(data, dir, &id(dir)))
        .then(|| lead_of(dir))
        .flatten()
}

/// Handles `--release` and worker sharing/turn-taking before acquiring worktree or start locks.
/// Returns `Ok(Some(v))` when this call is fully answered, `Ok(None)` to continue the normal path.
pub(super) fn intercept(
    dir: &Path,
    name: &str,
    flags: &[String],
    command: &str,
) -> io::Result<Option<Value>> {
    let has = |f: &str| flags.iter().any(|a| a == f);
    let json = has("--json");
    if has("--release") {
        if has("--stop") || has("--restart") || !command.is_empty() {
            return Err(io::Error::other(
                "`--release` only gives up your turn on a shared preview; don't combine it with `--stop`, `--restart`, or a command.",
            ));
        }
        return turn::release_cmd(dir, name, json).map(Some);
    }
    let stop = has("--stop");
    // If this session already owns a live preview with this name, let it manage its own.
    // On `--stop`, also let it clean up its own exited record or data folder without touching the lead.
    let own_at = core::background::tmp(dir).join("previews");
    let own_leftover = stop
        && (fs::symlink_metadata(own_at.join(format!("{name}.json"))).is_ok()
            || fs::symlink_metadata(own_at.join(format!("{name}.data"))).is_ok());
    if live_at(&own_at, name).is_some() || own_leftover {
        return Ok(None);
    }
    let Some((lead_dir, lead_id)) = task_lead(dir) else {
        return Ok(None);
    };
    use_lead(
        dir,
        &lead_dir,
        &lead_id,
        name,
        command,
        stop,
        has("--restart"),
        json,
    )
}

/// Daemon-side shared preview lease ops (`--acquire` / `--release`) for authenticated agent `me`.
/// Never starts, stops, or restarts a preview process or runs commands in the daemon.
pub(crate) fn daemon(data: &Path, me: &str, args: &[String]) -> Value {
    let err = |msg: &str| json!({"ok": false, "error": msg});
    let (op, name, rest) = match args {
        [_, op, name, rest @ ..] if matches!(op.as_str(), "--acquire" | "--release") => {
            (op.as_str(), name.as_str(), rest)
        }
        _ => {
            return crate::agent::refuse(
                "`brigadier preview` runs in your shell, not via this request.",
            );
        }
    };
    if !valid_name(name) {
        return err(
            "Name it: `brigadier preview <name> -- <command>`, a name of letters, digits, - and _.",
        );
    }
    let dir = core::session_dir(data, me);
    if !dir.join("session.json").exists() {
        return err("Unknown session.");
    }
    match op {
        "--release" => {
            if !rest.is_empty() {
                return crate::agent::refuse("Unexpected arguments for `preview --release`.");
            }
            let Some((lead_dir, lead_id)) = root_of(&dir) else {
                return json!({"ok": true, "released": false, "owner": Value::Null});
            };
            let released = turn::release_one(None, &lead_dir, name, me);
            json!({"ok": true, "released": released, "owner": lead_id})
        }
        "--acquire" => {
            let shell = match rest {
                [] => None,
                [flag, val] if flag == "--shell" => {
                    let Some((pid, start)) = val
                        .split_once(':')
                        .and_then(|(p, s)| Some((p.parse::<i32>().ok()?, s.parse::<u64>().ok()?)))
                        .filter(|&(pid, _)| pid > 1)
                    else {
                        return crate::agent::refuse("Invalid shell info.");
                    };
                    let all = procs::all();
                    procs::same_in(&all, pid, start).map(|_| (pid, start))
                }
                _ => return crate::agent::refuse("Unexpected arguments for `preview --acquire`."),
            };
            let own_at = core::background::tmp(&dir).join("previews");
            if live_at(&own_at, name).is_some() {
                return err("You already own a live preview with that name.");
            }
            let Some((lead_dir, lead_id)) = task_lead(&dir) else {
                return err("No shared lead preview applies to this session.");
            };
            match wait_lead_ready(&lead_dir, name) {
                Ok(Some(_)) => {}
                Ok(None) => {
                    return err(&format!(
                        "{lead_id}'s {name} is not running. Ask your lead (`brigadier send {lead_id} \"…\"`) to start it."
                    ));
                }
                Err(e) => return err(&e.to_string()),
            }
            match turn::acquire_local(data, &dir, &lead_dir, &lead_id, name, shell) {
                Ok(p) => json!({"ok": true, "preview": p, "owner": lead_id}),
                Err(e) => err(&e.to_string()),
            }
        }
        _ => unreachable!(),
    }
}

#[allow(clippy::too_many_arguments)]
fn use_lead(
    dir: &Path,
    lead_dir: &Path,
    lead_id: &str,
    name: &str,
    command: &str,
    stop: bool,
    restart: bool,
    json: bool,
) -> io::Result<Option<Value>> {
    let Some(data) = dir.parent().and_then(Path::parent) else {
        return Ok(None);
    };
    if wait_lead_ready(lead_dir, name)?.is_some() {
        if stop {
            return Err(io::Error::other(format!(
                "{name} belongs to your lead ({lead_id}), so you can't stop it. Ask it (`brigadier send {lead_id} \"…\"`) to stop it, or run `brigadier preview {name} --release` to give up your turn."
            )));
        }
        if restart {
            return Err(io::Error::other(format!(
                "{name} belongs to your lead ({lead_id}), so you can't restart it. Ask it (`brigadier send {lead_id} \"…\"`) to restart it."
            )));
        }
        let p = turn::acquire(data, dir, lead_dir, lead_id, name)?;
        return Ok(Some(borrowed_answer(
            name,
            &p,
            lead_id,
            &id(dir),
            command,
            json,
        )));
    }
    // Lead has no live preview under `name`. Any worker-owned record or data was already handled
    // before entering `use_lead`.
    if stop {
        let mut v = json!({"ok": true, "name": name, "state": "not running"});
        if !json {
            v["text"] = format!("{name}: not running.").into();
        }
        return Ok(Some(v));
    }
    let others = lead_live(data, lead_id);
    if restart {
        return Err(io::Error::other(format!(
            "Only your lead ({lead_id}) starts or restarts previews for this task. Ask it with `brigadier send {lead_id} \"Please start preview {name}\"`."
        )));
    }
    if command.is_empty() {
        let mut v = json!({"ok": true, "name": name, "state": "not running", "lead": lead_id});
        if !others.is_empty() {
            v["lead_previews"] = others
                .iter()
                .map(|(n, _)| n.as_str())
                .collect::<Vec<_>>()
                .into();
        }
        if !json {
            let hint = match others.is_empty() {
                true => format!(
                    "Ask your lead (`brigadier send {lead_id} \"…\"`) to start the task's preview if you need one."
                ),
                false => format!(
                    "Your lead ({lead_id}) runs: {}. Run `brigadier preview {}` to take a turn on it, or ask your lead (`brigadier send {lead_id} \"…\"`) to start {name}.",
                    summarize(&others),
                    others[0].0
                ),
            };
            v["text"] = format!("{name}: not running. {hint}").into();
        }
        return Ok(Some(v));
    }
    // Never start a duplicate preview in the worker or run an arbitrary command in lead context.
    let next = match others.is_empty() {
        true => format!(
            "Ask your lead with `brigadier send {lead_id} \"Please start preview {name} so I can drive it\"`, then run `brigadier preview {name}` once it's running."
        ),
        false => format!(
            "Your lead already runs: {}. Run `brigadier preview {}` to take a turn on it, or ask your lead (`brigadier send {lead_id} \"Please start preview {name}\"`) instead of starting a second copy.",
            summarize(&others),
            others[0].0
        ),
    };
    Err(io::Error::other(format!(
        "Only your lead ({lead_id}) starts previews for this task (one test copy per task). {next}"
    )))
}

fn live_at(at: &Path, name: &str) -> Option<Preview> {
    let p = read(&at.join(format!("{name}.json")))?;
    (!group(&p).is_empty()).then_some(p)
}

/// Waits briefly if the lead is actively starting or stopping `name`, then returns it if live.
fn wait_lead_ready(lead_dir: &Path, name: &str) -> io::Result<Option<Preview>> {
    let at = core::background::tmp(lead_dir).join("previews");
    let lock = at.join(format!("{name}.lock"));
    let until = Instant::now() + turn::TURN_WAIT;
    while lock_held(&lock) {
        if Instant::now() >= until {
            return Err(io::Error::other(format!(
                "{} is starting or stopping {name} right now. Run `brigadier preview {name}` again in a moment.",
                id(lead_dir)
            )));
        }
        std::thread::sleep(turn::POLL);
    }
    Ok(live_at(&at, name))
}

fn borrowed_answer(
    name: &str,
    p: &Preview,
    lead_id: &str,
    me: &str,
    command: &str,
    json: bool,
) -> Value {
    let addr = url(p);
    let data_dir = p.log.with_extension("data");
    let mut v = json!({
        "ok": true, "name": name, "state": "shared", "borrowed": true,
        "url": addr, "port": p.port, "pid": p.pid, "log": p.log, "data": data_dir,
        "owner": lead_id, "holder": me, "command": p.command,
    });
    if !json {
        let at =
            addr.unwrap_or_else(|| format!("Nothing of its own answers on port {} yet.", p.port));
        let skipped = if !command.is_empty() && command != p.command {
            format!("\nYour command was not run; reusing {lead_id}'s running {name}.")
        } else {
            String::new()
        };
        v["text"] = format!(
            "{name}: your turn on {lead_id}'s preview. {at}\npid {}, `{}`\nlog: {}\ndata: {}\nowner: {lead_id} (run `brigadier preview {name} --release` when done, or it frees when your turn ends).{skipped}",
            p.pid,
            p.command,
            p.log.display(),
            data_dir.display(),
        )
        .into();
    }
    v
}

/// Empty-list message tailored for non-exempt workers vs leads/others.
pub(super) fn empty_list(dir: &Path, every: bool) -> String {
    if !every && let Some((_, lead_id)) = task_lead(dir) {
        return format!(
            "No previews running in this task. Ask your lead (`brigadier send {lead_id} \"…\"`) to start one."
        );
    }
    format!(
        "No previews {}. Start one: `brigadier preview <name> -- <command>`.",
        if every {
            "anywhere"
        } else {
            "in this worktree"
        }
    )
}

fn lead_live(data: &Path, lead_id: &str) -> Vec<(String, Option<String>)> {
    let mut out: Vec<(String, Option<String>)> = all(data, lead_id)
        .into_iter()
        .filter(|(_, p)| !group(p).is_empty())
        .map(|(n, p)| (n, url(&p)))
        .collect();
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

fn summarize(previews: &[(String, Option<String>)]) -> String {
    previews
        .iter()
        .map(|(n, u)| match u {
            Some(u) => format!("{n} ({u})"),
            None => n.clone(),
        })
        .collect::<Vec<_>>()
        .join(", ")
}

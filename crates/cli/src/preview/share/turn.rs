//! Per-preview turn files (`<name>.turn`, serialized by `<name>.turn.lock`) beside the owner's
//! preview records. Uses `.turn` (never `.json`) so preview listings and cleanup ignore it.

use super::root_of;
use crate::owner;
use crate::preview::{Preview, group, id, read};
use brigadier_core::{self as core, fold::Owner};
use brigadier_frames::{log::now_ms, procs, wire};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs::{self, File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// Bounded wait when another worker holds the turn or the lead is starting/stopping the copy.
pub(super) const TURN_WAIT: Duration = Duration::from_secs(5);
pub(super) const POLL: Duration = Duration::from_millis(250);

#[derive(Serialize, Deserialize, Clone)]
struct Turn {
    holder: String,
    preview_pid: i32,
    preview_start: u64,
    since_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    turn_id: Option<String>,
    /// Fallback liveness when acquired outside a logged agent turn (e.g. a terminal shell).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    shell: Option<(i32, u64)>,
}

fn turn_path(at: &Path, name: &str) -> PathBuf {
    at.join(format!("{name}.turn"))
}

fn lock_turn(at: &Path, name: &str) -> io::Result<File> {
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(at.join(format!("{name}.turn.lock")))?;
    file.lock()?;
    Ok(file)
}

fn read_turn(path: &Path) -> Option<Turn> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

fn caller_shell() -> Option<(i32, u64)> {
    let me = procs::info(std::process::id() as i32)?;
    let parent = procs::info(me.ppid)?;
    (parent.pid > 1).then_some((parent.pid, parent.start_us))
}

fn live_at(at: &Path, name: &str) -> Option<Preview> {
    let p = read(&at.join(format!("{name}.json")))?;
    (!group(&p).is_empty()).then_some(p)
}

/// Whether `t` is still held by a live, unpaused, unarchived session on the same preview instance.
fn alive(data: &Path, p: &Preview, t: &Turn) -> bool {
    if t.preview_pid != p.pid || t.preview_start != p.start_us {
        return false;
    }
    let dir = core::session_dir(data, &t.holder);
    if !dir.join("session.json").exists() || core::session::lifecycle(&dir).0.is_some() {
        return false;
    }
    if crate::workers::link(data, &t.holder).is_some_and(|l| l.paused) {
        return false;
    }
    let all = procs::all();
    match (&t.turn_id, t.shell) {
        (Some(tid), _) => {
            if owner::state_in(data, &t.holder, &all) == Owner::Dead {
                return false;
            }
            let Ok(folded) = core::fold(&dir, true) else {
                return false;
            };
            let Some(cur) = folded.fold.turn.as_ref() else {
                return false;
            };
            if cur.id != *tid {
                return false;
            }
            folded
                .fold
                .child
                .as_ref()
                .is_none_or(|c| !c.exited && procs::same_in(&all, c.pid, c.start_us).is_some())
        }
        (None, Some((pid, start))) => procs::same_in(&all, pid, start).is_some(),
        (None, None) => false,
    }
}

/// Runs a shared-preview lease op in `brigadierd` so sandboxed workers never need write access to
/// their lead's session folder. Returns `Ok(None)` when already in the daemon, when no daemon is
/// running, or when called outside any session tree (app/drill).
fn via_daemon(data: &Path, args: Vec<String>) -> io::Result<Option<Value>> {
    if core::os::is_daemon_mode() {
        return Ok(None);
    }
    let mut conn = match wire::connect_daemon(&data.join("daemon.sock"), Duration::from_secs(5)) {
        Ok(c) => c,
        Err(e) if e.kind() == io::ErrorKind::PermissionDenied => {
            return Err(io::Error::other(
                "Your shell's sandbox blocks Brigadier's socket. Run this `brigadier` command outside the sandbox (ask for that if you must); one approval covers every `brigadier` command.",
            ));
        }
        Err(e)
            if matches!(
                e.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused
            ) =>
        {
            return Ok(None);
        }
        Err(e) => {
            return Err(io::Error::other(format!(
                "Brigadier is running but this shell can't reach it: {e}"
            )));
        }
    };
    let who = conn.call(&json!({"id": 1, "op": "who"}))?;
    if who["app"] == true {
        return Ok(None);
    }
    if who["agent"].is_null() {
        let msg = who["error"]
            .as_str()
            .unwrap_or("Brigadier refused the preview request.");
        return Err(io::Error::other(msg));
    }
    let _ = conn.set_timeout(Some(Duration::from_secs(30)));
    let reply = conn.call(&json!({"id": 2, "op": "agent", "args": args}))?;
    if reply["ok"] == true {
        Ok(Some(reply))
    } else {
        let msg = reply["error"]
            .as_str()
            .unwrap_or("Brigadier refused the preview turn.");
        Err(io::Error::other(msg))
    }
}

/// Acquires a turn on `lead_dir`'s preview `name` for worker `dir`, routing through `brigadierd`
/// when available so sandboxed workers need no write access to the lead's session folder.
pub(super) fn acquire(
    data: &Path,
    dir: &Path,
    lead_dir: &Path,
    lead_id: &str,
    name: &str,
) -> io::Result<Preview> {
    let shell = caller_shell();
    let mut args = vec!["preview".into(), "--acquire".into(), name.into()];
    if core::fold(dir, true).ok().and_then(|f| f.fold.turn).is_none()
        && let Some((pid, start)) = shell
    {
        args.push("--shell".into());
        args.push(format!("{pid}:{start}"));
    }
    if let Some(reply) = via_daemon(data, args)? {
        return serde_json::from_value(reply["preview"].clone())
            .map_err(|e| io::Error::other(format!("Invalid preview reply from Brigadier: {e}")));
    }
    acquire_local(data, dir, lead_dir, lead_id, name, shell)
}

/// Local/daemon implementation of turn acquisition on `lead_dir`'s preview `name`.
pub(super) fn acquire_local(
    data: &Path,
    dir: &Path,
    lead_dir: &Path,
    lead_id: &str,
    name: &str,
    fallback_shell: Option<(i32, u64)>,
) -> io::Result<Preview> {
    let me = id(dir);
    let at = core::background::tmp(lead_dir).join("previews");
    let tpath = turn_path(&at, name);
    let until = Instant::now() + TURN_WAIT;
    loop {
        let guard = lock_turn(&at, name)?;
        let Some(p) = live_at(&at, name) else {
            return Err(io::Error::other(format!(
                "{lead_id}'s {name} stopped while waiting for a turn. Ask your lead (`brigadier send {lead_id} \"…\"`) to start it again."
            )));
        };
        let busy = read_turn(&tpath).filter(|t| t.holder != me && alive(data, &p, t));
        if let Some(held) = busy {
            drop(guard);
            if Instant::now() >= until {
                return Err(busy_error(data, lead_id, name, &held));
            }
            std::thread::sleep(POLL);
            continue;
        }
        let turn_id = core::fold(dir, true)
            .ok()
            .and_then(|f| f.fold.turn.map(|t| t.id));
        let shell = turn_id.is_none().then_some(fallback_shell).flatten();
        let next = Turn {
            holder: me,
            preview_pid: p.pid,
            preview_start: p.start_us,
            since_ms: now_ms(),
            turn_id,
            shell,
        };
        core::write_atomic(&tpath, &serde_json::to_vec(&next)?)?;
        return Ok(p);
    }
}

fn busy_error(data: &Path, lead_id: &str, name: &str, held: &Turn) -> io::Error {
    let who = holder_label(data, &held.holder);
    let age = age_words(held.since_ms);
    io::Error::other(format!(
        "{name} (lead {lead_id}'s preview) is in use by {who} (for {age}). No duplicate copy was started. Retry `brigadier preview {name}` in a moment, or coordinate with `brigadier send {} \"Need {name} when you're done; run brigadier preview {name} --release\"` (it also frees automatically when {}'s turn ends). If blocked, tell your lead: `brigadier send {lead_id} \"{name} is held by {}\"`.",
        held.holder, held.holder, held.holder
    ))
}

/// `brigadier preview <name> --release`: releases this session's turn on its lead's preview.
pub(super) fn release_cmd(dir: &Path, name: &str, json: bool) -> io::Result<Value> {
    let Some((lead_dir, lead_id)) = root_of(dir) else {
        let mut v = json!({"ok": true, "name": name, "state": "not held"});
        if !json {
            v["text"] = format!(
                "{name}: you own your own previews; `--release` is for workers borrowing a lead's preview."
            )
            .into();
        }
        return Ok(v);
    };
    let released = match dir.parent().and_then(Path::parent) {
        Some(data) => match via_daemon(
            data,
            vec!["preview".into(), "--release".into(), name.into()],
        )? {
            Some(reply) => reply["released"].as_bool().unwrap_or(false),
            None => release_one(None, &lead_dir, name, &id(dir)),
        },
        None => release_one(None, &lead_dir, name, &id(dir)),
    };
    let state = if released { "released" } else { "not held" };
    let mut v = json!({"ok": true, "name": name, "state": state, "owner": lead_id});
    if !json {
        v["text"] = match released {
            true => format!("{name}: released your turn on {lead_id}'s preview."),
            false => format!("{name}: you don't hold a turn on {lead_id}'s preview."),
        }
        .into();
    }
    Ok(v)
}

/// Releases `holder`'s turn on `lead_dir`'s preview `name`. When `only_stale` is `Some(data)`,
/// rechecks under the lease lock that the turn is no longer live before removing it, so delayed
/// cleanup from an ended turn can never drop a newer turn's lease.
pub(super) fn release_one(
    only_stale: Option<&Path>,
    lead_dir: &Path,
    name: &str,
    holder: &str,
) -> bool {
    let at = core::background::tmp(lead_dir).join("previews");
    let tpath = turn_path(&at, name);
    if !tpath.exists() {
        return false;
    }
    let Ok(_guard) = lock_turn(&at, name) else {
        return false;
    };
    if let Some(t) = read_turn(&tpath)
        && t.holder == holder
    {
        if let Some(data) = only_stale
            && live_at(&at, name).is_some_and(|p| alive(data, &p, &t))
        {
            return false;
        }
        return fs::remove_file(&tpath).is_ok();
    }
    false
}

fn release_all(dir: &Path, only_stale: bool) {
    let Some((lead_dir, _)) = root_of(dir) else {
        return;
    };
    let data = only_stale
        .then(|| dir.parent().and_then(Path::parent))
        .flatten();
    if only_stale && data.is_none() {
        return;
    }
    let me = id(dir);
    let at = core::background::tmp(&lead_dir).join("previews");
    for entry in fs::read_dir(&at).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.extension().is_some_and(|x| x == "turn")
            && let Some(name) = path.file_stem().and_then(|s| s.to_str())
        {
            let _ = release_one(data, &lead_dir, name, &me);
        }
    }
}

/// Releases every shared-preview turn held by `dir` on its lead's previews (never stops or deletes
/// the lead's preview or data). Used for explicit worker stop, archive, and delete.
pub(crate) fn release_held(dir: &Path) {
    release_all(dir, false);
}

/// Releases only shared-preview turns held by `dir` whose lease is no longer live, rechecked under
/// each lease lock. Used by background cleanup after a finished worker row.
pub(crate) fn release_stale(dir: &Path) {
    release_all(dir, true);
}

/// Daemon-pass check: whether `wid` appears as holder of any stale lead preview turn.
pub(crate) fn holds_stale(data: &Path, wid: &str) -> bool {
    let Some((lead_dir, _)) = root_of(&core::session_dir(data, wid)) else {
        return false;
    };
    let at = core::background::tmp(&lead_dir).join("previews");
    fs::read_dir(&at)
        .into_iter()
        .flatten()
        .flatten()
        .any(|e| {
            let p = e.path();
            if !p.extension().is_some_and(|x| x == "turn") {
                return false;
            }
            let Some(name) = p.file_stem().and_then(|s| s.to_str()) else {
                return false;
            };
            read_turn(&p).is_some_and(|t| {
                t.holder == wid && !live_at(&at, name).is_some_and(|pr| alive(data, &pr, &t))
            })
        })
}

/// Clears any turn file for `name` in `at` when the owner stops, restarts, or ends its preview.
pub(in crate::preview) fn clear_turn(at: &Path, name: &str) {
    let tpath = turn_path(at, name);
    if !tpath.exists() {
        return;
    }
    if let Ok(_guard) = lock_turn(at, name) {
        let _ = fs::remove_file(&tpath);
    }
}

/// Live turn holder `(session_id, since_ms)` for `owner_dir`'s live preview `p`, if any.
pub(in crate::preview) fn active_holder(
    data: &Path,
    owner_dir: &Path,
    name: &str,
    p: &Preview,
) -> Option<(String, u64)> {
    let tpath = turn_path(&core::background::tmp(owner_dir).join("previews"), name);
    let t = read_turn(&tpath)?;
    alive(data, p, &t).then_some((t.holder, t.since_ms))
}

/// Attaches the current worker holder to a lead's own status/reuse reply, if one holds a turn.
pub(in crate::preview) fn note_holder(
    data: &Path,
    dir: &Path,
    name: &str,
    p: &Preview,
    out: &mut Value,
) {
    let Some((holder, since)) = active_holder(data, dir, name, p) else {
        return;
    };
    out["holder"] = holder.clone().into();
    if let Some(text) = out["text"].as_str() {
        let who = holder_label(data, &holder);
        let age = age_words(since);
        out["text"] = format!("{text}\nin use by {who} (for {age}).").into();
    }
}

fn holder_label(data: &Path, holder: &str) -> String {
    match crate::workers::link(data, holder).filter(|l| !l.title.is_empty()) {
        Some(l) => format!("{holder} (\"{}\")", l.title),
        None => holder.to_string(),
    }
}

fn age_words(since_ms: u64) -> String {
    let secs = now_ms().saturating_sub(since_ms) / 1000;
    if secs < 60 {
        format!("{secs}s")
    } else if secs < 3600 {
        format!("{}m", secs / 60)
    } else {
        format!("{}h", secs / 3600)
    }
}

//! How long a session's PRs wait for their next read.

use super::super::pace::Pace;
use super::wake::watch_enabled;
use brigadier_core::{git, host, session_dir};
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

pub(super) const RUNNING: Duration = Duration::from_secs(30);
pub(super) const OPEN: Duration = Duration::from_secs(2 * 60);
pub(super) const QUIET: Duration = Duration::from_secs(5 * 60);

/// A session whose agent its PRs wake keeps the full pace while a window is open, hidden or not.
pub(super) fn of(data: &Path, pace: Pace, owner: &str) -> Pace {
    match pace {
        Pace::Hidden | Pace::Battery if watch_enabled(data, owner) => Pace::Full,
        _ => pace,
    }
}

pub(super) fn has_none(kept: Option<&Value>) -> bool {
    kept.and_then(|k| k["prs"].as_array())
        .is_some_and(Vec::is_empty)
}

pub(super) fn has_merged(kept: Option<&Value>) -> bool {
    kept.and_then(|k| k["prs"].as_array())
        .is_some_and(|prs| prs.iter().any(|p| p["state"] == "merged"))
}

pub(super) fn pace_of(kept: Option<&Value>, pace: Pace, prev_errors: u32) -> (Duration, u32) {
    if kept.is_some_and(|k| !k["error"].is_null()) {
        let errors = prev_errors.saturating_add(1);
        // Back off errored sessions (5m, 10m, 15m) so offline/auth failures never hammer at 30s/2m.
        return (QUIET * errors.min(3), errors);
    }
    (every(kept, pace), 0)
}

fn every(kept: Option<&Value>, pace: Pace) -> Duration {
    let prs: Vec<&Value> = (kept.and_then(|k| k["prs"].as_array()).into_iter().flatten()).collect();
    let open: Vec<&&Value> = prs.iter().filter(|p| p["state"] == "open").collect();
    match () {
        _ if pace <= Pace::Hidden => QUIET,
        _ if open
            .iter()
            .any(|p| p["running"].as_u64().is_some_and(|n| n > 0)) =>
        {
            RUNNING
        }
        _ if pace == Pace::Battery => QUIET,
        // Published with no PR yet: one made outside the app (gh, the host's page) shows soon.
        _ if has_none(kept) => OPEN,
        _ if open.is_empty() => QUIET,
        _ => OPEN,
    }
}

/// Schedule and reconciliation metadata for one session or folder-chat claim.
pub(super) struct Next {
    pub(super) at: Instant,
    pub(super) started: Instant,
    pub(super) left: Option<SystemTime>,
    pub(super) ok_at: Option<u64>,
    pub(super) merged: bool,
    pub(super) moved_noop: bool,
    pub(super) errors: u32,
}

/// Reconciles an external `prs.json` write: advances the full-session deadline only when a
/// full-session read (`host list`) succeeded (or first failed); preserves it for one-row writes
/// (`host view`) and `detach`, only pulling it forward when pace tightens.
pub(super) fn reconcile(
    entry: &mut Next,
    data: &Path,
    id: &str,
    now_at: Option<SystemTime>,
    now: Instant,
    pace: Pace,
) {
    let kept_val = host::kept(&kept_dir(data, id));
    let kept_opt = (!kept_val.is_null()).then_some(kept_val);
    let ok_at = kept_opt.as_ref().and_then(|k| k["okAt"].as_u64());
    let has_error = kept_opt.as_ref().is_some_and(|k| !k["error"].is_null());
    let row_created = entry.ok_at.is_none()
        && kept_opt
            .as_ref()
            .and_then(|k| k["prs"].as_array())
            .is_some_and(|prs| prs.iter().any(|p| p["viewedAtMs"].is_u64()));
    let full_ok = ok_at.is_some() && ok_at != entry.ok_at && !has_error && !row_created;
    if full_ok || (has_error && entry.errors == 0) {
        let age = now_at
            .and_then(|t| t.elapsed().ok())
            .unwrap_or(Duration::ZERO);
        let (wait, errors) = pace_of(kept_opt.as_ref(), pace, 0);
        entry.at = now + wait.saturating_sub(age);
        entry.errors = errors;
    } else if !has_error {
        let (wait, _) = pace_of(kept_opt.as_ref(), pace, 0);
        entry.at = entry.at.min(now + wait);
    }
    entry.left = now_at;
    entry.ok_at = ok_at;
    entry.merged = has_merged(kept_opt.as_ref());
    entry.moved_noop = false;
}

/// A window shown again, or back on power: each session is due when it would have been at that pace.
pub(super) fn quicken(next: &mut HashMap<String, Next>, data: &Path, pace: Pace) {
    for (id, entry) in next.iter_mut().filter(|(_, entry)| entry.errors == 0) {
        let kept = host::kept(&kept_dir(data, id));
        let (wait, _) = pace_of((!kept.is_null()).then_some(&kept), pace, 0);
        entry.at = entry.at.min(entry.started + wait);
    }
}

pub(super) fn kept_dir(data: &Path, id: &str) -> PathBuf {
    // A claimed repo's are beside its claim; a session's own, read without the projects list.
    match id.contains('@') {
        true => host::dir(data, id),
        false => session_dir(data, id),
    }
}

pub(super) fn kept_at(data: &Path, id: &str) -> Option<SystemTime> {
    std::fs::metadata(kept_dir(data, id).join("prs.json"))
        .and_then(|m| m.modified())
        .ok()
}

/// True when `id` resolves to a plain folder with no `.git` anywhere above it (or a missing
/// folder): `host::pr` would only fork `git rev-parse` to fail with `NOT_REPO` and `host::chat`
/// returns `None`.
pub(super) fn no_checkout(data: &Path, id: &str) -> bool {
    let Ok(folder) = git::folder(data, &git::Target::session(id)) else {
        return false;
    };
    if !folder.is_dir() {
        return true;
    }
    let root = brigadier_frames::canonical(&folder).unwrap_or(folder);
    !root.ancestors().any(|a| a.join(".git").exists())
}

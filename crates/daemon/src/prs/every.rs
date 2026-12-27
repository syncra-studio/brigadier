//! How long a session's PRs wait for their next read.

use super::super::pace::Pace;
use super::wake::watch_enabled;
use serde_json::Value;
use std::path::Path;
use std::time::Duration;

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

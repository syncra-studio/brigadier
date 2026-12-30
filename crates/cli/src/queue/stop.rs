//! The Stop of a running turn [D159].

use super::{change, cut};
use crate::{control, owner};
use brigadier_core as core;
use serde_json::{Value, json};
use std::io;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

fn now_ns() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos())
}

/// Signals any in-flight hand-off helper to cancel before Stop waits on `queue.lock`.
/// Writes `<ts> active` while Stop runs and `<ts>` on drop so fast Stops (< 50 ms) are never missed.
struct HelperCancel(Option<PathBuf>);
impl HelperCancel {
    fn arm(dir: &Path) -> Self {
        if !dir.join("session.json").is_file() {
            return Self(None);
        }
        let body = format!("{} active\n", now_ns());
        let _ = core::write_atomic(&dir.join("helper-cancel"), body.as_bytes());
        Self(Some(dir.to_path_buf()))
    }
}
impl Drop for HelperCancel {
    fn drop(&mut self) {
        if let Some(dir) = self.0.take()
            && dir.join("session.json").is_file()
        {
            let body = format!("{}\n", now_ns());
            let _ = core::write_atomic(&dir.join("helper-cancel"), body.as_bytes());
        }
    }
}

/// Stop [D159]: the queue is paused first, so nothing goes on while the turn ends, and stays paused
/// if anything waits, including what was added during the Stop. Then the agent's own stop, and the
/// kill only when it has none or it didn't stop in time. `by`: "user", "pause" for a worker's Pause,
/// or "lead" for its lead's stop, `from` naming that session [C76].
pub fn stop(data: &Path, id: &str, by: &str, from: Option<&str>) -> io::Result<Value> {
    // Its computer calls before all: their next step waits at once, not till the daemon sees the
    // turn end, then answers Stopped; a worker's Pause and End too, not only the strip's Stop [D907].
    crate::computer::pause(id, true);
    let dir = core::session_dir(data, id);
    let _helper_cancel = HelperCancel::arm(&dir);
    let mut mine = 0;
    change(&dir, |q| {
        q.stops += 1;
        mine = q.stops;
        (q.paused, q.stopping) = (true, true);
        Ok(())
    })?;
    let stopped = (|| {
        if let Ok(Some(stopped)) = control::interrupt_from(data, id, by, from) {
            return Ok(stopped);
        }
        match owner::call(data, id, json!({"op": "stop", "by": by, "from": from})) {
            Ok(v) => Ok(v),
            // A cut-off worker's is logged, so its parent's next message waits for Resume; a
            // chat's waiting for its limit's reset or a dead host's carry-on, so the daemon
            // doesn't carry it on [D182, D58].
            Err(_)
                if matches!(by, "user" | "lead")
                    && (cut::stoppable(data, id) || waits(data, id)) =>
            {
                owner::ensure(data, &core::load(data, id)?)?;
                owner::call(data, id, json!({"op": "stop", "by": by, "from": from}))
            }
            // No owner, its lock held through the sweep: nothing can be running under us, but
            // leftovers recorded in the log still go.
            Err(e) => {
                let _unowned = owner::unowned(data, id, &e)?;
                let f = core::fold(&dir, true)?;
                Ok(json!({"ok": true, "owner": e.to_string(), "swept": core::sweep(&f.fold, &dir)}))
            }
        }
    })();
    change(&dir, |q| {
        if q.stops == mine {
            q.stopping = false;
        }
        Ok(())
    })?;
    stopped
}

/// A chat waiting to carry on by itself, its host gone: at its usage limit, or after its host
/// died of what nobody chose [D58].
pub(crate) fn waits(data: &Path, id: &str) -> bool {
    let Ok(spec) = core::load(data, id) else {
        return false;
    };
    let worker = crate::workers::link(data, id).is_some();
    core::fold(&spec.dir, true).is_ok_and(|f| {
        crate::accounts::reset::row(&spec, &f.fold, worker).is_some()
            || core::fold::host_died(&f.fold).is_some()
            || core::fold::reconnect(&f.fold, false).is_some()
    })
}

/// Holds the queue as a Stop under way does, with no turn to stop: the app's quit, so what its
/// stopped `!` commands report waits for Resume (D90, D58). `false` ends the hold; what came
/// meanwhile stays paused.
pub fn stopping(dir: &Path, on: bool) -> io::Result<()> {
    change(dir, |q| {
        q.stopping = on;
        q.paused |= on;
        Ok(())
    })
}

/// The daemon's start: a Stop the last one was cut short in is over, so what's added from now on
/// goes as usual; what waited then stays paused till Resume.
pub fn started(data: &Path) {
    for id in core::ids(data) {
        let dir = core::session_dir(data, &id);
        if super::read(&dir).is_ok_and(|q| q.stopping)
            && let Err(e) = stopping(&dir, false)
        {
            eprintln!("brigadierd: queue {id}: {e}");
        }
    }
}

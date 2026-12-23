//! The daemon's pass over a sender's open messages: each finished, or settled by its receiver's log.

use super::{DONE, In, OPEN, Out, all, held, path, reply, save, settle_out};
use crate::{owner, queue, workers};
use brigadier_core::{self as core, fold::Fold};
use brigadier_frames::{procs, take_lock};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

/// Open senders parked on unchanged receivers: `(receiver_id, row_stamp)`.
type WatchMap = BTreeMap<String, Vec<(String, Value)>>;
static WATCH: Mutex<Option<WatchMap>> = Mutex::new(None);
/// Bumped whenever any sender is woken so an in-flight `finish` never parks over a fresh wake.
static WAKE_GEN: AtomicU64 = AtomicU64::new(0);

fn row_stamp(rows: &BTreeMap<String, Value>, id: &str) -> Value {
    let Some(r) = rows.get(id) else {
        return Value::Null;
    };
    json!([
        r["state"],
        r["archived"],
        r["updated"],
        r["items"],
        r["finished"],
        r["queue"],
        r["touched"],
    ])
}

pub(super) fn wake_gen() -> u64 {
    WAKE_GEN.load(Ordering::Acquire)
}

pub(super) fn stamps(rows: &BTreeMap<String, Value>) -> BTreeMap<String, Value> {
    rows.keys()
        .map(|k| (k.clone(), row_stamp(rows, k)))
        .collect()
}

pub(super) fn wake(id: &str) {
    let mut watch = WATCH.lock().unwrap();
    WAKE_GEN.fetch_add(1, Ordering::AcqRel);
    if let Some(w) = watch.as_mut() {
        w.remove(id);
    }
}

pub(super) fn sync_watch(woken: &BTreeSet<String>, open: &BTreeSet<String>) {
    let mut watch = WATCH.lock().unwrap();
    if !woken.is_empty() {
        WAKE_GEN.fetch_add(1, Ordering::AcqRel);
    }
    if let Some(w) = watch.as_mut() {
        for id in woken {
            w.remove(id);
        }
        w.retain(|id, _| open.contains(id));
    }
}

pub(super) fn parked(id: &str, rows: &BTreeMap<String, Value>) -> bool {
    WATCH
        .lock()
        .unwrap()
        .as_ref()
        .and_then(|w| w.get(id))
        .is_some_and(|deps| {
            !deps.is_empty() && deps.iter().all(|(to, fp)| row_stamp(rows, to) == *fp)
        })
}

pub(super) fn park(
    id: &str,
    waiting: BTreeSet<String>,
    stamps: &BTreeMap<String, Value>,
    epoch: u64,
) {
    let mut watch = WATCH.lock().unwrap();
    if WAKE_GEN.load(Ordering::Acquire) != epoch {
        return;
    }
    let deps = waiting
        .into_iter()
        .map(|to| (to.clone(), stamps.get(&to).cloned().unwrap_or(Value::Null)))
        .collect();
    watch
        .get_or_insert_with(BTreeMap::new)
        .insert(id.into(), deps);
}

/// Finishes and settles a sender's open messages; with none left, it leaves the set.
/// Returns `Some(waiting)` with the receiver ids still holding open messages so the daemon can
/// park this sender until one of those receivers changes, or `None` when a transient step
/// (in-flight send, contended lock, retry) needs a prompt re-check on the next tick.
pub(super) fn finish(
    data: &Path,
    from: &str,
    states: &BTreeMap<String, String>,
) -> io::Result<Option<BTreeSet<String>>> {
    let mut open = false;
    let mut recheck = false;
    let mut waiting = BTreeSet::new();
    for out in all::<Out>(data, from, "out") {
        let Some(mut out) = held::current(data, from, out) else {
            open = true;
            recheck = true;
            continue;
        };
        // A Recover that died before it reopened this one left its link in the receiver's log:
        // that link settles it, as the Recover would have [D66].
        if out.state == "uncertain" && relinked(data, &out.to, &out.mid) {
            held::reopen(data, &out.to, &serde_json::json!([out.mid]));
            let Some(now) = workers::read_json(&path(data, from, "out", &out.mid)) else {
                continue;
            };
            out = now;
        }
        // A worker's question is its parent's to settle, by its answer.
        if DONE.contains(&out.state.as_str()) || reply::ASKS.contains(&out.state.as_str()) {
            continue;
        }
        let to = out.to.clone();
        let dir = core::session_dir(data, &to);
        let at = path(data, &to, "in", &out.mid);
        let mut rec: Option<In> = workers::read_json(&at);
        if core::load(data, &to).is_err() {
            settle_out(data, from, &mut out, "dropped", Some("deleted"));
            continue;
        }
        // What comes of a steer is saved under its receiver's queue lock: held, it's still on its way.
        if rec.as_ref().is_some_and(|r| r.state == "steering") {
            let Some(_lock) = take_lock(&dir.join("queue.lock"))? else {
                open = true;
                recheck = true;
                continue;
            };
            rec = workers::read_json(&at);
        }
        // Cut short before its receiver had it, or while it was being queued: once now, under
        // the receiver's lock, which drops a repeat.
        let cut = match &rec {
            None => true,
            Some(r) => {
                matches!(r.state.as_str(), "adding" | "held")
                    || (r.state == "steering"
                        && !core::fold(&dir, true)?.fold.cids.contains_key(&out.mid))
            }
        };
        if cut {
            open = true;
            reply::again(data, from, &mut out, rec.is_none())?;
            // Held for a chat that was stopped: only that chat's next turn moves it on.
            let state = states.get(&to).map_or("", String::as_str);
            match rec.is_some_and(|r| r.state == "held") && matches!(state, "stopped" | "idle_jobs")
            {
                true => _ = waiting.insert(to),
                false => recheck = true,
            }
            continue;
        }
        let Some(mut rec) = rec else { continue };
        // Archived sessions hold paused queues that cannot drain until restored; skip folding
        // multi-megabyte archived logs when the message is still pending in `queue.json`.
        if rec.state == "queued" && dir.join("archived").exists() && queue::pending(&dir, &out.mid)
        {
            open = true;
            waiting.insert(to);
            continue;
        }
        let f = core::fold(&dir, true)?.fold;
        let state = states.get(&to).map_or("", String::as_str);
        let settled = if f.cids.contains_key(&out.mid) {
            match rec.state.as_str() {
                "steering" => proof(data, &to, &f, &out.mid),
                "delivered" | "uncertain" => Some(rec.state.as_str()),
                _ => workers::settled(&f, &out.mid, state),
            }
        } else if queue::pending(&dir, &out.mid) {
            None
        } else if rec.state == "queued" {
            Some("dropped")
        } else {
            None
        };
        let Some(settled) = settled.map(String::from) else {
            open = true;
            waiting.insert(to);
            continue;
        };
        if rec.state != settled {
            rec.state = settled.clone();
            save(data, &to, "in", &out.mid, &rec)?;
        }
        let why = match settled.as_str() {
            "dropped" => Some("removed from its queue"),
            // In its agent's own words.
            "refused" => (f.replies.get(last(&f, &out.mid))).and_then(|r| r["error"].as_str()),
            _ => None,
        };
        settle_out(data, from, &mut out, &settled, why);
    }
    // Read again under its lock: one opened since this pass read them stays open [D66].
    let mut set = OPEN.lock().unwrap();
    let settled =
        |o: &Out| DONE.contains(&o.state.as_str()) || reply::ASKS.contains(&o.state.as_str());
    if !open && all::<Out>(data, from, "out").iter().all(settled) {
        set.as_mut().map(|o| o.remove(from));
        return Ok(Some(BTreeSet::new()));
    }
    Ok((!recheck).then_some(waiting))
}

/// Whether a Recover logged where `mid` went, and that settles it or may yet: taken, resent, or
/// given back with its recovery.
fn relinked(data: &Path, to: &str, mid: &str) -> bool {
    let Ok(f) = core::fold(&core::session_dir(data, to), true) else {
        return false;
    };
    f.fold.replies.contains_key(mid) && proof(data, to, &f.fold, mid) != Some("uncertain")
}

/// What the receiver's agent said of a steer written to it [D66]: it took it, refused it, or took
/// the recovery that gave it back; none yet while the process it went to may still reply. With
/// none to come, it stays uncertain.
fn proof(data: &Path, to: &str, f: &Fold, mid: &str) -> Option<&'static str> {
    let target = last(f, mid);
    let went_to = f.acking.get(target).map(|i| &i["child"]);
    // Its own process still, under the host that runs now: a host that died leaves its child in
    // the log, never able to reply through the one started since [D66].
    let host = owner::pid(data, to);
    let alive = (f.child.as_ref()).is_some_and(|c| {
        !c.exited
            && went_to.is_none_or(|w| w.is_null() || w == c.start_us)
            && procs::same(c.pid, c.start_us).is_some_and(|p| Some(p.ppid) == host)
    });
    match f.replies.get(target) {
        Some(r) if r["error"].is_null() => Some("delivered"),
        // The agent's own refusal.
        Some(r) if r["how"].is_null() => Some("refused"),
        _ if alive && f.acking.contains_key(target) => None,
        _ => Some("uncertain"),
    }
}

/// Each Recover that sent `mid` again names the next: the last one's word is its own.
fn last<'a>(f: &'a Fold, mid: &'a str) -> &'a str {
    let mut target = mid;
    for _ in 0..16 {
        let next = f.replies.get(target).filter(|r| r["how"] == "resent");
        let Some(next) = next.and_then(|r| r["as"].as_str()) else {
            break;
        };
        target = next;
    }
    target
}

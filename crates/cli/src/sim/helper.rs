//! The helpers this daemon runs, each its child, spoken to in JSON lines on its pipes: Brigadier
//! Simulator for iOS, and brigadier-android for Android's emulators (a request naming `grpc`), so
//! Android never needs Xcode.
//! It needs no macOS permissions, so it isn't started through LaunchServices as computer use's is;
//! the pipe is private to the two, and its signature is checked before each launch (fetch.rs).
//! A line with an `id` answers a call; one with an `ev` is the helper's own news, a live view's
//! frame or its end, and goes to live.rs. When the helper dies, live.rs hears it at once.

use super::{fetch, lock};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{RecvTimeoutError, Sender, channel};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

type Waiting = Arc<Mutex<HashMap<u64, Sender<Value>>>>;

struct Link {
    child: Child,
    stdin: ChildStdin,
    waiting: Waiting,
    /// CoreSimulator's version, and whether this helper was checked on it.
    version: (String, bool),
}

/// iOS's, then Android's.
static LINKS: Mutex<[Option<Link>; 2]> = Mutex::new([None, None]);

fn which(req: &Value) -> usize {
    usize::from(req.get("grpc").is_some())
}
static NEXT: AtomicU64 = AtomicU64::new(1);

/// `req` answered by the helper within `wait`, its words on a failure.
pub(super) fn call(
    data: &Path,
    here: &dyn Fn() -> bool,
    req: Value,
    wait: Duration,
) -> Result<Value, String> {
    call_until(data, here, req, wait, &|| false).map(|r| r.unwrap_or_default())
}

/// As `call`, but `stop` is asked every 50 ms while it waits: true ends the wait with None, and
/// the answer, when it comes, is dropped.
pub(super) fn call_until(
    data: &Path,
    here: &dyn Fn() -> bool,
    mut req: Value,
    wait: Duration,
    stop: &dyn Fn() -> bool,
) -> Result<Option<Value>, String> {
    let id = NEXT.fetch_add(1, Ordering::SeqCst);
    req["id"] = id.into();
    let (tx, rx) = channel();
    let k = which(&req);
    let pid = {
        let mut links = lock(&LINKS);
        let link = &mut links[k];
        if link
            .as_mut()
            .is_none_or(|l| l.child.try_wait().is_ok_and(|s| s.is_some()))
        {
            *link = Some(launch(data, here, k == 1)?);
        }
        let l = link.as_mut().expect("launched");
        lock(&l.waiting).insert(id, tx);
        let line = format!("{req}\n");
        if l.stdin.write_all(line.as_bytes()).is_err() {
            *link = None;
            return Err("Brigadier Simulator stopped; nothing was sent. Try again.".into());
        }
        l.child.id()
    };
    let until = std::time::Instant::now() + wait;
    let got = loop {
        let left = until.saturating_duration_since(std::time::Instant::now());
        match rx.recv_timeout(left.min(Duration::from_millis(50))) {
            Err(RecvTimeoutError::Timeout) if !left.is_zero() && stop() => {
                if let Some(l) = lock(&LINKS)[k].as_ref() {
                    lock(&l.waiting).remove(&id);
                }
                return Ok(None);
            }
            Err(RecvTimeoutError::Timeout) if !left.is_zero() => {}
            got => break got,
        }
    };
    match got {
        Ok(reply) if reply["ok"] == true => Ok(Some(reply)),
        Ok(reply) => Err(reply["error"].as_str().unwrap_or("Brigadier Simulator failed.").into()),
        Err(RecvTimeoutError::Disconnected) => {
            Err("Brigadier Simulator stopped mid-call; it may or may not have been done: read the screen again.".into())
        }
        Err(RecvTimeoutError::Timeout) => {
            // Every view shares the helper, so one slow call fails alone; only a helper that
            // doesn't answer a ping either is stuck: it's ended, and the next call starts another.
            if answers(k, pid, id) {
                return Err(format!(
                    "Brigadier Simulator didn't answer this in {} s; it may or may not have been done: read the screen again.",
                    wait.as_secs()
                ));
            }
            if let Some(mut l) = lock(&LINKS)[k].take_if(|l| l.child.id() == pid) {
                let _ = l.child.kill();
            }
            Err(format!(
                "Brigadier Simulator didn't answer in {} s and was restarted; it may or may not have been done: read the screen again.",
                wait.as_secs()
            ))
        }
    }
}

/// Whether helper `k`, still process `pid`, answers a `version` ping (its own queue in both
/// helpers, so a slow device doesn't hold it) within 5 s. `late`, the call that timed out, is
/// forgotten. One already gone or replaced isn't this call's to end.
fn answers(k: usize, pid: u32, late: u64) -> bool {
    let id = NEXT.fetch_add(1, Ordering::SeqCst);
    let (tx, rx) = channel();
    {
        let mut links = lock(&LINKS);
        let Some(l) = links[k].as_mut().filter(|l| l.child.id() == pid) else {
            return true;
        };
        let mut waiting = lock(&l.waiting);
        waiting.remove(&late);
        waiting.insert(id, tx);
        drop(waiting);
        let ping = format!("{{\"id\":{id},\"op\":\"version\"}}\n");
        if l.stdin.write_all(ping.as_bytes()).is_err() {
            return false;
        }
    }
    let ok = rx.recv_timeout(Duration::from_secs(5)).is_ok();
    if let Some(l) = lock(&LINKS)[k].as_ref() {
        lock(&l.waiting).remove(&id);
    }
    ok
}

/// `req` written to the running helper with no answer awaited: a live view's input, in order.
pub(super) fn post(mut req: Value) -> Result<(), String> {
    if req["adb"].is_string()
        && matches!(
            req["op"].as_str(),
            Some("press" | "key" | "button" | "touches")
        )
    {
        return super::android::view::post(&req);
    }
    req["id"] = Value::Null;
    let mut links = lock(&LINKS);
    let l = (links[which(&req)].as_mut())
        .ok_or("Brigadier Simulator isn't running; nothing was sent.")?;
    (l.stdin.write_all(format!("{req}\n").as_bytes()))
        .map_err(|_| "Brigadier Simulator stopped; nothing was sent.".to_string())
}

/// A line for the results while CoreSimulator is one this helper wasn't checked on.
pub(super) fn unchecked() -> Option<String> {
    let links = lock(&LINKS);
    let (version, checked) = &links[0].as_ref()?.version;
    (!checked).then(|| format!("(CoreSimulator {version} is one Brigadier wasn't checked on: if a step misbehaves, that's likely why.)"))
}

fn launch(data: &Path, here: &dyn Fn() -> bool, android: bool) -> Result<Link, String> {
    let exe = match android {
        true => fetch::android(data, here)?,
        false => fetch::need(data, here)?,
    };
    // No console window of its own on Windows, where the daemon that starts it has none.
    let mut child = brigadier_frames::spawn::windowless(&exe)
        .env("BRIGADIER_SIM_DATA", data)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        // Its own news of what failed goes to the daemon's log.
        .stderr(Stdio::inherit())
        .spawn()
        .map_err(|e| format!("Brigadier Simulator didn't start: {e}"))?;
    let stdin = child
        .stdin
        .take()
        .ok_or("Brigadier Simulator has no input.")?;
    let stdout = child
        .stdout
        .take()
        .ok_or("Brigadier Simulator has no output.")?;
    let waiting: Waiting = Arc::default();
    let replies = waiting.clone();
    thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            let Ok(reply) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if reply.get("ev").is_some() {
                super::live::event(reply);
                continue;
            }
            let to = reply["id"]
                .as_u64()
                .and_then(|id| lock(&replies).remove(&id));
            if let Some(to) = to {
                let _ = to.send(reply);
            }
        }
        // Gone: whoever waits hears it at once, and so does every live view.
        lock(&replies).clear();
        super::live::helper_gone(android);
    });
    let mut link = Link {
        child,
        stdin,
        waiting,
        version: (String::new(), true),
    };
    // Its first answer says which CoreSimulator it loaded, for the version gate.
    let (tx, rx) = channel();
    lock(&link.waiting).insert(0, tx);
    let _ = link.stdin.write_all(b"{\"id\":0,\"op\":\"version\"}\n");
    let v = rx
        .recv_timeout(Duration::from_secs(20))
        .unwrap_or(json!({}));
    if v["ok"] != true {
        let _ = link.child.kill();
        return Err(v["error"]
            .as_str()
            .map_or("Brigadier Simulator didn't come up.".into(), |e| {
                format!("Brigadier Simulator couldn't start: {e}")
            }));
    }
    if android {
        return Ok(link);
    }
    let version = v["coreSimulator"].as_str().unwrap_or("unknown").to_string();
    link.version = (version, v["checked"] == true);
    Ok(link)
}

/// Remove: the helper ends now; a later call would start it again.
pub(super) fn stop() {
    for l in lock(&LINKS).iter_mut().filter_map(Option::take) {
        let mut l = l;
        let _ = l.child.kill();
        // Gone before Remove deletes its files (Windows can't delete a running exe).
        let _ = l.child.wait();
    }
}

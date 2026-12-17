//! The helpers this daemon runs, each its child, spoken to in JSON lines on its pipes: Brigadier
//! Simulator for iOS, and brigadier-android for Android's emulators (a request naming `grpc`), so
//! Android never needs Xcode.
//! It needs no macOS permissions, so it isn't started through LaunchServices as computer use's is;
//! the pipe is private to the two, and its signature is checked before each launch (fetch.rs).
//! A line with an `id` answers a call; one with an `ev` is the helper's own news, a live view's
//! frame or its end, and goes to live.rs. When the helper dies, live.rs hears it at once.
//! A helper that died starts again at the next call, after 0.5 s doubling to 8 s; five deaths in a
//! row leave it off for a minute, or till the owner opens a view, then it gets one more try. One that hangs (two calls in a row unanswered, none
//! counted while a device boots) gets SIGQUIT, so macOS writes its crash report, then SIGKILL (as
//! Claude desktop does).

use super::{fetch, lock};
use serde_json::Value;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{RecvTimeoutError, Sender, channel};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

type Waiting = Arc<Mutex<HashMap<u64, Sender<Value>>>>;

struct Link {
    child: Child,
    stdin: ChildStdin,
    waiting: Waiting,
    /// CoreSimulator's version, and whether this helper was checked on it.
    version: Arc<Mutex<Option<String>>>,
    /// Set as Remove ends it: no crash.
    quit: Arc<AtomicBool>,
    ended: Arc<AtomicBool>,
    terminating: bool,
}

/// Each helper's deaths in a row, the last one's time, and the calls since its last answer that
/// went unanswered.
#[derive(Clone, Copy)]
struct Health {
    deaths: u32,
    last: Option<Instant>,
    strikes: u32,
}
static HEALTH: Mutex<[Health; 2]> = Mutex::new(
    [Health {
        deaths: 0,
        last: None,
        strikes: 0,
    }; 2],
);
const PARK: u32 = 5;
/// How long a parked helper rests before a call may start it again.
const REST: Duration = Duration::from_secs(60);
const PARKED: &str = "Not sent: Brigadier Simulator stopped 5 times in a row, so it rests for a minute: run this again after that. If it stops again, ask the owner to open this device in Brigadier to restart it.";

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
        let mut links = running(data, here, k)?;
        let l = links[k].as_mut().expect("launched");
        lock(&l.waiting).insert(id, tx);
        let line = format!("{req}\n");
        if l.stdin.write_all(line.as_bytes()).is_err() {
            lock(&l.waiting).remove(&id);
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
            let mut links = lock(&LINKS);
            let timed_out = links[k].as_mut().filter(|l| l.child.id() == pid);
            let terminate = timed_out.is_some_and(|l| {
                lock(&l.waiting).remove(&id);
                if l.terminating || l.ended.load(Ordering::Acquire) || super::create::any_booting() {
                    return false;
                }
                let mut health = lock(&HEALTH);
                health[k].strikes += 1;
                if health[k].strikes < 2 {
                    return false;
                }
                l.terminating = true;
                end(l, k);
                true
            });
            if !terminate {
                return Err(format!(
                    "Brigadier Simulator didn't answer this in {} s; it may or may not have been done: read the screen again.",
                    wait.as_secs()
                ));
            }
            Err(format!(
                "Brigadier Simulator didn't answer in {} s and was restarted; it may or may not have been done: read the screen again.",
                wait.as_secs()
            ))
        }
    }
}

/// The helpers, with `k` running: started again if it died, after its backoff; refused while parked.
fn running(
    data: &Path,
    here: &dyn Fn() -> bool,
    k: usize,
) -> Result<MutexGuard<'static, [Option<Link>; 2]>, String> {
    let since = Instant::now();
    loop {
        let mut links = lock(&LINKS);
        let link = &mut links[k];
        if let Some(l) = link {
            if !l.ended.load(Ordering::Acquire) {
                if !l.terminating && l.child.try_wait().is_ok_and(|status| status.is_none()) {
                    return Ok(links);
                }
                if !here() {
                    return Err("Not sent: stopped.".into());
                }
                // Let the reply reader account for the death and end the old views first; past
                // 10 s it's stuck, so the helper is ended here.
                if since.elapsed() < Duration::from_secs(10) {
                    drop(links);
                    thread::sleep(Duration::from_millis(20));
                    continue;
                }
            }
            if let Some(mut l) = link.take() {
                let _ = l.child.kill();
                let _ = l.child.wait();
            }
        }
        let h = lock(&HEALTH)[k];
        if h.deaths >= PARK && h.last.is_some_and(|at| at.elapsed() < REST) {
            return Err(PARKED.into());
        }
        let backoff = Duration::from_millis(500 << h.deaths.saturating_sub(1).min(4));
        let left = h
            .last
            .map_or(Duration::ZERO, |at| backoff.saturating_sub(at.elapsed()));
        if left.is_zero() {
            *link = Some(launch(data, here, k == 1)?);
            lock(&HEALTH)[k].strikes = 0;
            return Ok(links);
        }
        drop(links);
        thread::sleep(left);
    }
}

/// A boot's answer: Done only when iOS's helper, or Android's, runs or can start, since a booted
/// device it can't reach can't be driven.
pub(super) fn booted(
    data: &Path,
    here: &dyn Fn() -> bool,
    android: bool,
    what: &str,
    next: &str,
) -> String {
    match running(data, here, usize::from(android)) {
        Ok(_) => format!("Done: {what}. {next}"),
        Err(e) => {
            let e = e.trim_start_matches("Not sent: ");
            format!("Sent: {what}, but it can't be driven yet: {e} {next}")
        }
    }
}

/// A hung helper: SIGQUIT first, so macOS writes a crash report with its threads, then SIGKILL 2 s
/// later. Its death counts as a crash.
fn end(l: &Link, k: usize) {
    let ended = l.ended.clone();
    #[cfg(unix)]
    unsafe {
        libc::kill(l.child.id() as i32, libc::SIGQUIT);
    }
    thread::spawn(move || {
        #[cfg(unix)]
        thread::sleep(Duration::from_secs(2));
        if let Some(l) = lock(&LINKS)[k]
            .as_mut()
            .filter(|l| Arc::ptr_eq(&l.ended, &ended))
        {
            let _ = l.child.kill();
        }
    });
}

/// Start the helper before registering views so an old helper's exit cannot end their watches.
pub(super) fn prepare(data: &Path, req: &Value, again: bool) -> Result<(), String> {
    let k = which(req);
    if !again {
        let mut health = lock(&HEALTH);
        let h = &mut health[k];
        if h.deaths >= PARK {
            (h.deaths, h.last) = (0, None);
        }
    }
    running(data, &|| true, k).map(drop)
}

/// `req` written to the running helper with no answer awaited: a live view's input, in order.
pub(super) fn post(mut req: Value) -> Result<(), String> {
    if req["adb"].is_string()
        && matches!(
            req["op"].as_str(),
            Some("press" | "key" | "keys" | "button" | "touches")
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
    let version = lock(&links[0].as_ref()?.version);
    version.as_ref().map(|version| format!("(CoreSimulator {version} is one Brigadier wasn't checked on: if a step misbehaves, that's likely why.)"))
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
    let version = Arc::new(Mutex::new(None));
    let reported = version.clone();
    let quit = Arc::new(AtomicBool::new(false));
    let ended = Arc::new(AtomicBool::new(false));
    let (quitting, finished, born, k) = (
        quit.clone(),
        ended.clone(),
        Instant::now(),
        usize::from(android),
    );
    thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            let Ok(reply) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if reply.get("ev").is_some() {
                super::live::event(reply);
                continue;
            }
            lock(&HEALTH)[k].strikes = 0;
            if !android && reply["id"] == 0 && reply["ok"] == true && reply["checked"] != true {
                *lock(&reported) =
                    Some(reply["coreSimulator"].as_str().unwrap_or("unknown").into());
            }
            let to = reply["id"]
                .as_u64()
                .and_then(|id| lock(&replies).remove(&id));
            if let Some(to) = to {
                let _ = to.send(reply);
            }
        }
        // Gone: whoever waits hears it at once, and so does every live view. Unless Remove ended
        // it, it died: a crash in a row with the last, unless it ran a minute first.
        if !quitting.load(Ordering::SeqCst) {
            let mut health = lock(&HEALTH);
            let h = &mut health[k];
            h.deaths = if born.elapsed() > Duration::from_secs(60) {
                1
            } else {
                h.deaths + 1
            };
            h.last = Some(Instant::now());
            eprintln!(
                "sim: {} helper died ({} in a row)",
                ["iOS", "Android"][k],
                h.deaths
            );
        }
        super::live::helper_gone(android);
        finished.store(true, Ordering::Release);
        lock(&replies).clear();
    });
    let mut link = Link {
        child,
        stdin,
        waiting,
        version,
        quit,
        ended,
        terminating: false,
    };
    // Query the version first. Ordinary calls still use the same two-timeout rule during startup.
    if !android {
        let _ = link.stdin.write_all(b"{\"id\":0,\"op\":\"version\"}\n");
    }
    Ok(link)
}

/// The iOS helper, stuck on `udid`, ends now, not counted as a crash, so the next call starts a
/// fresh one: at most once a minute, and never while it shows another device, whose live view it
/// would cut. Whether it was ended.
pub(super) fn restart_ios(udid: &str) -> bool {
    static LAST: Mutex<Option<Instant>> = Mutex::new(None);
    let mut last = lock(&LAST);
    let soon = last.is_some_and(|at| at.elapsed() < Duration::from_secs(60));
    if soon || super::live::viewed().iter().any(|v| v != udid) {
        return false;
    }
    *last = Some(Instant::now());
    // Taken out first: the lock isn't held while it's killed.
    let taken = lock(&LINKS)[0].take();
    let Some(mut l) = taken else {
        return false;
    };
    eprintln!("sim: the iOS helper named no front app twice; restarting it");
    l.quit.store(true, Ordering::SeqCst);
    let _ = l.child.kill();
    let _ = l.child.wait();
    true
}

/// Remove: the helper ends now; a later call would start it again.
pub(super) fn stop() {
    for l in lock(&LINKS).iter_mut().filter_map(Option::take) {
        let mut l = l;
        l.quit.store(true, Ordering::SeqCst);
        let _ = l.child.kill();
        // Gone before Remove deletes its files (Windows can't delete a running exe).
        let _ = l.child.wait();
    }
}

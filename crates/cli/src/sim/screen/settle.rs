//! An action's settle: the device's frames counted by its helper till they stop, then reads.

use super::elements::SILENT;
use super::{Screen, read, read_if};
use crate::sim::{droid, helper, live, lock, shape, simctl::Device};
use serde_json::Value;
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

/// A settle's frame count, armed on the helper just before an input goes (the helpers' `quiet`):
/// its `settle` request, or None where frames can't be counted (no helper, no gRPC yet), and then
/// reads alone tell when the screen is still.
pub(in crate::sim) struct Armed {
    request: Option<Value>,
    early: bool,
    /// The screen's picture just before the input (`changes`).
    was: Option<String>,
}

impl Armed {
    /// A launched app or an opened page fills in late, after its first animation: quiet is 500 ms
    /// without a frame, not 200.
    pub(in crate::sim) fn slow(mut self) -> Self {
        if let Some(req) = &mut self.request {
            req["still"] = 500.into();
        }
        self
    }

    pub(in crate::sim) fn prove_early(mut self) -> Self {
        self.early = true;
        self
    }
}

fn cancel(mut req: Value) {
    req["cancel"] = true.into();
    let _ = helper::post(req);
}

/// Armed and never settled (the input failed): the helper stops counting at once.
impl Drop for Armed {
    fn drop(&mut self) {
        if let Some(req) = self.request.take() {
            cancel(req);
        }
    }
}

pub(in crate::sim) fn arm(data: &Path, here: &dyn Fn() -> bool, d: &Device) -> Armed {
    let request = droid::target(data, d).ok().and_then(|mut req| {
        req["op"] = "quiet".into();
        let got = helper::call(data, here, req.clone(), Duration::from_secs(5)).ok()?;
        let token = got["quiet"].as_str()?;
        req["op"] = "settle".into();
        req["quiet"] = token.into();
        Some(req)
    });
    // After the arm: on iOS it's what has the simulator fill the screen's surface.
    let was = request.as_ref().and_then(|_| picture(data, here, d));
    Armed {
        request,
        early: false,
        was,
    }
}

/// The screen's picture, coarsened, as a hash (the helpers' `picture`); a few tries, as the
/// surface can come a moment after the arm.
fn picture(data: &Path, here: &dyn Fn() -> bool, d: &Device) -> Option<String> {
    let mut req = droid::target(data, d).ok()?;
    req["op"] = "picture".into();
    (0..3).find_map(|i| {
        thread::sleep(Duration::from_millis(50 * i));
        let got = helper::call(data, here, req.clone(), Duration::from_secs(5)).ok()?;
        got["picture"].as_str().map(String::from)
    })
}

/// What an action changed: the elements' diff; where no element read changed, whether the picture
/// did and holds still, for what the reader can't see (a web page, a system sheet).
pub(in crate::sim) fn changes(
    data: &Path,
    here: &dyn Fn() -> bool,
    d: &Device,
    before: &Screen,
    now: &Screen,
) -> String {
    let diff = super::diff(before, now);
    let unread = before.unread.is_some() || now.unread.is_some();
    let Some(was) = (now.was.as_ref()).filter(|_| unread || diff.starts_with("Nothing")) else {
        return diff;
    };
    let after = picture(data, here, d);
    thread::sleep(Duration::from_millis(250));
    match after.is_some_and(|a| &a != was && picture(data, here, d) == Some(a)) {
        true if unread => "The screen's picture changed.".into(),
        true => PICTURE.into(),
        false => diff,
    }
}

/// `changes` where only the picture changed; a run's step keeps it, as its element diff can't see it.
pub(in crate::sim) const PICTURE: &str = "No element read changed, but the screen's picture did: what changed may be one the reader can't see (a web page or a system sheet); screenshot to see it.";

/// An action the owner took the device over in the middle of: what's read after is theirs too.
pub(in crate::sim) const OWNER: &str =
    "but the owner took the device over during it, so it's unproven: snapshot again";

/// The owner has the device: waits for their Continue, and the read before it goes. True if so.
fn owner_had(me: &str, d: &Device) -> Result<bool, String> {
    if !live::taken(&d.udid) {
        return Ok(false);
    }
    drop_kept(me, &d.udid);
    live::wait_for_owner(&d.udid)?;
    Ok(true)
}

/// The longest a settle waits for the frames to stop, before two equal reads decide instead.
const FRAMES_MOST: Duration = Duration::from_secs(2);

/// After an input sent since `armed`: the frames' quiet (none within 300 ms: nothing changed), then
/// one read; a screen that never goes quiet (a caret, a spinner, a video) is still once two reads
/// 250 ms apart are equal. A `want` not read yet is read again at 50, 100, then every 250 ms, to `most`.
/// An explicit tap expectation can finish on its proving read during the frame wait.
/// The owner taking the device over ends it, read afresh after their Continue, as `owner`.
/// The input went, so a screen that can't be read is no error: it comes back `unread`.
pub(in crate::sim) fn settled(
    data: &Path,
    here: &dyn Fn() -> bool,
    me: &str,
    d: &Device,
    most: Duration,
    mut armed: Armed,
    want: Option<&dyn Fn(&Screen) -> bool>,
) -> Screen {
    let until = Instant::now() + most;
    let left = || until.saturating_duration_since(Instant::now());
    let taken = || live::taken(&d.udid);
    let (mut quiet, mut owner) = (false, false);
    // The input went: the owner keeping the device past the wait still ends it as Sent, not an error.
    let had = || owner_had(me, d).unwrap_or(true);
    let proven = RefCell::new(None);
    let saw_owner = Cell::new(false);
    if let Some(mut req) = armed.request.take() {
        let frame_wait = left().min(FRAMES_MOST);
        let frame_end = Instant::now() + frame_wait;
        req["cap"] = (frame_wait.as_millis() as u64).into();
        let early = want.filter(|_| armed.early);
        let stopped = || {
            let owner = taken();
            saw_owner.set(saw_owner.get() || (early.is_some() && owner));
            !here() || owner || saw_owner.get()
        };
        let stop = || {
            let Some(want) = early.filter(|_| Instant::now() < frame_end) else {
                return stopped();
            };
            if stopped() {
                return true;
            }
            let by = frame_end.min(Instant::now() + Duration::from_millis(150));
            if let Ok(Some(s)) = read_if(data, &|| !stopped(), me, d, Some(by), want) {
                proven.replace(Some(s));
                return true;
            }
            stopped()
        };
        let wait = left() + Duration::from_secs(2);
        match helper::call_until(data, here, req.clone(), wait, &stop) {
            Ok(Some(v)) => quiet = v["quiet"] == true,
            Ok(None) => cancel(req),
            Err(e) => {
                cancel(req);
                eprintln!("sim: {}'s frames: {e}", d.name);
            }
        }
    }
    owner |= had() || saw_owner.get();
    // Sent by now: once one read is in, a later one failing ends the settle with it, not an error.
    let mut last = match proven.into_inner().filter(|_| !owner && here()) {
        Some(s) => {
            quiet = true;
            s
        }
        None => read_by(data, here, me, d, until).unwrap_or_else(|e| Screen::unread((0.0, 0.0), e)),
    };
    while !quiet && !owner && here() && !left().is_zero() {
        thread::sleep(Duration::from_millis(250).min(left()));
        owner |= had();
        let Ok(now) = read_by(data, here, me, d, until) else {
            break;
        };
        quiet = now.app == last.app && now.keyboard == last.keyboard && now.key() == last.key();
        last = now;
    }
    let mut steps = [50, 100].into_iter().chain(std::iter::repeat(250));
    while want.is_some_and(|w| !w(&last)) && !owner && here() && !left().is_zero() {
        let ms = steps.next().unwrap_or(250);
        thread::sleep(Duration::from_millis(ms).min(left()));
        owner |= had();
        match read_by(data, here, me, d, until) {
            Ok(now) => last = now,
            Err(_) => break,
        }
    }
    // Read afresh after their Continue; failing that, the last read, marked as theirs.
    if had() {
        owner = true;
        last = read_by(data, here, me, d, until).unwrap_or(last);
    }
    last.settled = quiet;
    last.owner = owner;
    last.was = armed.was.take();
    if owner {
        drop_kept(me, &d.udid);
    }
    last
}

/// The first read holding `want`, read again at 50, 100, then every 250 ms; else the last, at
/// `most`. While the owner has the device it waits for their Continue, reads afresh, and the read
/// says `owner`.
pub(in crate::sim) fn wait_for(
    data: &Path,
    here: &dyn Fn() -> bool,
    me: &str,
    d: &Device,
    most: Duration,
    want: &dyn Fn(&Screen) -> bool,
) -> Result<Screen, String> {
    let until = Instant::now() + most;
    let mut steps = [50, 100].into_iter().chain(std::iter::repeat(250));
    let mut owner = false;
    loop {
        owner |= owner_had(me, d)?;
        let mut now = read_by(data, here, me, d, until)?;
        now.owner = owner;
        let left = until.saturating_duration_since(Instant::now());
        if want(&now) || left.is_zero() || !here() {
            return Ok(now);
        }
        thread::sleep(Duration::from_millis(steps.next().unwrap_or(250)).min(left));
    }
}

/// A read, tried again till `until`: between two windows Android has no app window for a moment.
fn read_by(
    data: &Path,
    here: &dyn Fn() -> bool,
    me: &str,
    d: &Device,
    until: Instant,
) -> Result<Screen, String> {
    loop {
        match read(data, here, me, d) {
            // Silent: the read itself waited for it.
            Err(e)
                if !e.starts_with(SILENT)
                    && here()
                    && Instant::now() + Duration::from_millis(100) < until =>
            {
                thread::sleep(Duration::from_millis(100))
            }
            r => return r,
        }
    }
}

/// By session and device, a running run's last read: its next step starts from it (run.rs).
static KEPT: Mutex<Option<HashMap<(String, String), Screen>>> = Mutex::new(None);

/// The session left the device, or it was shut down: its kept read goes with its refs.
pub(super) fn unkeep(me: &str, udid: Option<&str>) {
    if let Some(k) = lock(&KEPT).as_mut() {
        k.retain(|(s, d), _| s != me || udid.is_some_and(|u| u != d));
    }
}

thread_local! {
    /// This thread runs a `brigadier sim run`: only its reads are kept.
    static IN_RUN: Cell<bool> = const { Cell::new(false) };
}

/// A run's steps, each starting from the read before it; none is kept once it ends.
pub(in crate::sim) fn in_run<T>(me: &str, udid: &str, steps: impl FnOnce() -> T) -> T {
    IN_RUN.set(true);
    let done = steps();
    IN_RUN.set(false);
    unkeep(me, Some(udid));
    done
}

/// In a run, each read is kept for the next step.
pub(super) fn keep(me: &str, udid: &str, s: &Screen) {
    if !IN_RUN.get() {
        return;
    }
    lock(&KEPT)
        .get_or_insert_default()
        .insert((me.into(), udid.into()), s.clone());
}

/// The screen before an action: in a run, the step before's last read, else read now.
pub(in crate::sim) fn before(
    data: &Path,
    here: &dyn Fn() -> bool,
    me: &str,
    d: &Device,
    batch: bool,
) -> Result<Screen, String> {
    match kept(me, &d.udid) {
        Some(s) if batch => Ok(s),
        _ => read(data, here, me, d),
    }
}

/// `before` for an input that needs no element (a swipe, a key, a page opened): 5 s at most and no
/// wait for a silent accessibility, else an `unread` screen of the device's own size.
pub(in crate::sim) fn before_any(
    data: &Path,
    here: &dyn Fn() -> bool,
    me: &str,
    d: &Device,
    batch: bool,
) -> Screen {
    if let Some(s) = kept(me, &d.udid).filter(|_| batch) {
        return s;
    }
    // Android with a deadline reads only through a reader already running.
    let by = (!d.android()).then(|| Instant::now() + Duration::from_secs(5));
    let why = match read_if(data, here, me, d, by, &|_| true) {
        Ok(Some(s)) => return s,
        Ok(None) => "It took over 5 s to read.".into(),
        Err(e) => e,
    };
    let shape = &shape::shape(data, &d.udid)["shape"];
    let side = |k: &str| shape[k].as_f64().unwrap_or(0.0);
    let turned = d.android() && droid::rotation(d).is_some_and(|r| r % 2 == 1);
    let size = match turned {
        true => (side("h"), side("w")),
        false => (side("w"), side("h")),
    };
    Screen::unread(size, why)
}

fn kept(me: &str, udid: &str) -> Option<Screen> {
    lock(&KEPT).as_mut()?.remove(&(me.into(), udid.into()))
}

/// The owner had the device: the last read may not be the screen any more.
pub(in crate::sim) fn drop_kept(me: &str, udid: &str) {
    kept(me, udid);
}

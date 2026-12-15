//! The user's own input while the lane has an app in front: their keys, clicks or scrolls would
//! land in it, so their app is given back the moment they come, and a step not yet sent isn't [D28].

#[cfg(not(windows))]
use super::super::act::idle;
#[cfg(windows)]
use super::super::open::own;
#[cfg(not(windows))]
use super::super::open::windows;
use super::super::{Sess, lock, refuse};
use super::{front, in_front, restore};
use serde_json::Value;
#[cfg(windows)]
use serde_json::json;
use std::cell::RefCell;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

/// From when the user's input is their own: none while the driver posts its own, which counts as
/// input too (measured: a mouse move posted at the HID tap reset the HID idle time; one posted at
/// the session tap didn't). On Windows the low-level hooks exclude injected input natively.
type Quiet = Arc<Mutex<Option<Instant>>>;

thread_local! {
    /// This thread's lane's: another chat's lane, let in while a call of this one is paused, has
    /// its own.
    static QUIET: RefCell<Option<(PathBuf, Quiet)>> = const { RefCell::new(None) };
}

/// Key down, modifiers, left, right and other mouse down, scroll: what lands in the app in front.
#[cfg(not(windows))]
const LANDS: [u32; 6] = [10, 12, 1, 3, 25, 22];

/// Seconds since any physical user input, anywhere.
pub(super) fn idle_any(data: &Path, here: &dyn Fn() -> bool) -> f64 {
    #[cfg(not(windows))]
    {
        let _ = (data, here);
        idle(super::super::act::ANY)
    }
    #[cfg(windows)]
    {
        own(data, "idle", json!({}), here)
            .ok()
            .and_then(|v| v["any"].as_f64())
            .unwrap_or(0.0)
    }
}

/// Seconds since the user clicked or touched a modifier (what switches apps).
pub(super) fn idle_switch(data: &Path) -> f64 {
    #[cfg(not(windows))]
    {
        let _ = data;
        idle(super::CLICK).min(idle(super::MODIFIER))
    }
    #[cfg(windows)]
    {
        own(data, "idle", json!({}), &|| true)
            .ok()
            .map(|v| {
                v["click"]
                    .as_f64()
                    .unwrap_or(0.0)
                    .min(v["modifier"].as_f64().unwrap_or(0.0))
            })
            .unwrap_or(0.0)
    }
}

/// The user's frontmost app and window if it isn't `target_pid`.
pub(super) fn user_front(
    data: &Path,
    target_pid: i64,
    here: &dyn Fn() -> bool,
) -> (Option<i64>, Option<Value>) {
    #[cfg(windows)]
    {
        let f = own(data, "front", json!({}), here).ok();
        let user = f
            .as_ref()
            .and_then(|v| v["pid"].as_i64())
            .filter(|p| *p != target_pid);
        let window = user.and_then(|_| {
            f.as_ref()
                .and_then(|v| v["window"].as_u64())
                .filter(|w| *w != 0)
                .map(Value::from)
        });
        (user, window)
    }
    #[cfg(not(windows))]
    {
        let user = front(data, here).filter(|p| *p != target_pid);
        let window =
            user.and_then(|p| Some(windows(data, p, here).ok()?.first()?["window_id"].clone()));
        (user, window)
    }
}

/// `send` with `s`'s app in front, watched: on the user's input, their app `user` is given back
/// whenever `s`'s is in front, till the step ends; and what was said of it then, if they typed.
pub(super) fn sent(
    data: &Path,
    s: &mut Sess,
    user: Option<i64>,
    window: Option<&Value>,
    send: &mut dyn FnMut(&mut Sess) -> Result<String, Value>,
) -> (Result<String, Value>, String) {
    let quiet: Quiet = Arc::new(Mutex::new(Some(Instant::now())));
    QUIET.set(Some((data.to_path_buf(), quiet.clone())));
    let (stop, back) = (AtomicBool::new(false), Mutex::new(None::<bool>));
    let pid = s.pid;
    // Again and again: a raise still under way when they typed brings the app forward after.
    let give = |user: i64| {
        if front(data, &|| true) == Some(pid) {
            *lock(&back) = Some(restore(data, user, window));
        }
    };
    let done = thread::scope(|scope| {
        if let Some(user) = user {
            let (stop, quiet, give) = (&stop, &quiet, &give);
            scope.spawn(move || {
                while !stop.load(Ordering::Relaxed) {
                    let seen = typed(data, quiet);
                    if seen {
                        give(user);
                    }
                    thread::sleep(Duration::from_millis(if seen { 50 } else { 20 }));
                }
            });
        }
        let done = send(s);
        stop.store(true, Ordering::Relaxed);
        done
    });
    QUIET.set(None);
    if !typed(data, &quiet) && lock(&back).is_none() {
        return (done, String::new());
    }
    if let Some(user) = user {
        give(user);
    }
    let came = format!(
        "{} came to the front for it, and the user typed or clicked meanwhile",
        s.app
    );
    let said = match *lock(&back) {
        Some(true) => format!("({came}, so their app was given back at once.)"),
        Some(false) => format!("({came}; their app couldn't be put back: tell the user.)"),
        None => format!("({came}.)"),
    };
    (done, said)
}

/// Keys, clicks or scrolls of the user's since the lane brought the app forward.
fn typed(data: &Path, quiet: &Mutex<Option<Instant>>) -> bool {
    let since = *lock(quiet);
    since.is_some_and(|t| {
        #[cfg(not(windows))]
        {
            let _ = data;
            LANDS.iter().map(|k| idle(*k)).fold(f64::MAX, f64::min) < t.elapsed().as_secs_f64()
        }
        #[cfg(windows)]
        {
            idle_any(data, &|| true) < t.elapsed().as_secs_f64()
        }
    })
}

/// Right before a step goes with its app in front: not sent if the user typed since it came
/// forward, as it'd go where they work; the lane gives their app back.
pub(in super::super) fn untouched(app: &str) -> Result<(), Value> {
    let typed = QUIET.with_borrow(|q| q.as_ref().is_some_and(|(d, q)| typed(d, q)));
    match in_front() && typed {
        true => Err(refuse(&format!(
            "Not sent: the user typed or clicked while {app} was in front for this. Make this same call again in a moment."
        ))),
        false => Ok(()),
    }
}

/// The driver posting with the app in front: its own input isn't the user's.
// shortcut: on macOS, the user's input during the driver's own post isn't told from it; upgrade
// with an event tap in the helper that reads each event's source pid. Windows hooks already
// filter injected input, so the watch stays live there.
pub(in super::super) fn posting<T>(f: impl FnOnce() -> T) -> T {
    #[cfg(windows)]
    {
        f()
    }
    #[cfg(not(windows))]
    {
        let Some((_, quiet)) = QUIET.with_borrow(Clone::clone).filter(|_| in_front()) else {
            return f();
        };
        *lock(&quiet) = None;
        let done = f();
        *lock(&quiet) = Some(Instant::now());
        done
    }
}

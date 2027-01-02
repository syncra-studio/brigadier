//! The devices, listed at most every 10 s: `simctl list` and adb cost 0.2–0.4 s a call.

use crate::sim::simctl::{self, Device};
use crate::sim::{android, lock};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};

/// The last list read, and when: `simctl list` and adb cost 0.2–0.4 s a call.
static KNOWN: Mutex<Option<(Instant, Vec<Device>)>> = Mutex::new(None);

/// The devices as listed in the last 10 s, else read now. One over 5 s old is read again behind
/// it, so a device in use never waits on the list.
pub(in crate::sim) fn known() -> Result<Vec<Device>, String> {
    static READING: AtomicBool = AtomicBool::new(false);
    let known = (lock(&KNOWN).as_ref())
        .filter(|(at, _)| at.elapsed() < Duration::from_secs(10))
        .map(|(at, all)| (at.elapsed(), all.clone()));
    let Some((age, all)) = known else {
        return devices();
    };
    if age > Duration::from_secs(5) && !READING.swap(true, Ordering::SeqCst) {
        thread::spawn(|| {
            let _ = devices();
            READING.store(false, Ordering::SeqCst);
        });
    }
    Ok(all)
}

/// `id`'s device as last listed, at any age, if it was booted then: a capture never waits on the list.
pub(in crate::sim) fn cached(id: &str) -> Option<Device> {
    let all = lock(&KNOWN);
    let all = &all.as_ref()?.1;
    all.iter().find(|d| d.udid == id && d.booted).cloned()
}

pub(in crate::sim) fn forget() {
    *lock(&KNOWN) = None;
}

/// iOS Simulators (on a Mac with Xcode) and Android emulators (with an SDK), iOS first, read now.
pub(in crate::sim) fn devices() -> Result<Vec<Device>, String> {
    Ok(devices_checked()?.0)
}

/// The devices read now, with whether the iOS and the Android lists each read: a device missing
/// from a list that didn't read may still be running.
pub(in crate::sim) fn devices_checked() -> Result<(Vec<Device>, bool, bool), String> {
    let ios = match cfg!(target_os = "macos") {
        true => simctl::devices(),
        false => Ok(vec![]),
    };
    let (android, android_ok) = android::devices_checked();
    let all = match ios {
        Ok(mut all) => {
            all.extend(android);
            (all, true, android_ok)
        }
        Err(e) if android.is_empty() => return Err(e),
        Err(_) => (android, false, android_ok),
    };
    *lock(&KNOWN) = Some((Instant::now(), all.0.clone()));
    Ok(all)
}

/// An iOS Simulator's UDID (a UUID); an AVD's name is anything else.
pub(in crate::sim) fn ios_id(id: &str) -> bool {
    id.len() == 36 && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

/// Whether `id`'s own platform list read, so its absence there means it's gone or down.
pub(in crate::sim) fn listed(id: &str, ios_ok: bool, android_ok: bool) -> bool {
    match ios_id(id) {
        true => ios_ok,
        false => android_ok,
    }
}

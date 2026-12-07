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
pub(super) fn known() -> Result<Vec<Device>, String> {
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

pub(in crate::sim) fn forget() {
    *lock(&KNOWN) = None;
}

/// iOS Simulators (on a Mac with Xcode) and Android emulators (with an SDK), iOS first, read now.
pub(in crate::sim) fn devices() -> Result<Vec<Device>, String> {
    let all = listed()?;
    *lock(&KNOWN) = Some((Instant::now(), all.clone()));
    Ok(all)
}

fn listed() -> Result<Vec<Device>, String> {
    let ios = match cfg!(target_os = "macos") {
        true => simctl::devices(),
        false => Ok(vec![]),
    };
    let android = android::devices();
    match ios {
        Ok(mut all) => {
            all.extend(android);
            Ok(all)
        }
        Err(e) if android.is_empty() => Err(e),
        Err(_) => Ok(android),
    }
}

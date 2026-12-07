//! Who has each device: one session at a time, from its first action until its turn ends, it shuts
//! the device down or it's removed. A chat's lead never holds one: it hands the work to a worker
//! (sim.rs), which takes the device as any session does.

use super::lock;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

/// By device, held through one action's read, send and read back, so parallel calls can't send
/// one's points into the screen another just changed.
static BUSY: Mutex<Option<HashMap<String, Arc<Mutex<()>>>>> = Mutex::new(None);

pub(super) fn one_at_a_time(udid: &str) -> Arc<Mutex<()>> {
    lock(&BUSY)
        .get_or_insert_default()
        .entry(udid.into())
        .or_default()
        .clone()
}

/// Device UDID to the session that holds it.
static HELD: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

/// `udid` is `me`'s now, unless another session holds it: then whom to name.
pub(super) fn take(me: &str, udid: &str) -> Result<(), String> {
    let new = {
        let mut held = lock(&HELD);
        let held = held.get_or_insert_default();
        match held.get(udid) {
            Some(other) if other != me => return Err(other.clone()),
            _ => held.insert(udid.into(), me.into()).is_none(),
        }
    };
    if new {
        super::live::held(udid);
    }
    Ok(())
}

pub(super) fn holder(udid: &str) -> Option<String> {
    lock(&HELD).as_ref()?.get(udid).cloned()
}

/// `me` lets go of `udid`.
pub(super) fn put_down(me: &str, udid: &str) {
    if let Some(held) = lock(&HELD).as_mut() {
        held.retain(|d, s| !(d == udid && s == me));
    }
    super::live::held(udid);
    unread(vec![udid.into()]);
}

/// By session, the devices it read without holding them (a snapshot alone): their readers go too.
static READ: Mutex<Option<HashMap<String, Vec<String>>>> = Mutex::new(None);

pub(super) fn read(me: &str, udid: &str) {
    let mut all = lock(&READ);
    let mine = all.get_or_insert_default().entry(me.into()).or_default();
    if !mine.iter().any(|u| u == udid) {
        mine.push(udid.into());
    }
}

/// Devices an agent is driving or has an open screen reader for.
pub(super) fn in_use() -> HashSet<String> {
    let mut devices: HashSet<_> = lock(&HELD)
        .iter()
        .flat_map(|all| all.keys().cloned())
        .collect();
    devices.extend(
        lock(&READ)
            .iter()
            .flat_map(|all| all.values().flatten().cloned()),
    );
    devices
}

/// `me` lets go of every device it holds.
pub(super) fn release(me: &str) {
    let read = (lock(&READ).as_mut())
        .and_then(|r| r.remove(me))
        .unwrap_or_default();
    let mut gone: Vec<String> = match lock(&HELD).as_mut() {
        Some(held) => {
            let gone = held
                .iter()
                .filter(|(_, s)| *s == me)
                .map(|(d, _)| d.clone())
                .collect();
            held.retain(|_, s| s != me);
            gone
        }
        None => vec![],
    };
    gone.iter().for_each(|udid| super::live::held(udid));
    gone.extend(read.into_iter().filter(|u| holder(u).is_none()));
    unread(gone);
}

/// The hold on these devices ended: an emulator's screen reader goes, and its UiAutomation with it,
/// so the owner's own instrumented tests and `uiautomator` can have it. Not if another session took
/// the device meanwhile.
fn unread(udids: Vec<String>) {
    if udids.is_empty() {
        return;
    }
    std::thread::spawn(move || {
        let all = super::verbs::devices().unwrap_or_default();
        for d in all.iter().filter(|d| udids.contains(&d.udid)) {
            let Some(serial) = d.serial.as_deref().filter(|_| d.android()) else {
                continue;
            };
            let one = super::reader::one_at_a_time(serial);
            let _one = lock(&one);
            if holder(&d.udid).is_none() {
                super::reader::stop(serial);
            }
        }
    });
}

//! How many devices Brigadier keeps up, as starting and stopping them is what loads the Mac: an
//! agent boots at most one per platform and two in all, past which it shares the one up, and a
//! device Brigadier booted shuts down once it has gone unused for `IDLE`. Never one booted outside
//! Brigadier.

use super::simctl::Device;
use super::{control, holder, live, lock, records, verbs};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Unused this long, a device Brigadier booted shuts down.
const IDLE: Duration = Duration::from_secs(25 * 60);

/// One agent's boot is counted and recorded at a time, so two can't both pass the cap.
static CLAIM: Mutex<()> = Mutex::new(());

/// When each device Brigadier booted was last seen used.
static USED: Mutex<Option<HashMap<String, Instant>>> = Mutex::new(None);

/// `udid` is used now: an agent acts on it or a live view of it opens, which can end between two
/// of the minute's looks.
pub(super) fn touch(udid: &str) {
    lock(&USED)
        .get_or_insert_default()
        .insert(udid.to_string(), Instant::now());
}

/// An agent boots `d`: recorded as Brigadier's, unless Brigadier already runs one of its platform
/// or two in all. Those the user started in the Devices panel count; one booted outside doesn't.
pub(super) fn claim(data: &Path, d: &Device) -> Result<(), String> {
    let _one = lock(&CLAIM);
    let mine = records::all_booted(data);
    let all = verbs::devices()?;
    let up: Vec<&Device> = (all.iter())
        .filter(|x| x.udid != d.udid && mine.contains(&x.udid) && records::ours(data, x))
        .collect();
    let kin = up.iter().find(|x| x.android() == d.android());
    if let Some(x) = kin.or(up.get(1)) {
        return Err(format!(
            "Not sent: Brigadier already runs \"{}\", and an agent starts at most one simulator and one emulator, as starting more loads the Mac. Use it: brigadier sim boot --device \"{}\". The user can start more from the Devices panel.",
            x.name, x.udid
        ));
    }
    records::booted(data, &d.udid);
    Ok(())
}

/// Whether anything uses `udid`: an agent's turn or its chat's workers, a live view of it open in
/// the panel, a window or picture in picture, or a recording or route running on it.
fn used(data: &Path, udid: &str) -> bool {
    holder::holder(udid).is_some()
        || holder::active_lease(data, udid).is_some()
        || live::watched(udid)
        || control::recording(udid).is_some()
        || control::routing(udid)
}

/// Each minute: of `all`, those Brigadier booted (`mine`) that have gone unused for `IDLE` shut
/// down.
pub(super) fn idle(data: &Path, all: &[Device], mine: &[String]) {
    lock(&USED)
        .get_or_insert_default()
        .retain(|udid, _| mine.contains(udid));
    for d in all.iter().filter(|d| d.booted && mine.contains(&d.udid)) {
        if used(data, &d.udid) {
            touch(&d.udid);
        }
        let since = *lock(&USED)
            .get_or_insert_default()
            .entry(d.udid.clone())
            .or_insert_with(Instant::now);
        if since.elapsed() < IDLE {
            continue;
        }
        // Checked again under its lock, so no action starts between.
        let busy = holder::one_at_a_time(&d.udid);
        let _one = lock(&busy);
        if used(data, &d.udid) {
            touch(&d.udid);
            continue;
        }
        lock(&USED).get_or_insert_default().remove(&d.udid);
        if let Err(e) = verbs::stop(data, vec![d.udid.clone()], false) {
            eprintln!("brigadier: an idle device didn't shut down: {e}");
        }
    }
}

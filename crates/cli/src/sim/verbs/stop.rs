//! Shutting down the devices Brigadier booted, with their last session or on quit, and the
//! uninstalls deleted sessions owe.

use super::super::{android, emulator, holder, lock, records, simctl};
use super::known::{devices_checked, listed};
use simctl::Device;
use std::path::Path;

/// Each of `names` this feature booted shuts down and leaves its record; one that didn't, or whose
/// platform couldn't be listed, stays in it. One up on a boot it didn't start leaves the record and
/// stays up. `unused`: one a session uses meanwhile stays, checked under its lock so no action
/// starts between. The quit takes no lock: one still booting under it is shut down at once.
pub(in crate::sim) fn stop(data: &Path, names: Vec<String>, unused: bool) -> Result<(), String> {
    if names.is_empty() {
        return Ok(());
    }
    let (all, ios_ok, android_ok) = devices_checked()?;
    let mut failed = Ok(());
    for name in names {
        let busy = holder::one_at_a_time(&name);
        let _one = unused.then(|| lock(&busy));
        if unused && records::in_use(data, &name) {
            continue;
        }
        let found = all.iter().find(|d| d.udid == name);
        if found.is_some_and(|d| (d.booted || d.booting) && !records::ours(data, d)) {
            records::disown(data, &name);
            continue;
        }
        let stopped = match found {
            Some(d) if d.android() && d.booted => {
                emulator::shutdown(d.serial.as_deref().unwrap_or(""))
            }
            Some(d) if d.android() && d.booting => emulator::end_starting(&d.udid),
            Some(d) if !d.android() && (d.booted || d.booting) => simctl::shutdown(&d.udid),
            // Listed and down, or gone from a list that read.
            Some(d) if !d.android() || android_ok => Ok(()),
            Some(_) => Err(format!("{name}: adb couldn't list the running emulators")),
            None if listed(&name, ios_ok, android_ok) => Ok(()),
            None => Err(format!("{name}: its device list couldn't be read")),
        };
        match stopped {
            Ok(()) => {
                records::unbooted(data, &name);
                holder::clear_device(&name);
            }
            Err(e) => failed = failed.and(Err(e)),
        }
    }
    failed
}

/// Takes `app` off `device` if it's up; whether it's gone.
pub(in crate::sim) fn uninstall(d: &Device, app: &str) -> bool {
    match (&d.serial, d.booted) {
        (Some(s), true) => android::uninstall(s, app),
        (None, true) => simctl::run(&["uninstall", &d.udid, app], 60).is_ok(),
        _ => false,
    }
}

/// The apps deleted sessions left, off every device that's up; a device that's gone owes nothing.
pub(in crate::sim) fn owed(data: &Path) {
    if !records::owes(data) {
        return;
    }
    let Ok((all, ios_ok, android_ok)) = devices_checked() else {
        return;
    };
    records::settle_owed(
        data,
        &|device, app| match all.iter().find(|d| d.udid == device) {
            Some(d) => uninstall(d, app),
            None => listed(device, ios_ok, android_ok),
        },
    );
}

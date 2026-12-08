//! Shutting down the devices Brigadier booted, with their last session or on quit.

use super::super::{emulator, holder, lock, records, simctl};
use super::devices;
use std::path::Path;

/// Each of `names` this feature booted shuts down and leaves its record; one that didn't stays in it.
/// `unused`: one a session uses meanwhile stays, checked under its lock so no action starts between.
pub(in crate::sim) fn stop(data: &Path, names: Vec<String>, unused: bool) -> Result<(), String> {
    if names.is_empty() {
        return Ok(());
    }
    let all = devices().unwrap_or_default();
    let mut failed = Ok(());
    for name in names {
        let busy = holder::one_at_a_time(&name);
        let _one = lock(&busy);
        if unused && records::in_use(data, &name) {
            continue;
        }
        let stopped = match all.iter().find(|d| d.udid == name && d.booted) {
            Some(d) if d.android() => emulator::shutdown(d.serial.as_deref().unwrap_or("")),
            Some(d) => simctl::shutdown(&d.udid),
            None => Ok(()),
        };
        match stopped {
            Ok(()) => records::unbooted(data, &name),
            Err(e) => failed = failed.and(Err(e)),
        }
    }
    failed
}

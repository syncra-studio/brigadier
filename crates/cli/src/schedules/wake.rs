//! A Mac can't be woken from sleep without root, so the daemon's keep-awake holds it instead: from
//! an hour before a schedule that's on is due, then through its run, a working session.

use brigadier_frames::log;
use std::fs;
use std::path::Path;
use std::sync::{Mutex, PoisonError};
use std::time::SystemTime;

const AHEAD: u64 = 60 * super::MIN;

/// Whether a schedule that's on is due within the hour, or is due and not yet started. The list is
/// read again only once `schedules.json` changed, as every save replaces it.
pub fn soon(data: &Path) -> bool {
    /// The file's mtime and length when read, and its soonest due time.
    static SOONEST: Mutex<Option<(SystemTime, u64, Option<u64>)>> = Mutex::new(None);
    let stamp = fs::metadata(data.join("schedules.json"))
        .and_then(|m| Ok((m.modified()?, m.len())))
        .unwrap_or((SystemTime::UNIX_EPOCH, 0));
    let mut kept = SOONEST.lock().unwrap_or_else(PoisonError::into_inner);
    let soonest = match *kept {
        Some((at, len, soonest)) if (at, len) == stamp => soonest,
        _ => {
            let Ok(saved) = super::read(data) else {
                return false;
            };
            let on = saved.schedules.iter().filter(|s| s.on && !s.archived);
            let soonest = on.filter_map(|s| s.next).min();
            *kept = Some((stamp.0, stamp.1, soonest));
            soonest
        }
    };
    soonest.is_some_and(|n| n <= log::now_ms() + AHEAD)
}

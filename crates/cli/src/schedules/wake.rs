//! A Mac can't be woken from sleep without root, so the daemon's keep-awake holds it instead: from
//! an hour before a schedule that's on is due, then through its run, a working session.

use brigadier_frames::log;
use std::path::Path;

const AHEAD: u64 = 60 * super::MIN;

/// Whether a schedule that's on is due within the hour, or is due and not yet started.
pub fn soon(data: &Path) -> bool {
    let until = log::now_ms() + AHEAD;
    super::read(data).is_ok_and(|saved| {
        (saved.schedules.iter()).any(|s| s.on && s.next.is_some_and(|n| n <= until))
    })
}

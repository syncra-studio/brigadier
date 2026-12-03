//! When each session's turn last ended: a call begun before it goes no further [D907].

use super::super::lock;
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

/// When each session's turn last ended (ms), in a lock of its own: a call's `here` reads it with
/// the line's held.
static ENDS: LazyLock<Mutex<HashMap<String, u64>>> = LazyLock::new(Mutex::default);

pub(super) fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// `me`'s call, begun now, goes on only while its turn hasn't ended since: a Stop ends it though
/// its CLI outlives the turn (a background shell, an orphan) [D907].
pub(in super::super) fn begun(me: &str) -> impl Fn() -> bool + '_ {
    let at = now_ms();
    move || lock(&ENDS).get(me).is_none_or(|end| *end < at)
}

/// Session `id`'s turn ended at `finished` (ms; 0: now), heard maybe late.
pub(super) fn ended(id: &str, finished: u64) {
    let at = if finished == 0 { now_ms() } else { finished };
    let mut ends = lock(&ENDS);
    let last = ends.entry(id.into()).or_default();
    *last = (*last).max(at);
}

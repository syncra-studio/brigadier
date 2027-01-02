//! When each session's turn last ended: a call begun before it goes no further [D907].

use super::super::lock;
use super::{LINE, Line, MINE};
use brigadier_frames::log::now_ms;
use serde_json::Value;
use std::cell::Cell;
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

/// When each session's turn last ended (ms), in a lock of its own: a call's `here` reads it with
/// the line's held.
static ENDS: LazyLock<Mutex<HashMap<String, u64>>> = LazyLock::new(Mutex::default);

thread_local! {
    /// When this thread's call began: a lone call's time in line counts from it.
    static BEGAN: Cell<Option<Instant>> = const { Cell::new(None) };
}

pub(super) fn began() -> Instant {
    BEGAN.get().unwrap_or_else(Instant::now)
}

/// `me`'s call, begun now, goes on only while its turn hasn't ended since: a Stop ends it though
/// its CLI outlives the turn (a background shell, an orphan) [D907]: its `here` with that. None:
/// no turn runs.
pub(in super::super) fn begun<'a>(
    me: &'a str,
    rows: &dyn Fn() -> Vec<Value>,
    here: &'a dyn Fn() -> bool,
) -> Option<impl Fn() -> bool + 'a> {
    BEGAN.set(Some(Instant::now()));
    let at = now_ms();
    let turn = move || lock(&ENDS).get(me).is_none_or(|end| *end < at);
    runs(me, rows).then_some(move || here() && turn())
}

/// A call of another thread has the computer now.
pub(in crate::computer) fn taken() -> bool {
    lock(&LINE)
        .now
        .as_ref()
        .is_some_and(|n| n.0 != MINE.get().0)
}

/// Whether the user's pause holds this call of `me`'s: never one putting back what it cleared.
pub(super) fn pauses(l: &Line, me: &str) -> bool {
    l.paused.contains(me) && !crate::computer::UNDOING.get()
}

/// Session `id`'s turn ended at `finished` (ms; 0: now), heard maybe late.
pub(super) fn ended(id: &str, finished: u64) {
    let at = if finished == 0 { now_ms() } else { finished };
    let mut ends = lock(&ENDS);
    let last = ends.entry(id.into()).or_default();
    *last = (*last).max(at);
}

/// `me` has a turn running, by its row: a chat with none (stopped, ended) sends nothing, whoever
/// holds its grant [D907]. A turn just begun shows on its row within the daemon's tick: waited for.
fn runs(me: &str, rows: &dyn Fn() -> Vec<Value>) -> bool {
    let start = Instant::now();
    loop {
        let running = rows().iter().any(|r| r["id"] == me && r["running"] == true);
        if running || start.elapsed() >= Duration::from_secs(2) {
            return running;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

#[cfg(test)]
mod tests {
    use super::super::{Doing, LINE, lock, turn_ended};

    /// A session's Stop, a worker's Pause or End among them, pauses its calls before its turn
    /// ends: the step after the one going now waits, so nothing lands after the click.
    #[test]
    fn a_stop_pauses_the_sessions_calls_first() {
        let id = "w-stop-pauses-first";
        lock(&LINE).used.insert(id.into(), (Doing::default(), 1));
        let data = std::env::temp_dir().join(format!("holder-stop-{}", std::process::id()));
        let _ = crate::queue::stop(&data, id, "pause", None);
        let paused = lock(&LINE).paused.contains(id);
        turn_ended(id, 0);
        let _ = std::fs::remove_dir_all(&data);
        assert!(paused);
        assert!(!lock(&LINE).paused.contains(id));
    }
}

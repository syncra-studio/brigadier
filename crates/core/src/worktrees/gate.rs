//! How many worktrees this process makes or fills with build output at once: parallel workers'
//! checkouts and clones queue here, a few at a time, so eight starts don't thrash the disk.

use std::sync::{Condvar, Mutex};

static HELD: Mutex<usize> = Mutex::new(0);
static FREED: Condvar = Condvar::new();

/// One place, held till dropped.
pub struct Gate(());

impl Drop for Gate {
    fn drop(&mut self) {
        let mut held = HELD.lock().unwrap_or_else(|e| e.into_inner());
        *held = held.saturating_sub(1);
        FREED.notify_one();
    }
}

/// Two to three at once, by the machine's cores.
fn most() -> usize {
    let cores = std::thread::available_parallelism().map_or(4, |n| n.get());
    (cores / 4).clamp(2, 3)
}

/// Waits for a place.
pub fn hold() -> Gate {
    let mut held = HELD.lock().unwrap_or_else(|e| e.into_inner());
    while *held >= most() {
        held = FREED.wait(held).unwrap_or_else(|e| e.into_inner());
    }
    *held += 1;
    Gate(())
}

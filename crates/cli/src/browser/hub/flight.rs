//! The agents' browser calls under way, and closing an agent only while none of its is.

use super::{HUB, lock};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Mutex;

/// Calls under way, by agent, and the sessions whose agent is being closed, which start none.
type Flight = (BTreeMap<String, usize>, BTreeSet<String>);
static FLIGHT: Mutex<Flight> = Mutex::new((BTreeMap::new(), BTreeSet::new()));

/// One call of an agent's under way, till dropped.
pub(super) struct Flying(String);

impl Flying {
    pub(super) fn start(me: &str) -> Option<Flying> {
        let mut f = lock(&FLIGHT);
        if f.1.contains(me) {
            return None;
        }
        *f.0.entry(me.to_string()).or_default() += 1;
        Some(Flying(me.to_string()))
    }
}

impl Drop for Flying {
    fn drop(&mut self) {
        let mut f = lock(&FLIGHT);
        if let Some(n) = f.0.get_mut(&self.0) {
            *n -= 1;
            if *n == 0 {
                f.0.remove(&self.0);
            }
        }
    }
}

/// Runs `close` unless session `me` works in the browser: a call of its under way, answered or
/// not, or its turn's tabs not yet let go. None of its calls starts meanwhile. None: it works.
pub fn unless_acting<T>(me: &str, close: impl FnOnce() -> T) -> Option<T> {
    {
        let mut f = lock(&FLIGHT);
        if f.0.contains_key(me) || lock(&HUB.owners).contains_key(me) {
            return None;
        }
        f.1.insert(me.to_string());
    }
    let out = close();
    lock(&FLIGHT).1.remove(me);
    Some(out)
}

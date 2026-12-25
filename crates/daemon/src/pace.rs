//! How often what only a person sees is read again: less while every window is hidden, and somewhat
//! less on battery. A window says how it is with its subscribe, and again as that changes with
//! `{"id", "op": "pace", "hidden", "battery"}`. A phone says nothing, so it counts as someone
//! looking. What an agent waits on never asks here.

use super::{State, prs};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;

/// How one connection's window is, as it last said.
#[derive(Default)]
pub(super) struct Window {
    hidden: AtomicBool,
    battery: AtomicBool,
}

impl Window {
    pub(super) fn says(&self, req: &Value) {
        self.hidden.store(req["hidden"] == true, Ordering::SeqCst);
        self.battery.store(req["battery"] == true, Ordering::SeqCst);
    }

    pub(super) fn changed(&self, re: Value, req: &Value, out: &Sender<String>) {
        self.says(req);
        // What is overdue for a window shown again is read now.
        prs::poke();
        brigadier::queue::wake::now();
        let _ = out.send(json!({"re": re, "ok": true}).to_string());
    }

    pub(super) fn hidden(&self) -> bool {
        self.hidden.load(Ordering::SeqCst)
    }
}

/// Slowest first.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Pace {
    /// No window or phone is connected.
    Closed,
    /// Every window is hidden, and no phone is connected.
    Hidden,
    Battery,
    Full,
}

impl State {
    pub(super) fn pace(&self) -> Pace {
        let windows = || self.subs.values().map(|sub| &sub.window);
        if self.subs.is_empty() {
            Pace::Closed
        } else if windows().all(|w| w.hidden()) {
            Pace::Hidden
        } else if windows().any(|w| w.battery.load(Ordering::SeqCst)) {
            Pace::Battery
        } else {
            Pace::Full
        }
    }
}

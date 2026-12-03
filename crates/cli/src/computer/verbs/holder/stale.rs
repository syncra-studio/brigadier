//! Whose numbers went stale: another chat acted in their app since their read [D907].

use super::super::{Sess, Words, refuse};
use super::{LINE, lock, words};
use serde_json::Value;
use std::cell::Cell;

thread_local! {
    /// This run's steps let one that sends input go ahead: it acted, though its last step failed.
    static SENT: Cell<bool> = const { Cell::new(false) };
}

/// Before a run's step: what its steps before sent counts now, before a Pause lends the
/// computer to another chat whose numbers it made stale.
pub(super) fn sending(me: &str, pid: i64) {
    if SENT.get() && pid != 0 {
        let mut l = lock(&LINE);
        l.count += 1;
        let at = l.count;
        l.acted.insert((me.into(), pid), at);
    }
}

/// A run's step went ahead, sending input if `acts`.
pub(super) fn step(acts: bool) {
    SENT.set(SENT.get() || acts);
}

pub(super) fn step_reset() {
    SENT.set(false);
}

/// After `me`'s call on the app with `pid`: its numbers are fresh, and another session's go stale
/// once it acted there [D907].
pub(in super::super) fn after(me: &str, w: &Words, pid: i64, done: &Result<String, Value>) {
    // shortcut: an error is taken as input sent by its words; upgrade once outcomes carry a field.
    let said = done.as_ref().err().and_then(|e| e["error"].as_str());
    let said = said.map(str::to_lowercase);
    let sent = said
        .is_none_or(|e| e.contains("unknown") || (e.contains("sent") && !e.contains("not sent")));
    if pid == 0 || !sent {
        return;
    }
    let mut l = lock(&LINE);
    l.count += 1;
    let at = l.count;
    // A run acted when a step that sends input went ahead, not by its words.
    let acted = match w.verb {
        "run" => SENT.get(),
        _ => words::acts(w),
    };
    if acted {
        l.acted.insert((me.into(), pid), at);
    }
    // A screenshot, the app list or a run gives no numbers: they stay as stale as they were.
    if !["apps", "screenshot", "run"].contains(&w.verb) {
        l.seen.insert((me.into(), pid), at);
    }
}

/// Refused when another session acted in `s`'s app since `me` last read it: its numbers are stale.
pub(in super::super) fn fresh(me: &str, s: &Sess, w: &Words) -> Result<(), Value> {
    // A name is found afresh in the window; only a number means the caller's last read.
    let numbered = ["click", "type", "scroll", "drag"].contains(&w.verb)
        && w.rest.first().is_some_and(|n| n.parse::<usize>().is_ok());
    if !numbered || w.values.contains_key("--at") || s.pid == 0 {
        return Ok(());
    }
    match stale(me, s.pid) {
        true => Err(refuse(&format!(
            "Not sent: another chat acted in {} since your last read, so your numbers may point elsewhere now: read it again.",
            s.app
        ))),
        false => Ok(()),
    }
}

/// Another session acted in the app with `pid` since `me` last read it.
pub(in super::super) fn stale(me: &str, pid: i64) -> bool {
    let l = lock(&LINE);
    let seen = l.seen.get(&(me.to_string(), pid)).copied().unwrap_or(0);
    (l.acted.iter()).any(|((who, p), at)| *p == pid && who != me && *at > seen)
}

#[cfg(test)]
mod tests {
    use super::super::super::Words;
    use super::{LINE, after, lock, stale};
    use std::collections::{HashMap, HashSet};

    fn w<'a>(verb: &'a str, rest: &[&'a str]) -> Words<'a> {
        Words {
            verb,
            rest: rest.to_vec(),
            values: HashMap::new(),
            flags: HashSet::new(),
        }
    }

    #[test]
    fn a_run_makes_no_number_fresh_and_each_chat_keeps_its_act() {
        let pid = 990_001;
        after("b", &w("read", &[]), pid, &Ok(String::new()));
        after("a", &w("click", &["3"]), pid, &Ok(String::new()));
        assert!(stale("b", pid));
        // B's run reads, but shows no numbers: its old ones stay stale.
        after("b", &w("run", &[]), pid, &Ok(String::new()));
        assert!(stale("b", pid));
        // B acting by name after A doesn't hide A's act from B, nor from C.
        after("c", &w("read", &[]), pid, &Ok(String::new()));
        after("a", &w("click", &["3"]), pid, &Ok(String::new()));
        after("b", &w("click", &["Go"]), pid, &Ok(String::new()));
        assert!(stale("c", pid));
        after("b", &w("read", &[]), pid, &Ok(String::new()));
        assert!(!stale("b", pid) && stale("a", pid));
        let mut l = lock(&LINE);
        l.acted.retain(|(_, p), _| *p != pid);
    }
}

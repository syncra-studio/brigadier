//! Mid-turn steers, each answered by its command id only once agy reads it: at the next model step
//! after it went (the step running then and that step's calls done first), or when its own prompt
//! settles. One agy refuses is refused alone; Stop refuses the unread, so none leaks into a later
//! prompt; a turn that ends cleanly with some unread carries them on as a prompt of their own.

use super::{State, emit, question, reply};
use serde_json::{Value, json};

pub(super) struct Steer {
    cid: String,
    blocks: Vec<Value>,
    /// Written to agy: its prompt is pending.
    sent: bool,
    /// Sent while a model step ran: that step ends before agy reads it.
    after_step: bool,
}

/// A steer into the running turn: held while agy waits on the user or a waiter clears, else sent.
pub(super) fn steer(st: &mut State, cid: String, blocks: Vec<Value>) {
    st.steers.push(Steer {
        cid,
        blocks,
        sent: false,
        after_step: false,
    });
    if !question::holds(st) {
        question::send(st, vec![], String::new(), true);
    }
}

/// The unsent steers' blocks for the prompt that takes them, and their ids, marked sent.
pub(super) fn take(st: &mut State) -> (Vec<Value>, Vec<String>) {
    let open = st.step_open;
    let (mut blocks, mut cids) = (vec![], vec![]);
    for s in st.steers.iter_mut().filter(|s| !s.sent) {
        (s.sent, s.after_step) = (true, open);
        blocks.extend(s.blocks.iter().cloned());
        cids.push(s.cid.clone());
    }
    (blocks, cids)
}

pub(super) fn unsent(st: &State) -> bool {
    st.steers.iter().any(|s| !s.sent)
}

/// Unsent again: agy refused their prompt while its waiter cleared, and it goes again.
pub(super) fn again(st: &mut State, cids: &[String]) {
    for s in st.steers.iter_mut().filter(|s| cids.contains(&s.cid)) {
        s.sent = false;
    }
}

/// Read, or refused with agy's reason: that steer alone, never the turn.
pub(super) fn settled(st: &mut State, cids: &[String], err: Option<&str>) {
    st.steers.retain(|s| {
        let done = cids.contains(&s.cid);
        if done {
            reply(&s.cid, err.map(String::from), None);
        }
        !done
    });
}

/// Model output: a step began, so what went before it, with no step left to end, is read.
pub(super) fn output(st: &mut State) {
    read(st);
    st.step_open = true;
}

/// Tool call: a step without text/thought may begin here, or this call may follow `usage_update`
/// from the step that just closed, so check unread steers without re-opening a model step.
pub(super) fn tool(st: &mut State) {
    read(st);
}

/// A model step's usage report: it ended. One sent with no step running is read; one sent
/// during it waits for the next.
pub(super) fn step_end(st: &mut State) {
    read(st);
    for s in st.steers.iter_mut().filter(|s| s.sent) {
        s.after_step = false;
    }
    st.step_open = false;
}

fn read(st: &mut State) {
    // The calls the last step asked for run first; background ones outlive it.
    let calls =
        (st.running.iter()).any(|id| !st.open_bg.contains(id) && !st.schedules.contains(id));
    if calls {
        return;
    }
    let cids: Vec<String> = (st.steers.iter())
        .filter(|s| s.sent && !s.after_step)
        .map(|s| s.cid.clone())
        .collect();
    settled(st, &cids, None);
}

/// Stop: none unread goes on to a later prompt; each is answered, so none hangs.
pub(super) fn cancel(st: &mut State) {
    refuse(st, "Stopped before Antigravity read it.");
}

fn refuse(st: &mut State, why: &str) {
    for s in st.steers.drain(..) {
        reply(&s.cid, Some(why.into()), None);
    }
}

/// Before the turn's end is said: with a switch picked, its unread go back to wait for that.
pub(super) fn yielded(st: &mut State) {
    if !st.steers.is_empty() && crate::send::setup::switching(&st.session_dir) {
        refuse(st, "Antigravity didn't read it before the switch.");
    }
}

/// The turn ended with steers unread: cleanly, they go on now as a turn's prompt; failed, they're
/// refused back to the queue.
pub(super) fn carry(st: &mut State, clean: bool) {
    if !clean {
        refuse(st, "The turn ended before Antigravity read it.");
    }
    if st.stopped || st.steers.is_empty() {
        return;
    }
    st.in_turn = true;
    st.seen_tools.clear();
    emit("brigadier.turn_start", json!({}));
    let steers = std::mem::take(&mut st.steers);
    let blocks = steers
        .iter()
        .flat_map(|s| s.blocks.iter().cloned())
        .collect();
    let sent = question::send(st, blocks, String::new(), false);
    let err = (!sent).then(|| "Antigravity stopped taking requests".to_string());
    for s in steers {
        reply(&s.cid, err.clone(), None);
    }
}

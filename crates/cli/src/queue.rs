//! The follow-up queue [D183, D188]: messages that wait for the running turn, kept in the session
//! folder (`queue.json`, under `queue.lock`), sent one at a time by the daemon once the session is
//! between turns, paused by Stop until Resume [D40, D71, D109, D159]. Each message goes under its
//! own id as its command id, so the log proves whether it went and nothing is sent twice [D54].

use crate::{arg, control, flag, index, owner};
use brigadier_core as core;
use brigadier_core::fold::{self, Owner};
use brigadier_frames::{procs, take_lock};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io;
use std::path::Path;
use std::thread;

mod add;
mod cut;
mod drain;
mod inbox;
mod peer;
pub(crate) mod push;
mod step;
mod stop;
mod to;
pub mod wake;

pub use add::claim;
use add::restore;
pub use cut::{goes_on, off as cut_off, recover};
pub use drain::{drain, takes, will_go};
pub use peer::{UNSURE, add_peer, pending, waits_for};
pub(crate) use peer::{answers, own, stopped_at};
pub(crate) use push::{LATE, late};
use push::{gone, passing};
pub use step::{later, settle, step};
pub use stop::{started, stop, stopping};
pub use to::held as give_held;
pub use wake::{drop_rewound, running};

#[derive(Serialize, Deserialize, Default, PartialEq)]
struct Queue {
    paused: bool,
    /// A Stop is under way: whatever is added meanwhile waits for Resume.
    #[serde(default)]
    stopping: bool,
    /// Stops so far: a push being retried ends at one, though a Resume came after it.
    #[serde(default, skip_serializing_if = "is_zero")]
    stops: u64,
    items: Vec<Item>,
    /// The user's `!` commands running now that their messages wait for, till one ends or is sent to
    /// the background.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    running: Vec<String>,
    /// A message pulled back to edit, kept here until it is put back or sent: the drain skips it.
    #[serde(default)]
    editing: Option<Editing>,
    /// Edited messages sent from the field, by queued id and the send's command id (`claim`), the last few.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    claims: Vec<(String, String)>,
}

#[derive(Serialize, Deserialize, Default, Clone, PartialEq)]
struct Item {
    id: String,
    text: String,
    /// The composer's draft it was queued as, its files already in the session's folder [D127].
    #[serde(default, skip_serializing_if = "Value::is_null")]
    parts: Value,
    at: u64,
    /// Why the drain couldn't send it: it stays first, and the queue waits on it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    /// Another session's message, `peer:<id>` [D2034]: never the user's. None is the user's own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    origin: Option<String>,
    /// The user's message for this worker of the session's (the To chip), held while it works.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    to: Option<String>,
    /// The user's `!` command: `wait` till its turn to run, `ended` as its report to the agent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    shell: Option<String>,
    /// When a step's end handed it to the agent [D49]: no longer the user's to edit, move or
    /// delete, it leaves on the agent's receipt, or goes back to waiting once [D75 T2].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    handed: Option<u64>,
    /// Handed into its agent's own inbox, still the user's to change there (`inbox`) [D65 Q19].
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    inbox: bool,
    /// How often it went back to waiting: the log takes each command id once, so it goes again
    /// under a new one.
    #[serde(default, skip_serializing_if = "is_zero")]
    sends: u64,
    /// One of the agent's own commands picked mid-turn: it runs when this turn ends [D60].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    command: Option<String>,
    /// The failed message it sends again, after its pick's hand-off went first [D492, D219].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    retry_of: Option<String>,
    /// The user edited and put this message back: Brigadier's own undo never takes it away.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    edited: bool,
}

impl Item {
    /// Whether it goes to this session as the user's own: not another session's, not a worker's.
    fn own(&self) -> bool {
        self.to.is_none() && self.origin.is_none()
    }
}

#[derive(Serialize, Deserialize, Default, Clone, PartialEq)]
struct Editing {
    id: String,
    text: String,
    #[serde(default, skip_serializing_if = "Value::is_null")]
    parts: Value,
    slot: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    origin: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    to: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    shell: Option<String>,
    /// The messages ahead of it when it was pulled: it goes back after the last of them still queued, though one before
    /// it left meanwhile.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    ahead: Vec<String>,
    /// Its `Item::sends`: put back, it keeps the command ids it already went under.
    #[serde(default, skip_serializing_if = "is_zero")]
    sends: u64,
    /// Its `Item::retry_of`, kept through the edit.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    retry_of: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    edited: bool,
}

impl Editing {
    /// Where it goes back.
    fn place(&self, q: &Queue) -> usize {
        if self.ahead.is_empty() {
            return self.slot.min(q.items.len());
        }
        let last = q.items.iter().rposition(|i| self.ahead.contains(&i.id));
        last.map_or(0, |at| at + 1)
    }
}

impl Queue {
    /// Whether its item `at` may go to this session now: the one rule of the drain and a worker's
    /// result. While a command runs the user's messages wait, and the commands behind it; a
    /// command's report and another session's message don't. While workers or subagents hold its
    /// block open, the user's messages go at once between turns, as the next turn in that block
    /// (D79); `held` is when its agent last dealt with a worker's result: a command goes once that
    /// turn ended or it is first. Mid-turn, only the user's Steer puts one in [D14].
    fn goes(&self, at: usize, held: Option<u64>) -> bool {
        let i = &self.items[at];
        let open = held.is_none_or(|ended| {
            let first = || self.items.iter().position(Item::own) == Some(at);
            i.shell.is_none() || i.at < ended || first()
        });
        i.to.is_none()
            && i.handed.is_none()
            && (i.origin.is_some()
                || i.shell.as_deref() == Some("ended")
                || (self.running.is_empty() && open))
    }
}

/// The first message waiting in session `dir`'s queue, if any.
pub(crate) fn first(dir: &Path) -> Option<String> {
    read(dir).ok()?.items.into_iter().next().map(|i| i.text)
}

fn read(dir: &Path) -> io::Result<Queue> {
    match fs::read(dir.join("queue.json")) {
        Ok(bytes) => {
            let mut q: Queue = serde_json::from_slice(&bytes)?;
            // An answer to an old chat's widget goes as a plain message, by the words it carries.
            let parts = q.items.iter_mut().map(|i| &mut i.parts);
            let parts = parts.chain(q.editing.iter_mut().map(|e| &mut e.parts));
            (parts.filter_map(Value::as_object_mut)).for_each(|p| drop(p.remove("a2ui")));
            Ok(q)
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Queue::default()),
        Err(e) => Err(e),
    }
}

/// The queued answer to the drawing `target`, by its command id, that may still go.
pub(crate) fn answering(dir: &Path, target: &str) -> io::Result<Option<String>> {
    let mut answers = read(dir)?.items.into_iter().filter(|i| {
        i.error.is_none() && core::answer::target(&i.parts).is_some_and(|t| t == target)
    });
    Ok(answers.next().map(|i| i.id))
}

fn is_zero(n: &u64) -> bool {
    *n == 0
}

/// Changes the queue under its lock; a change is written as a new file renamed into place.
fn change<T>(dir: &Path, f: impl FnOnce(&mut Queue) -> io::Result<T>) -> io::Result<T> {
    let _lock = hold(dir)?.0;
    locked(dir, f)
}

/// Holds the queue still until the guard drops, and says whether anything waits or is being edited.
pub fn hold(dir: &Path) -> io::Result<(fs::File, bool)> {
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join("queue.lock"))?;
    lock.lock()?;
    Ok((lock, mine(&read(dir)?)))
}

/// Whether the user's own messages wait or one is being edited: a message for a worker never goes here.
fn mine(q: &Queue) -> bool {
    q.items.iter().any(|i| i.to.is_none()) || q.editing.as_ref().is_some_and(|e| e.to.is_none())
}

/// Whether what waits stays put: Stop paused the queue and none of its messages is being edited. A rewind may go
/// ahead of it then, the messages staying queued [D384].
pub fn held_still(dir: &Path) -> io::Result<bool> {
    let q = read(dir)?;
    Ok(q.paused && q.editing.as_ref().is_none_or(|e| e.to.is_some()))
}

/// The same, for a caller that holds the lock.
fn locked<T>(dir: &Path, f: impl FnOnce(&mut Queue) -> io::Result<T>) -> io::Result<T> {
    let (was, mut q) = (read(dir)?, read(dir)?);
    let out = f(&mut q)?;
    // One being edited still waits for Resume once it's put back.
    if q.items.is_empty() && q.editing.is_none() && !q.stopping {
        q.paused = false;
    }
    if q != was {
        wake::write(dir, &q)?;
    }
    Ok(out)
}

/// Takes message `qid` out, waiting or being edited, in the lock a drain sends under, so never one
/// midway (attach/book/ops.rs); whether it was there.
pub(crate) fn pull(dir: &Path, qid: &str) -> io::Result<bool> {
    change(dir, |q| {
        let was = q.items.len();
        q.items.retain(|i| i.id != qid);
        let editing = q.editing.as_ref().is_some_and(|e| e.id == qid);
        if editing {
            q.editing = None;
        }
        Ok(editing || q.items.len() != was)
    })
}

/// What a row shows: the queue, or null when nothing waits, runs or is being edited.
pub fn row(dir: &Path) -> Value {
    match read(dir) {
        Ok(q) if !q.items.is_empty() || !q.running.is_empty() || q.editing.is_some() => {
            json!(q)
        }
        _ => Value::Null,
    }
}

fn missing(what: &str) -> io::Error {
    io::Error::other(format!("no queued message {what}"))
}

/// `queue <id> add <text> --qid Q [--at N] [--to W | --shell] [--edited] | move <qid> <to> [<before qid>] | remove <qid> | edit <qid> |
/// restore | steer <qid> [--stops N] | resume | background <command id>`. Each answers the folder's time after
/// its write, which the row reaches once it shows the change [D30].
pub fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    let id = arg(args, 1)?;
    core::load(data, id)?;
    let dir = core::session_dir(data, id);
    let qid = || arg(args, 3).map(String::from);
    match arg(args, 2)? {
        "add" => {
            if let Some(reply) = add::add(data, id, &dir, args)? {
                return Ok(reply);
            }
        }
        "move" => {
            let (qid, to) = (qid()?, arg(args, 4)?);
            let to: usize = to.parse().map_err(|_| io::Error::other(crate::USAGE))?;
            // The row it was dropped before, where the client names one: its place holds though the
            // drain took the queue's first meanwhile, which an index alone would miss by one.
            let before = args.get(5);
            let there = change(&dir, |q| {
                step::mine(q, &qid)?;
                inbox::fixed(q, &qid)?;
                let Some(from) = q.items.iter().position(|i| i.id == qid) else {
                    return Ok(false);
                };
                let item = q.items.remove(from);
                let named = before.and_then(|b| q.items.iter().position(|i| i.id == *b));
                let to = named.unwrap_or(to).clamp(inbox::floor(q), q.items.len());
                q.items.insert(to, item);
                Ok(true)
            })?;
            if !there {
                return Ok(gone(&qid));
            }
        }
        "remove" => {
            if let Some(reply) =
                add::remove(data, id, &dir, &qid()?, crate::has(args, "--untouched"))?
            {
                return Ok(reply);
            }
        }
        // Answers the slot it's taken from, which a send of the one before may have moved.
        "edit" => {
            let qid = qid()?;
            let slot = change(&dir, |q| {
                step::mine(q, &qid)?;
                inbox::editable(q, &qid)?;
                let native = inbox::cancel(data, id, q, &qid)?;
                if native == Some(false) {
                    return Ok(None);
                }
                // The turn's end sent it first: nothing is pulled, and what's being edited stays.
                let held = q.editing.as_ref().is_some_and(|e| e.id == qid);
                if !held && !q.items.iter().any(|i| i.id == qid) {
                    return Ok(None);
                }
                restore(q);
                let ended = |i: &Item| i.shell.as_deref() == Some("ended");
                let slot = (q.items.iter().position(|i| i.id == qid && !ended(i)))
                    .ok_or_else(|| missing(&qid))?;
                let item = q.items.remove(slot);
                // Sent again, it goes in after what still waits in its agent's inbox.
                let after = q.items.iter().rposition(|i| i.inbox).map(|n| n + 1);
                let slot = slot.max(after.filter(|_| native == Some(true)).unwrap_or(0));
                q.editing = Some(Editing {
                    id: item.id,
                    text: item.text,
                    parts: item.parts,
                    slot,
                    origin: item.origin,
                    to: item.to,
                    shell: item.shell,
                    ahead: q.items[..slot].iter().map(|i| i.id.clone()).collect(),
                    sends: item.sends,
                    retry_of: item.retry_of,
                    edited: item.edited,
                });
                Ok(Some(slot))
            })?;
            let reply = slot.map(|n| json!({"ok": true, "at": index::touched(&dir), "slot": n}));
            return Ok(reply.unwrap_or_else(|| gone(&qid)));
        }
        "restore" => change(&dir, |q| {
            restore(q);
            Ok(())
        })?,
        // Into the running turn under its queued id: gone from the queue once the log has it.
        "steer" => {
            if let Some(reply) = push::steer(data, id, &dir, &qid()?, args)? {
                return Ok(reply);
            }
        }
        // What waits goes on though the command runs.
        "background" => {
            let cmd = qid()?;
            change(&dir, |q| {
                q.running.retain(|c| *c != cmd);
                Ok(())
            })?;
        }
        // A stopped turn carries on first, under the queue's lock and before it unpauses, so nothing
        // queued can go ahead of it; refused, the queue stays paused and says why [D237, D373].
        "resume" => {
            if crate::workers::link(data, id).is_some_and(|l| l.paused) {
                return Err(io::Error::other("It's paused: resume it from its parent."));
            }
            let _lock = cut::hold_all(data, id)?;
            let refused = locked(&dir, |q| {
                let (f, state) = cut::now(data, id)?;
                if fold::resumable(&f, &state) || cut::resumes(&dir, &f, &state, q) {
                    let reply = recover(data, id, true)?;
                    let went = matches!(
                        reply["result"].as_str(),
                        Some("delivered" | "logged" | "sent")
                    );
                    if reply["ok"] != true && !went {
                        if let Some(first) = q.items.iter_mut().find(|i| i.to.is_none()) {
                            let why = reply["message"].as_str().or(reply["error"].as_str());
                            first.error = Some(why.unwrap_or("refused").into());
                        }
                        return Ok(Some(reply));
                    }
                }
                go_on(q);
                Ok(None)
            })?;
            if let Some(reply) = refused {
                return Ok(reply);
            }
        }
        _ => return Err(io::Error::other(crate::USAGE)),
    }
    Ok(json!({"ok": true, "at": index::touched(&dir)}))
}

/// A `!` command ended: its report waits for the agent ahead of what waits already but other
/// reports, under its own id, so it goes once [D54]. One begun before the user's Stop waits for
/// Resume, as a worker's result does [D95].
pub fn ended(data: &Path, id: &str, cmd: &str, kept: &Value) -> io::Result<()> {
    let dir = core::session_dir(data, id);
    change(&dir, |q| {
        q.running.retain(|c| c != cmd);
        q.items
            .retain(|i| i.id != cmd || i.shell.as_deref() == Some("ended"));
        if q.items.iter().any(|i| i.id == cmd) || went(&dir, &Value::Null, cmd) {
            return Ok(());
        }
        let text = kept["report"].as_str().unwrap_or_default().to_string();
        let shell = Some("ended".to_string());
        let item = Item {
            id: cmd.into(),
            parts: json!({"parts": [text], "attachmentIds": [], "shell": kept["line"]}),
            text,
            at: brigadier_frames::log::now_ms(),
            shell: shell.clone(),
            ..Item::default()
        };
        let slot = q.items.iter().take_while(|i| i.shell == shell).count();
        q.items.insert(slot, item);
        let (f, state) = cut::now(data, id)?;
        let halted = (f.last.as_ref().filter(|_| fold::resumable(&f, &state))).is_some_and(|l| {
            matches!(l["reason"].as_str(), Some("user" | "pause" | "lead"))
                && kept["from"].as_u64().unwrap_or(u64::MAX) < l["ts"].as_u64().unwrap_or(0)
        });
        q.paused |= q.stopping || halted;
        Ok(())
    })
}

/// Lets a paused queue go without carrying its stopped turn on: a worker's Resume, whose
/// "Continue where you stopped." is that turn's one carry-on, as the old app's [D3049].
pub fn release(dir: &Path) -> io::Result<()> {
    change(dir, |q| {
        go_on(q);
        Ok(())
    })
}

fn go_on(q: &mut Queue) {
    (q.paused, q.stopping) = (false, false);
    if let Some(first) = q.items.iter_mut().find(|i| i.to.is_none()) {
        first.error = None;
    }
}

/// Whether a message reached the log under `cid`: delivered, logged though not proven delivered
/// (the log's to settle from here), written to an agent whose reply is still to come, or found there.
fn went(dir: &Path, reply: &Value, cid: &str) -> bool {
    matches!(
        reply["result"].as_str(),
        Some("delivered" | "logged" | "sent")
    ) || core::fold(dir, true).is_ok_and(|f| f.fold.cids.contains_key(cid))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn queue(ids: &[&str]) -> Queue {
        let item = |id: &&str| Item {
            id: id.to_string(),
            ..Item::default()
        };
        Queue {
            items: ids.iter().map(item).collect(),
            ..Queue::default()
        }
    }

    #[test]
    fn an_edit_goes_back_after_what_was_ahead_of_it() {
        let edit = |slot, ahead: &[&str]| Editing {
            slot,
            ahead: ahead.iter().map(|a| a.to_string()).collect(),
            ..Editing::default()
        };
        // [A,B,C], B pulled: A left meanwhile, D came after.
        assert_eq!(edit(1, &["A"]).place(&queue(&["C", "D"])), 0);
        assert_eq!(edit(1, &["A"]).place(&queue(&["A", "C", "D"])), 1);
        // The first one, or a file from before `ahead`: its slot.
        assert_eq!(edit(0, &[]).place(&queue(&["C"])), 0);
        assert_eq!(edit(5, &[]).place(&queue(&["C"])), 1);
    }
}

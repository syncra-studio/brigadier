//! A Claude step's end: what waits in the strip is handed over then, each under its row's id with
//! `priority:"next"`, so it goes in at the very next step and stays editable till then [D34, D49].
//! A row moves only forward, waiting, handed, taken in; one its agent didn't take goes back to
//! waiting once, in its place [D75 T2].

use super::*;
use brigadier_core::adapters::uuid_of;
use brigadier_frames::log::{self, Reader};
use std::collections::BTreeSet;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// How long the hook holds Claude for its acknowledgement, at most [D49].
const ACK: Duration = Duration::from_secs(3);
/// A hand-over the log never had by then failed on its way: the row waits again.
const LOST_MS: u64 = 10_000;

/// `hook step`: hands what waits over and holds Claude till it says it has it. A hand-over that
/// fails leaves the row waiting, so it goes as the next turn: one step late, never lost [D49].
pub fn step(dir: &Path) -> io::Result<()> {
    hand(dir, "next")
}

/// What waits, handed over with `priority`: `next` at Claude's step's end, `queue` into an
/// agent's own inbox for its turn's end, at once [D65 Q19].
pub(super) fn hand(dir: &Path, priority: &str) -> io::Result<()> {
    let (Some(id), Some(data)) = (
        dir.file_name().and_then(|n| n.to_str()),
        dir.parent().and_then(Path::parent),
    ) else {
        return Ok(());
    };
    if read(dir)?.ready(priority).is_empty() {
        return Ok(());
    }
    let spec = core::load(data, id)?;
    if picks_next(&spec) {
        return Ok(());
    }
    let now = log::now_ms();
    // One lock from the claim to the last send, so no other batch passes this one; each claim is
    // kept on disk before it's sent: an Edit or Delete after this is refused.
    let lock = hold(dir)?.0;
    let rows: Vec<Item> = locked(dir, |q| {
        Ok((q.ready(priority).into_iter())
            .map(|at| {
                q.items[at].handed = Some(now);
                q.items[at].clone()
            })
            .collect())
    })?;
    if rows.is_empty() {
        return Ok(());
    }
    let path = dir.join("log");
    let from = fs::metadata(&path).map_or(0, |m| m.len());
    let mut sent = vec![];
    for (at, item) in rows.iter().enumerate() {
        let cid = item.cid();
        let (text, parts) = (&item.text, &item.parts);
        let on = locked(dir, |q| {
            let reply = match core::message::take(data, dir, parts, None) {
                Ok(_) => {
                    crate::control::steer_turn(data, &spec, text, parts, &cid, "user", priority)
                }
                Err(e) => Ok(json!({"ok": false, "error": e.to_string()})),
            };
            match reply {
                Ok(r) if r["ok"] == true => {
                    sent.push(uuid_of(&cid));
                    // In its inbox now, its id known there: the user's to change till it's taken
                    // in. Till then it's only handed, so an Edit or Delete can't miss it.
                    if let Some(i) = q.items.iter_mut().find(|i| i.id == item.id) {
                        i.inbox |= priority == "queue";
                    }
                }
                Ok(r) if r["error"] == "widget_action" => {
                    if let Some(i) = q.items.iter_mut().find(|i| i.id == item.id) {
                        i.handed = None;
                        i.error = r["message"].as_str().map(String::from);
                    }
                }
                // What came after it waits behind it.
                Ok(_) => {
                    back(q, &item.id);
                    for i in &mut q.items {
                        if rows[at + 1..].iter().any(|r| r.id == i.id) {
                            i.handed = None;
                        }
                    }
                    return Ok(false);
                }
                // No answer: it may be logged. The log's receipts settle it (`settle`), never a resend.
                Err(_) => {}
            }
            Ok(true)
        })?;
        if !on {
            break;
        }
    }
    drop(lock);
    if priority == "next" {
        held(&path, from, &sent);
    }
    Ok(())
}

impl Queue {
    /// The places of the rows that may be handed over now with `priority` (`hand`). A `/` command
    /// waits for the turn's end [D60].
    pub(super) fn ready(&self, priority: &str) -> Vec<usize> {
        // A `!` command, running or waiting, holds what's after it, as does a `/` command. So does
        // a widget action for an agent's own inbox, which would take it in unchecked: it goes once
        // the turn ends, checked against the widget then.
        if self.paused || self.stopping || !self.running.is_empty() {
            return vec![];
        }
        let widget = |i: &Item| priority == "queue" && i.parts["a2ui"].is_object();
        let holds = |i: &Item| {
            i.shell.is_some() || i.command.is_some() || i.text.starts_with('/') || widget(i)
        };
        let waits = |i: &Item| i.own() && i.error.is_none() && i.handed.is_none();
        (self.items.iter().enumerate())
            .take_while(|(_, i)| !holds(i))
            .filter(|(_, i)| waits(i))
            .map(|(at, _)| at)
            .collect()
    }
}

/// Another agent or login picked, or a model the child wasn't given, while the turn runs: what
/// waits starts the next turn on it, never goes into this one [D90, D129]. A new effort holds
/// nothing back: the child has it already, or takes it with its next turn.
fn picks_next(spec: &core::Spec) -> bool {
    let Ok(f) = core::fold(&spec.dir, true).map(|f| f.fold) else {
        return false;
    };
    let b = f.turn.as_ref().map_or(&f.backend, |t| &t.backend);
    let next = core::as_run(spec, &f, b, None).ruled(b).ok();
    let given = |k: &str| f.given.as_ref().and_then(|g| g[k].as_str());
    let differs = next.filter(|_| f.given.is_some()).is_some_and(|n| {
        given("model") != n.model.as_deref()
            || f.given.as_ref().is_some_and(|g| g["fast"] == true) != n.fast
    });
    f.picked.is_some() || differs
}

/// Till Claude says it holds each (its `command_lifecycle` for it), [`ACK`] at most.
fn held(path: &Path, from: u64, uuids: &[String]) {
    let Ok(mut r) = Reader::open(path, 0, 0) else {
        return;
    };
    if uuids.is_empty() || r.sync_to(from).is_err() {
        return;
    }
    let mut left: Vec<&String> = uuids.iter().collect();
    let mut text = String::new();
    let end = Instant::now() + ACK;
    while !left.is_empty() && Instant::now() < end {
        match r.frame() {
            Ok(Some(f)) if f.kind == log::OUT => {
                text.push_str(&String::from_utf8_lossy(&f.data));
                let whole = text.rfind('\n').map_or(0, |n| n + 1);
                for line in text[..whole].lines() {
                    if line.contains("\"command_lifecycle\"") {
                        left.retain(|u| !line.contains(u.as_str()));
                    }
                }
                text.drain(..whole);
            }
            Ok(Some(_)) => {}
            Ok(None) => thread::sleep(Duration::from_millis(5)),
            Err(_) => return,
        }
    }
}

/// A command picked mid-turn waits in the strip, and runs when this turn ends [D60].
pub fn later(dir: &Path, name: &str) -> io::Result<()> {
    change(dir, |q| {
        q.items.push(Item {
            id: crate::control::new_cid(),
            text: format!("/{name}"),
            at: log::now_ms(),
            command: Some(name.into()),
            ..Item::default()
        });
        q.paused |= q.stopping;
        Ok(())
    })
}

/// Back to waiting in its place, to go again under a new command id.
fn back(q: &mut Queue, qid: &str) {
    if let Some(i) = q.items.iter_mut().find(|i| i.id == qid) {
        (i.handed, i.inbox) = (None, false);
        i.sends += 1;
    }
}

/// Sessions being settled now: one pass at a time each.
static SETTLING: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

/// The daemon's pass: each handed row against its agent's receipts, at a turn's end and a Stop
/// too [D75 T2]. Taken in (or settled by a Recover), it leaves the strip; refused, as a Stop's
/// cancel leaves it unread, or never logged, it waits again, paused with the queue after a Stop.
pub fn settle(data: &Path, id: &str) {
    if !SETTLING.lock().unwrap().insert(id.into()) {
        return;
    }
    let (data, id) = (data.to_path_buf(), id.to_string());
    thread::spawn(move || {
        if let Err(e) = settle_now(&data, &id) {
            eprintln!("brigadierd: queue {id}: {e}");
        }
        SETTLING.lock().unwrap().remove(&id);
    });
}

fn settle_now(data: &Path, id: &str) -> io::Result<()> {
    let dir = core::session_dir(data, id);
    let f = core::fold(&dir, true)?.fold;
    let now = log::now_ms();
    // Taken in: Some(true); back to waiting: Some(false); still the agent's to take: None.
    let verdict = |i: &Item| {
        let cid = i.cid();
        if !f.cids.contains_key(&cid) {
            return (now.saturating_sub(i.handed?) > LOST_MS).then_some(false);
        }
        // Refused unread, as a Stop's cancel; a Recover's note (`how`) settles as Recover did.
        if f.unread(&cid) {
            return Some(false);
        }
        let Some(input) = f.acking.get(&cid) else {
            return Some(true);
        };
        // Its agent gone before its receipt: it's in the conversation, Recover's to carry [D66].
        let live = f
            .child
            .as_ref()
            .filter(|c| !c.exited && input["child"] == c.start_us);
        live.is_none().then_some(true)
    };
    change(&dir, |q| {
        let verdicts: Vec<_> = (q.items.iter())
            .filter(|i| i.handed.is_some())
            .map(|i| (i.clone(), verdict(i)))
            .collect();
        for (i, v) in verdicts {
            match v {
                Some(false) if !taken(data, id, &f, &i)? => back(q, &i.id),
                Some(_) => q.items.retain(|each| each.id != i.id),
                None => {}
            }
        }
        Ok(())
    })
}

/// Whether the agent that ended with `item` in its inbox had taken it in after all, by its own
/// record: noted so in the log, and never sent again [D66].
fn taken(data: &Path, id: &str, f: &core::fold::Fold, item: &Item) -> io::Result<bool> {
    let cid = item.cid();
    let gone = f.replies.get(&cid).and_then(|r| r["gone"].as_str());
    let Some((backend, resume)) = gone.and_then(|b| Some((b, f.resume.get(b)?))) else {
        return Ok(false);
    };
    let spec = core::load(data, id)?;
    let run = core::as_run(&spec, f, backend, None);
    if !core::adapters::get(backend).is_some_and(|a| a.accepted(&run, resume, &cid)) {
        return Ok(false);
    }
    owner::ensure(data, &spec)?;
    let note = json!({"event": "confirmed", "cid": cid, "how": "accepted", "origin": item.origin,
                      "text": item.text, "parts": item.parts, "at": item.at});
    match owner::call(data, id, json!({"op": "note", "data": note}))? {
        r if r["ok"] == true => Ok(true),
        r => Err(io::Error::other(format!(
            "{cid} wasn't noted as taken in: {r}"
        ))),
    }
}

impl Item {
    /// The command id it goes under: its own, or after it went back, a new one of its own.
    pub(super) fn cid(&self) -> String {
        match self.sends {
            0 => self.id.clone(),
            n => format!("{}.{n}", self.id),
        }
    }
}

/// A handed row is the agent's now: nothing changes it but its receipt [D75 T2]; one in the
/// agent's own inbox changes there (`inbox`).
pub(super) fn mine(q: &Queue, qid: &str) -> io::Result<()> {
    match (q.items.iter()).any(|i| i.id == qid && i.handed.is_some() && !i.inbox) {
        true => Err(io::Error::other(
            "Already handed to the agent: it goes in at its next step.",
        )),
        false => Ok(()),
    }
}

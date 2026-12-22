//! `queue <id> add`: a message or `!` command into the session's queue, or an edited one back in its slot.

use super::{Item, Queue, change, cut, drain, to};
use crate::{arg, flag};
use brigadier_core::{self as core, check_id};
use serde_json::{Value, json};
use std::io;
use std::path::Path;

/// Adds it; a reply other than the folder's time where there is one.
pub(super) fn add(data: &Path, id: &str, dir: &Path, args: &[String]) -> io::Result<Option<Value>> {
    let text = arg(args, 3)?.to_string();
    let qid = flag(args, "--qid").ok_or_else(|| io::Error::other(crate::USAGE))?;
    check_id(qid)?;
    let at = flag(args, "--at").and_then(|n| n.parse().ok());
    let (parts, from) = (crate::parts(args)?, flag(args, "--from"));
    let parts = core::message::notes::taken(data, dir, parts, from)?;
    // Only another session's message names its sender; anything else is the user's [D2034].
    let origin = flag(args, "--origin").map(String::from);
    if origin.as_ref().is_some_and(|o| !o.starts_with("peer:")) {
        return Err(io::Error::other("--origin takes only peer:<id>"));
    }
    let to = flag(args, "--to").map(String::from);
    if let Some(wid) = &to {
        to::check(data, id, wid)?;
    }
    let shell = crate::has(args, "--shell").then(|| "wait".to_string());
    let is_shell = shell.is_some();
    // The user's hand-typed command of another CLI's own, refused as a send refuses it [D175].
    if origin.is_none() && to.is_none() && !is_shell {
        let spec = core::load(data, id)?;
        if let Some((error, why)) = crate::commands::others_own(data, &spec, None, &text, true) {
            return Ok(Some(
                json!({"ok": false, "result": "refused", "error": error, "message": why}),
            ));
        }
    }
    let begun = || is_shell && crate::tabs::terminal::shell::begun(data, id, qid);
    let there = change(dir, |q| {
        // Handed to the agent already: a retry of it changes nothing [D75 T2].
        if q.items.iter().any(|i| i.id == qid && i.handed.is_some()) {
            return Ok(true);
        }
        let is_edited = crate::has(args, "--edited");
        let (mut at, mut sends, mut retry_of, mut edited) = (
            at,
            0,
            flag(args, "--retry-of").map(String::from),
            is_edited,
        );
        // Sending an edited message puts it back, where it was: the edit is over.
        if let Some(e) = q.editing.take_if(|e| e.id == qid) {
            (at, sends) = (Some(e.place(q)), e.sends);
            retry_of = retry_of.or(e.retry_of);
            edited |= e.edited;
        // Its own try again after a lost reply: this very line ran under this id, so it isn't gone.
        } else if is_shell
            && crate::tabs::terminal::shell::ran(data, id, qid).as_ref() == Some(&text)
        {
            return Ok(true);
        // `--edited`: one sent, run or deleted from another client meanwhile isn't made again, nor a command's
        // report replaced. One put back since takes these words in its place.
        } else if is_edited
            && (begun()
                || !q
                    .items
                    .iter()
                    .any(|i| i.id == qid && i.shell.as_deref() != Some("ended")))
        {
            return Ok(false);
        }
        if begun() {
            return Ok(true);
        }
        // A command it's put back as never ran.
        if shell.is_some() && at.is_none() && at_once(data, id, q)? {
            crate::tabs::terminal::shell::start(data, id, qid, &text)?;
            q.running.push(qid.into());
            return Ok(true);
        }
        let item = Item {
            id: qid.into(),
            text,
            parts,
            at: brigadier_frames::log::now_ms(),
            shell,
            origin,
            to: to.clone(),
            sends,
            retry_of,
            edited,
            ..Item::default()
        };
        // The same id again (a retry) replaces it in place, under no command id it went under before.
        match q.items.iter_mut().find(|i| i.id == qid) {
            Some(old) => {
                *old = Item {
                    sends: old.sends.max(item.sends),
                    retry_of: item.retry_of.clone().or(old.retry_of.take()),
                    edited: old.edited || item.edited,
                    ..item
                }
            }
            None => {
                let slot = at.unwrap_or(q.items.len()).min(q.items.len());
                q.items.insert(slot, item);
            }
        }
        q.paused |= q.stopping;
        // A worker between turns takes it at once.
        match to.as_deref().and_then(|wid| to::first(q, wid)) {
            Some(first) => to::give(data, id, q, &first, false).map(|_| true),
            None => Ok(true),
        }
    })?;
    // Done, as asked: nothing goes a second time, and it's never given back to be sent again.
    if !there {
        return Ok(Some(json!({"ok": true, "gone": true})));
    }
    Ok(None)
}

/// Whether a `!` command runs at once: no turn runs, no command waits or holds the queue, and
/// nothing of the user's goes first.
fn at_once(data: &Path, id: &str, q: &Queue) -> io::Result<bool> {
    let (f, state) = cut::now(data, id)?;
    let first = q.items.iter().find(|i| i.own());
    let goes = !q.paused
        && drain::DRAINS.contains(&state.as_str())
        && first.is_some_and(|i| i.error.is_none());
    let waits = q.items.iter().any(|i| i.shell.as_deref() == Some("wait"));
    Ok(f.turn.is_none() && q.running.is_empty() && !waits && !goes)
}

/// The message being edited goes back to its place, unchanged.
pub(super) fn restore(q: &mut Queue) {
    if let Some(e) = q.editing.take() {
        let slot = e.place(q);
        let at = brigadier_frames::log::now_ms();
        let item = Item {
            id: e.id,
            text: e.text,
            parts: e.parts,
            at,
            origin: e.origin,
            to: e.to,
            shell: e.shell,
            sends: e.sends,
            retry_of: e.retry_of,
            edited: e.edited,
            ..Item::default()
        };
        q.items.insert(slot, item);
    }
}

/// Removes queued message `qid`. With `untouched`, takes back only an unedited board-queued
/// message (carrying `parts.brief`) that still waits in `items`, never one the user wrote, pulled
/// to edit or edited.
pub(super) fn remove(
    data: &Path,
    id: &str,
    dir: &Path,
    qid: &str,
    untouched: bool,
) -> io::Result<Option<Value>> {
    let there = change(dir, |q| {
        if untouched {
            let Some(item) = q.items.iter().find(|i| i.id == qid) else {
                return Ok(false);
            };
            if item.edited || !item.parts["brief"].is_string() {
                return Ok(false);
            }
        }
        super::step::mine(q, qid)?;
        super::inbox::cancel(data, id, q, qid)?;
        let item = q.items.iter().find(|i| i.id == qid);
        // Its report goes, unless it can't.
        if item.is_some_and(|i| i.shell.as_deref() == Some("ended") && i.error.is_none()) {
            return Err(io::Error::other("That command already ran"));
        }
        let (was, editing) = (
            q.items.len(),
            !untouched && q.editing.as_ref().is_some_and(|e| e.id == qid),
        );
        q.items.retain(|i| i.id != qid);
        if editing {
            q.editing = None;
        }
        Ok(editing || q.items.len() != was)
    })?;
    // Ok, as before: what's asked is done, and a client that doesn't know `gone` shows nothing.
    Ok((!there).then(|| json!({"ok": true, "gone": true})))
}

/// Edited message `qid` sent from the field under `cid` (`send --edited`): its held copy leaves, the claim kept in the
/// same write, so that send's own retry goes on though nothing is held any more. False for one sent or deleted
/// elsewhere meanwhile, which isn't sent again [D75 T2, D363].
pub fn claim(data: &Path, id: &str, qid: &str, cid: &str) -> io::Result<bool> {
    change(&core::session_dir(data, id), |q| {
        super::step::mine(q, qid)?;
        if q.claims.iter().any(|(q, c)| q == qid && c == cid) {
            return Ok(true);
        }
        // Put back by another client into its agent's inbox meanwhile: taken in there first, it went.
        if super::inbox::cancel(data, id, q, qid)? == Some(false) {
            return Ok(false);
        }
        let held = q.editing.take_if(|e| e.id == qid).is_some();
        let was = q.items.len();
        // Never a `!` command's: an edited one goes as a command, not a send.
        q.items.retain(|i| i.id != qid || i.shell.is_some());
        if !held && q.items.len() == was {
            return Ok(false);
        }
        q.claims.push((qid.into(), cid.into()));
        // shortcut: only the last 8 are kept, so a 9th edited send before an older one's retry would lose that retry; a list per send if it's ever seen.
        let over = q.claims.len().saturating_sub(8);
        q.claims.drain(..over);
        Ok(true)
    })
}

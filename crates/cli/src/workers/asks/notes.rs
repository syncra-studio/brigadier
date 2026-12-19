//! Non-blocking worker progress notes: logged once on the lead's session without
//! waking the lead for an extra turn or showing in the user's thread UI.

use super::super::result::{self, path_of};
use super::super::{Link, link};
use crate::owner;
use brigadier_core as core;
use serde_json::{Value, json};
use std::io;
use std::path::Path;

/// Worker `wid`'s lead's thread notes once as it passes 25, 60 and 120 min at work, and 2
/// compactions in one conversation, where it stands; nothing stops it, and no lead turn is paid for it.
pub(super) fn milestones(data: &Path, wid: &str, row: &Value) {
    let Some(l) = link(data, wid).filter(|l| row["running"] == true && l.review["of"].is_null())
    else {
        return;
    };
    let Ok(f) = core::fold(&core::session_dir(data, wid), true).map(|f| f.fold) else {
        return;
    };
    let mins = result::active(&f) / 60_000;
    let (key, what) = match [120, 60, 25].into_iter().find(|m| mins >= *m) {
        Some(m) if !said(data, &l.parent, wid, &format!("at{m}m")) => {
            (format!("at{m}m"), format!("has worked {m} min"))
        }
        _ if f.cycle.done >= 2 => (
            format!("compacted{}", f.convs.len()),
            format!("compacted {} times in one conversation", f.cycle.done),
        ),
        _ => return,
    };
    if !said(data, &l.parent, wid, &key) {
        let now = result::now(data, wid).unwrap_or_default();
        let text = format!("Worker {} ({wid}) {what}: {now}.", l.title);
        let _ = note_only(data, &l, (wid, &key), text);
    }
}

/// Notes once in worker `wid`'s lead's thread that its review runs long without waking the lead.
pub(crate) fn told_review_long(data: &Path, wid: &str, key: &str, text: &str) -> io::Result<()> {
    match link(data, wid) {
        Some(l) => note_only(
            data,
            &l,
            (wid, key),
            format!("Worker {} ({wid}) is {text}.", l.title),
        ),
        None => Ok(()),
    }
}

/// Whether `key`'s note for `wid` was posted: its marker under `noted/`, or an older "noted"
/// record in `results/`.
fn said(data: &Path, pid: &str, wid: &str, key: &str) -> bool {
    let key = key.replace(['/', '.'], "_");
    let dir = core::session_dir(data, pid).join("noted");
    dir.join(format!("{wid}.{key}")).exists() || path_of(data, pid, wid, &key).exists()
}

/// Records a one-time worker progress note on the lead's session and marks it under `noted/`,
/// outside `results/`, without waking the lead or showing a notice in the user's thread.
fn note_only(data: &Path, l: &Link, (wid, key): (&str, &str), text: String) -> io::Result<()> {
    if said(data, &l.parent, wid, key) {
        return Ok(());
    }
    let id = format!("worker:{wid}:{key}");
    let note = json!({"op": "note", "data": {"event": "account", "id": id, "text": text}});
    if owner::call(data, &l.parent, note).is_ok() {
        let mark = format!("{wid}.{}", key.replace(['/', '.'], "_"));
        std::fs::write(core::mkdir_in(data, &l.parent, "noted")?.join(mark), "")?;
    }
    Ok(())
}

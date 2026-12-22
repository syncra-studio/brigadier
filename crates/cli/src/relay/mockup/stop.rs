//! Ending a board's agents, by the board's own Stop or one's End: the board shows it at once, then
//! their turns end.

use brigadier_core::board::{self, Board};
use brigadier_core::{self as core};
use std::collections::BTreeSet;
use std::path::Path;
use std::sync::Mutex;

/// Ends the turns at work, nothing else: pages, their servers and idle agents stay. A page whole
/// before goes back to that, ready; one mid-draw keeps what it drew, with Continue. Adds the agents
/// stopped and the pages to put back. `only`: that one agent.
pub(super) fn mark(
    b: &mut Board,
    only: Option<&str>,
    stopped: &mut Vec<String>,
    back: &mut Vec<String>,
) {
    let (live, at): (Vec<String>, Vec<String>) = (b.agents.iter())
        .filter(|a| matches!(a.state.as_str(), "working" | "waiting"))
        .filter(|a| only.is_none_or(|w| w == a.id))
        .map(|a| (a.id.clone(), a.frame.clone()))
        .unzip();
    let its = |frame: &String| only.is_none() || at.contains(frame);
    for a in b.agents.iter_mut().filter(|a| live.contains(&a.id)) {
        (a.state, a.line) = ("stopped".into(), "Stopped".into());
    }
    // A whole page its designer was changing, for a comment, goes back to that too.
    let editing: Vec<String> = (b.agents.iter())
        .filter(|a| a.role == "designer" && live.contains(&a.id))
        .map(|a| a.frame.clone())
        .collect();
    for f in b.frames.iter_mut().filter(|f| its(&f.id)) {
        if f.state != "drawing" {
            if f.kind == "direction" && f.good && editing.contains(&f.id) {
                back.push(f.id.clone());
            }
        } else if f.kind == "built" {
            (f.state, f.step) = ("stopped".into(), None);
        } else if super::designers::halt(f) {
            back.push(f.id.clone());
        }
    }
    // Unclaimed pending frames from `ideas` (never started) leave cleanly on a feature stop.
    if only.is_none() {
        let unclaimed: Vec<String> = (b.frames.iter())
            .filter(|f| {
                f.kind == "direction"
                    && f.state == "stopped"
                    && f.url.is_empty()
                    && !b.agents.iter().any(|a| a.frame == f.id)
            })
            .map(|f| f.id.clone())
            .collect();
        for id in &unclaimed {
            b.remove_frame(id);
        }
    }
    super::designed(b);
    stopped.extend(live);
}

/// Stops only `frame`'s live agents on `b`, putting its page back if it was whole before, or
/// removing it if it was an unclaimed pending frame from `ideas`.
pub(super) fn mark_frame(
    b: &mut Board,
    frame: &str,
    stopped: &mut Vec<String>,
    back: &mut Vec<String>,
) {
    let live: Vec<String> = (b.agents.iter())
        .filter(|a| a.frame == frame && matches!(a.state.as_str(), "working" | "waiting"))
        .map(|a| a.id.clone())
        .collect();
    for a in b.agents.iter_mut().filter(|a| live.contains(&a.id)) {
        (a.state, a.line) = ("stopped".into(), "Stopped".into());
    }
    let unclaimed = b.frame(frame).is_some_and(|f| {
        f.kind == "direction"
            && f.state == "drawing"
            && f.url.is_empty()
            && !b.agents.iter().any(|a| a.frame == frame)
    });
    if unclaimed {
        b.remove_frame(frame);
    } else if let Some(f) = b.frame_mut(frame) {
        if f.state != "drawing" {
            if f.kind == "direction" && f.good && !live.is_empty() {
                back.push(f.id.clone());
            }
        } else if f.kind == "built" {
            (f.state, f.step) = ("stopped".into(), None);
        } else if super::designers::halt(f) {
            back.push(f.id.clone());
        }
    }
    super::designed(b);
    stopped.extend(live);
}

/// The board's agents whose Stop is under way: till their stopped turns have reported, a Continue
/// would land in a queue Stop holds, and their stopped end come after it.
static STOPPING: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

/// Whether agent `wid`'s Stop is still under way.
pub(super) fn stopping(wid: &str) -> bool {
    STOPPING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains(wid)
}

/// The user's Stop of the board's agents, as the Agents tab's; once their turns have ended, the
/// pages in `back` put back as they were when last whole.
pub(super) fn stop(data: &Path, session: &str, ids: &[String], back: Vec<String>) {
    // The lead itself, when it built, is no worker of its own.
    let ids: Vec<String> = (ids.iter())
        .filter(|w| !w.is_empty() && *w != session)
        .cloned()
        .collect();
    if ids.is_empty() && back.is_empty() {
        return;
    }
    STOPPING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .extend(ids.iter().cloned());
    let (data, session) = (data.to_path_buf(), session.to_string());
    std::thread::spawn(move || {
        let args: Vec<String> = ["workers".into(), session.clone(), "stop".into()]
            .into_iter()
            .chain(ids.iter().cloned())
            .collect();
        if !ids.is_empty()
            && let Err(e) = crate::workers::run(&data, &args)
        {
            eprintln!("brigadierd: board stop: {e}");
        }
        stopped(&data, &session, &ids, &back);
    });
}

/// Agents `ids`' turns have ended: their ends told, and the pages in `back` put back.
fn stopped(data: &Path, session: &str, ids: &[String], back: &[String]) {
    for w in ids {
        let _ = crate::workers::write_ended(data, w, false);
        while crate::workers::result_writing(w) {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }
    super::kept::put_back(data, session, back);
    STOPPING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .retain(|w| !ids.contains(w));
}

/// Worker `wid`'s own End (`halt`), from its row or its lead: where it's at work on its lead's
/// board, that shows it as the board's Stop of it alone would. A builder ended before it joined
/// stops the Built frame waiting for it.
pub(crate) fn ending<T>(data: &Path, lead: &str, wid: &str, halt: impl FnOnce() -> T) -> T {
    let dir = core::session_dir(data, lead);
    let brief = crate::workers::link(data, wid).map_or(String::new(), |l| l.brief);
    let on = |b: &Board| b.agent(wid).is_some() || super::awaits(b, &brief).is_some();
    if stopping(wid) || !board::read(&dir).is_some_and(|b| b.all().any(on)) {
        return halt();
    }
    let marked = board::update_on(&dir, on, |b| {
        let (mut live, mut back) = (Vec::new(), Vec::new());
        if b.agent(wid).is_none()
            && let Some(f) = super::awaits(b, &brief).and_then(|f| b.frame_mut(&f))
        {
            (f.state, f.step) = ("stopped".into(), None);
            return Ok(back);
        }
        mark(b, Some(wid), &mut live, &mut back);
        (!live.is_empty()).then_some(back).ok_or_else(String::new)
    });
    let Ok((_, back)) = marked else {
        return halt();
    };
    let ids = [wid.to_string()];
    STOPPING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .extend(ids.iter().cloned());
    let halted = halt();
    stopped(data, lead, &ids, &back);
    halted
}

/// Drops a stopped builder's unmerged worktree, branch and claimed repo copies.
pub(super) fn drop_unmerged(data: &Path, wid: &str) {
    let wdir = core::session_dir(data, wid);
    crate::preview::release_held(&wdir);
    let _ = std::fs::remove_file(wdir.join("merge.json"));
    for (_, rec) in core::folder::claims(&wdir) {
        if let Ok(_lock) = core::worktrees::lock(&rec)
            && core::worktrees::delete(&rec, true).is_ok()
        {
            let _ = std::fs::remove_file(rec.join(core::worktrees::RECORD));
        }
    }
    if let Ok(_lock) = core::worktrees::lock(&wdir) {
        if let Err(e) = core::worktrees::delete(&wdir, true) {
            eprintln!("brigadierd: board stop drop worktree {wid}: {e}");
        } else {
            let _ = std::fs::remove_file(wdir.join(core::worktrees::RECORD));
        }
    }
}

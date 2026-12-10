//! `rewind <id> <cid> --preview | --op OP [--restore | --undo]` [D384, D1196]: what the app calls, and the two
//! passes that keep it honest. Takes the queue's lock, then core's fence, through to the end.

use crate::{arg, flag, has, owner, queue, workers};
use brigadier_core::fold::{self, Owner};
use brigadier_core::{self as core, Spec, check_id};
use brigadier_frames::{log, procs};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io;
use std::path::Path;
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

pub fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    let (id, cid) = (arg(args, 1)?, arg(args, 2)?);
    let spec = core::load(data, id)?;
    check_id(cid)?;
    settled(data, &spec)?;
    cut_left(data, &spec)?;
    let live =
        |s: &Spec, f: &fold::Fold| fold::live(f, owner::state(data, &s.id), &s.dir, &procs::all());
    if has(args, "--preview") {
        if queue::running(&spec.dir)? {
            return Ok(json!({"ok": false, "error": "shell",
                "message": "A shell command is still running. Stop it or let it finish first."}));
        }
        let cut = workers::rewound::after(data, id, cid);
        let f = core::fold(&spec.dir, true)?.fold;
        let landed = workers::rewound::merged(data, id, &cut);
        let mut reply = core::rewind::preview(data, &spec, &f, cid, &live, &landed.paths);
        if reply["ok"] == true {
            reply["workers"] = json!(workers::rewound::stops(data, id, &cut));
            // Only those with a file the restore puts back.
            let going = serde_json::from_value(reply["paths"].clone()).unwrap_or_default();
            reply["merges"] = json!(workers::rewound::merges(data, id, &landed, &going));
        }
        return Ok(reply);
    }
    let op = flag(args, "--op").ok_or_else(|| io::Error::other(crate::USAGE))?;
    check_id(op)?;
    owner::ensure(data, &spec)?;
    let (_queue, waiting) = queue::hold(&spec.dir)?;
    if queue::running(&spec.dir)? {
        return Ok(json!({"ok": false, "error": "shell",
            "message": "A shell command is still running. Stop it or let it finish first."}));
    }
    if waiting && !queue::held_still(&spec.dir)? {
        return Ok(json!({"ok": false, "error": "queued",
            "message": "Messages are waiting to send. Send or remove them first."}));
    }
    // Redo file changes: rewind `op`'s restore put back, behind the queue too [D1196, D1246].
    if has(args, "--undo") {
        return core::rewind::undo_restore(data, &spec, op, &live);
    }
    // Compute cut workers, merges, mockups, and messages under `queue.lock` to avoid TOCTOU races.
    let cut = workers::rewound::after(data, id, cid);
    let call = |req| owner::call(data, id, req);
    let merged = (has(args, "--restore")).then(|| workers::rewound::merged(data, id, &cut).paths);
    let before = mockups(&spec.dir);
    let sent = workers::rewound::sent(data, id, cid, &cut);
    workers::rewound::begin(data, id, op, &cut)?;
    let done = core::rewind::apply(data, &spec, op, cid, merged.as_ref(), &call, &live)?;
    let landed = done["ok"] == true;
    // Workers from before the point keep on, told once to drop what the dropped turns sent [D57].
    if landed && done["already"] != true {
        workers::rewound::tell(data, id, op, sent);
    }
    if landed {
        let _ = queue::drop_rewound(&spec.dir, &cut);
        // Journal dropped mockups under `queue.lock` so a crash before `mockup::end` still cleans up.
        let after = mockups(&spec.dir);
        let dropped_mockups: Vec<String> = before
            .into_iter()
            .filter(|w| !after.contains(w) && core::mockup::of_worker(&spec.dir, w).is_some())
            .collect();
        let _ = journal_mockups(&spec.dir, op, &dropped_mockups);
    }
    // Taken under the queue's lock, so no other rewind of this session comes between; done
    // outside it, as a worker's stop takes its family's lock, which Archive takes before this.
    let due = workers::rewound::due(data, id, Some(op));
    drop(_queue);
    workers::rewound::finish(data, id, due);
    if landed {
        // Evict stale computer-use focus/seen state and browser read-diffs/approval cards.
        crate::computer::gone(id);
        crate::browser::rewound(id);
        for w in &cut {
            crate::computer::gone(w);
            crate::browser::rewound(w);
        }
        // Dismiss any unstarted `Status::Offered` mockups whose offer card was dropped by rewind.
        if let Ok(f) = core::fold(&spec.dir, true) {
            let active_cards: Vec<String> =
                f.fold.mockups.cards.into_iter().map(|(c, _)| c).collect();
            crate::relay::mockup::dismiss_offered(data, id, &active_cards);
        }
    }
    finish_mockups(data, id, &spec.dir);
    Ok(done)
}

/// The mockup workers whose start still stands in session `dir`'s chat.
fn mockups(dir: &Path) -> Vec<String> {
    let mut wids = vec![];
    let _ = core::rewind::read_active(dir, |i| {
        if i["event"] == "mockup" && i["phase"] == "started" {
            wids.extend(i["id"].as_str().map(String::from));
        }
    });
    wids
}

/// Before anything else runs in a session: a rewind cut short finishes or rolls back.
pub fn settled(data: &Path, spec: &Spec) -> io::Result<()> {
    if core::rewind::pending(&spec.dir) {
        let _queue = queue::hold(&spec.dir)?;
        settle_held(data, spec)?;
    }
    Ok(())
}

/// The same, for a caller that holds the queue's lock.
pub fn settle_held(data: &Path, spec: &Spec) -> io::Result<()> {
    if core::rewind::pending(&spec.dir) {
        owner::ensure(data, spec)?;
        let call = |req| owner::call(data, &spec.id, req);
        let call_in = |id: &str, req| {
            owner::ensure(data, &core::load(data, id)?)?;
            owner::call(data, id, req)
        };
        core::rewind::settle(spec, &call, &call_in)?;
    }
    Ok(())
}

/// Journals mockups dropped by a landed rewind so a crash before `mockup::end` still finishes.
const MOCKUP_CUT: &str = "rewind-mockups";

fn journal_mockups(dir: &Path, op: &str, wids: &[String]) -> io::Result<()> {
    if wids.is_empty() {
        return Ok(());
    }
    let root = dir.join(MOCKUP_CUT);
    std::fs::create_dir_all(&root)?;
    core::write_atomic(&root.join(op), json!(wids).to_string().as_bytes())
}

fn finish_mockups(data: &Path, id: &str, dir: &Path) {
    let root = dir.join(MOCKUP_CUT);
    let Ok(entries) = std::fs::read_dir(&root) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if entry
            .file_name()
            .to_str()
            .is_none_or(|n| n.starts_with('.'))
        {
            continue;
        }
        let Ok(bytes) = std::fs::read(&path) else {
            continue;
        };
        let Ok(wids) = serde_json::from_slice::<Vec<String>>(&bytes) else {
            let _ = std::fs::remove_file(&path);
            continue;
        };
        let mut left = vec![];
        for wid in wids {
            if core::mockup::of_worker(dir, &wid).is_none() {
                continue;
            }
            let ended = crate::relay::mockup::end(data, &wid, false)
                .and_then(|_| crate::tabs::gone(data, id, "mockup", &wid));
            if let Err(e) = ended {
                eprintln!("brigadierd: rewind {id}: ending mockup {wid}: {e}");
                left.push(wid);
            }
        }
        if left.is_empty() {
            let _ = std::fs::remove_file(&path);
        } else {
            let _ = core::write_atomic(&path, json!(left).to_string().as_bytes());
        }
    }
    let _ = std::fs::remove_dir(&root);
}

/// The workers a rewind cut off whose cut a crash or a failed stop left unfinished: found under
/// the queue's lock, cut off outside it. At the daemon's start, and before the next rewind.
fn cut_left(data: &Path, spec: &Spec) -> io::Result<()> {
    if workers::rewound::pending(data, &spec.id) {
        let due = {
            let _queue = queue::hold(&spec.dir)?;
            workers::rewound::due(data, &spec.id, None)
        };
        workers::rewound::finish(data, &spec.id, due);
    }
    if spec.dir.join(MOCKUP_CUT).exists() {
        finish_mockups(data, &spec.id, &spec.dir);
    }
    Ok(())
}

/// At the daemon's start, once: no client may be back before a crash is cleared up.
pub fn sweep(data: &Path) {
    for id in core::rewind::cut_short(data) {
        if let Err(e) = core::load(data, &id).and_then(|s| settled(data, &s)) {
            eprintln!("brigadierd: rewind {id}: {e}");
        }
    }
    for id in core::ids(data).into_iter().filter(|id| {
        workers::rewound::pending(data, id) || core::session_dir(data, id).join(MOCKUP_CUT).exists()
    }) {
        if let Err(e) = core::load(data, &id).and_then(|s| cut_left(data, &s)) {
            eprintln!("brigadierd: rewind {id}: {e}");
        }
    }
}

/// The daemon's pass: a turn that just ended has its folder taken now, before another is let in
/// and before the user can have touched it. Off the loop, under the fence alone: a turn's start
/// waits on this capture anyway (`before`), so a Stop, which needs only the queue, never does.
pub fn ends(data: &Path, rows: &BTreeMap<String, Value>, seen: &mut HashMap<String, u64>) {
    for (id, row) in rows {
        let at = row["finished"].as_u64().unwrap_or(0);
        if seen.insert(id.clone(), at).is_some_and(|old| old == at)
            || row["running"] == true
            || log::now_ms().saturating_sub(at) > core::rewind::GRACE_MS
        {
            continue;
        }
        let (data, id) = (data.to_path_buf(), id.clone());
        thread::spawn(move || {
            let dir = core::session_dir(&data, &id);
            let Ok(_fence) = core::worktrees::lock(&dir) else {
                return;
            };
            if let (Ok(spec), Ok(f), false) = (
                core::load(&data, &id),
                core::fold(&dir, true),
                owner::state(&data, &id) == Owner::Dead,
            ) {
                core::rewind::ends(&spec, &f.fold);
                core::rewind::records::tidy(&spec);
            }
        });
    }
}

/// The sessions this process is warming.
static WARMING: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

/// The folder captured under no lock before a send takes the queue's and the fence: its own
/// capture is left only what changed since, so a Stop isn't held behind it. The turn that just
/// ended is taken first, while in time, under the fence alone, waiting out the daemon's pass as
/// it takes it. False, with nothing done, while this process warms it already.
pub fn warm(data: &Path, id: &str) -> bool {
    if !WARMING.lock().unwrap().insert(id.into()) {
        return false;
    }
    let dir = core::session_dir(data, id);
    if let Ok(spec) = core::load(data, id) {
        if let (Ok(_fence), Ok(f)) = (core::worktrees::lock(&dir), core::fold(&dir, true)) {
            core::rewind::ends(&spec, &f.fold);
        }
        if let Ok(f) = core::fold(&dir, true) {
            core::rewind::warm(&spec, &f.fold);
        }
    }
    WARMING.lock().unwrap().remove(id);
    true
}

/// `warm`, after one already under way here.
fn warmed(data: &Path, id: &str) {
    while !warm(data, id) {
        thread::sleep(Duration::from_millis(50));
    }
}

/// A send's hold of the queue, warmed first: a Stop logged while it warmed stops this message
/// too, before the agent can read it [D159].
pub fn hold(spec: &Spec) -> io::Result<(std::fs::File, bool)> {
    let pos = core::fold(&spec.dir, true)?.pos;
    let mut log = match log::Reader::open(&spec.dir.join("log"), pos, 0) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        log => Some(log?),
    };
    // From the log's end now, past what its fold hasn't taken yet: only a Stop after this counts.
    if let Some(log) = log.as_mut() {
        while log.frame()?.is_some() {}
    }
    warmed(&core::data_of(spec), &spec.id);
    let held = queue::hold(&spec.dir)?;
    let Some(mut log) = log else {
        return Ok(held);
    };
    while let Some(frame) = log.frame()? {
        let v = serde_json::from_slice::<Value>(&frame.data).unwrap_or_default();
        // The kill's, or the agent's own stop asked for (`interrupt_from`).
        let by = match frame.kind {
            log::STOPPED => &v["by"],
            log::INTENT if v["control"]["kind"] == "interrupt" => &v["control"]["by"],
            _ => &Value::Null,
        };
        if matches!(by.as_str(), Some("user" | "pause" | "lead")) {
            return Err(io::Error::other("Stopped before the agent read it"));
        }
    }
    Ok(held)
}

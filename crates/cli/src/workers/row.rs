//! A worker's row facts [D3010, D3012, D3018].

use super::{Link, link, read_json, write_json};
use brigadier_core::{self as core, fold::Fold};
use brigadier_frames::log;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// A worker's row facts, for its row [D3010, D3012, D3018]: its parent and brief, its state in
/// a word as the old `workerState`, and its receipt. Null for a session that isn't a worker.
pub fn row(dir: &Path, state: &str, f: &Fold) -> Value {
    let Some(l) = read_json::<Link>(&dir.join("worker.json")) else {
        return Value::Null;
    };
    // Held, waiting for its row's reset: its limit, though no turn hit one yet [D2028, D3029].
    let waits = f.hold.as_ref().filter(|h| h["phase"] == "waiting");
    let (state, resets) = match waits {
        Some(h) => ("limited", h["resets"].as_u64()),
        None => (state, f.resets),
    };
    let last = &l.last;
    // At a limit with nothing to go on after it: stopped there, or a review the next reviewer took over.
    let over = waits.is_none() && last["at"].as_u64().is_some_and(|at| at >= f.finished);
    let (kind, word) = match state {
        "limited" | "out_of_credits" if over && last["how"] == "stopped" => {
            ("stopped", "Stopped".into())
        }
        "limited" | "out_of_credits"
            if over && last["how"] == "limit" && l.review["of"].is_string() =>
        {
            ("stopped", "Hit its limit".into())
        }
        "waiting_answer" | "sign_in" => ("needsYou", "Needs you".to_string()),
        "limited" | "out_of_credits" => (
            "limit",
            match resets {
                Some(at) => format!("Limit until {}", clock(at)),
                None => "Limit".into(),
            },
        ),
        _ if f.left_to_user() => ("needsYou", "Needs you".to_string()),
        _ if l.paused => ("paused", "Paused".into()),
        "logged" | "starting" | "working" | "silent" | "retrying" | "checking" | "stalled"
        | "asking" => ("working", "Working".into()),
        "reconnecting" => ("working", "Reconnecting…".into()),
        // Its last message never reached it, or its host doesn't answer: never an older turn's Done.
        "undelivered" => ("failed", "Couldn't send".into()),
        // Its agent ended without saying it took its message: Resume checks its own record [D66].
        "uncertain" => ("failed", "Couldn't confirm it got the message".into()),
        "unresponsive" => ("working", "Not responding".into()),
        "no_turn_started" => ("working", "Still starting".into()),
        // A turn that ended with background jobs left has ended: its result says how [D324], once
        // it's written. Till then, or with a message on its way to it, it works on.
        // A rewind of its lead's dropped the turn that started it: stopped, its result gone.
        _ if dir.join(super::rewound::MARK).exists() => ("stopped", "Cut off by a rewind".into()),
        "idle" | "idle_jobs" | "failed" if reports(dir, &l, f) => ("working", "Working".into()),
        _ => match last["how"].as_str() {
            // Brigadier cut it, not its work: its card says so, as its result does (#929).
            Some("failed") if last["cut"] == true => ("failed", "Cut off".into()),
            Some("failed") => ("failed", "Failed".into()),
            Some("context") => ("failed", "Context full".into()),
            Some("refused") => ("failed", "Refused by its provider".into()),
            Some("stopped") => ("stopped", "Stopped".into()),
            Some(_) if last["merged"] == true => match core::worktrees::base(dir) {
                Some(base) => ("merged", format!("Merged into {base}")),
                None => ("merged", "Merged".into()),
            },
            Some(_) if last["landed"] == false => ("doneNotMerged", "Finished · not merged".into()),
            Some(_) => ("done", "Finished".into()),
            None if state == "failed" || state == "interrupted" => ("failed", "Failed".into()),
            None if state == "new" => ("working", "Starting".into()),
            // Its turn ended, its outcome not yet written: still finishing, never back to Starting.
            None => ("working", "Working".into()),
        },
    };
    let ran = &l.ran;
    // A retry's step is on its record in its parent's folder [D2037].
    let wid = dir.file_name().and_then(|n| n.to_str()).unwrap_or("");
    let retry = (dir.parent().and_then(Path::parent))
        .and_then(|data| super::record(data, &l.parent, wid))
        .map(|r| r.retry)
        .unwrap_or_default();
    let live = (dir.parent().and_then(Path::parent))
        .and_then(|data| super::review::live_line(data, &l.review));
    // On hand and on its lead's Mockups board, the builder too, which starts as any worker and joins
    // it a little later.
    let boarded = matches!(kind, "working" | "needsYou" | "limit" | "paused")
        && (dir.parent().and_then(Path::parent))
            .and_then(|data| core::board::read(&core::session_dir(data, &l.parent)))
            .is_some_and(|b| {
                let waits = |b| crate::relay::mockup::awaits(b, &l.brief).is_some();
                b.having(wid).is_some() || b.all().any(waits)
            });
    // As the receipt draws it: "GPT-6.1-Sol · High" [D3018].
    let shown = ran["name"].as_str().or(ran["model"].as_str());
    let effort = ran["effort"].as_str().map(crate::routing::level);
    let model: Vec<&str> = [shown, effort.as_deref()].into_iter().flatten().collect();
    let mut row = json!({"parent": l.parent, "root": l.root, "depth": l.depth, "brief": l.brief, "started": l.at,
        "kind": kind, "word": word, "ended": last["at"],
        // A line its row shows under its name, finished or not.
        "note": dir.join(super::rewound::MARK).exists().then_some("Cut off by a rewind"), "model": model.join(" · "),
        "receipt": crate::routing::receipt(ran).unwrap_or_else(|| format!("Ran on {}", model.join(" · "))),
        "asked": crate::routing::asked(&l.asked, ran), "connector": l.asked["skill"]["connector"].is_string(), "why": crate::routing::why(&l.asked, ran, &retry), "added": last["added"], "removed": last["removed"],
        // A folder chat's worker: the repos it claimed, for its row [D494].
        "repos": core::folder::claims(dir).into_iter().map(|(name, _)| name).collect::<Vec<_>>(),
        "now": if kind == "working" { f.calls.last() } else { None },
        // On its lead's Mockups board, what it's there to do.
        "board": l.asked["board"].as_str().or(boarded.then_some("builder")),
        // Its newest words this turn, for its line on a Mockups board.
        "saying": (f.turn.as_ref().filter(|_| kind == "working" && boarded))
            .and_then(|t| t.reply.rsplit("\n\n").next()).filter(|s| !s.is_empty()),
        // What its review does now, its row's one line while it runs [D60]; once over, what it did
        // or why it didn't run.
        "review": live.clone().map_or_else(|| l.review["line"].clone(), Value::from),
        "reviewing": live.is_some(),
        // A reviewer: no row of its own, its line is under the worker it reviews [D48].
        "reviews": match l.review["of"].as_str() {
            Some("session") => l.review["plan_of"].as_str().unwrap_or(&l.parent).into(),
            of => json!(of),
        },
        // A card its ended turn left up waits on its parent, for the daemon's pass (`asks::pass`).
        "asks": f.kept.values().any(|r| r["to"] == "parent"),
        // When its wait is over, for the daemon's pass.
        "due": waits.map(|h| h["resets"].as_u64().unwrap_or(0))});
    // Its branch, merge and the files it touches, a sibling's too (`overlap`).
    if let (Some(o), Value::Object(f)) = (row.as_object_mut(), super::overlap::facts(dir, &l, kind))
    {
        o.extend(f);
    }
    row
}

/// `busy`, for the row in `dir`, or an ended turn's result still on its way to its parent.
fn reports(dir: &Path, l: &Link, f: &Fold) -> bool {
    let wid = dir.file_name().and_then(|n| n.to_str()).unwrap_or("");
    (dir.parent().and_then(Path::parent)).is_some_and(|data| {
        super::busy_in(data, wid, l, || Ok(f), true) || super::result::finishing(data, wid, l, f)
    })
}

/// "15:10", or a day or more away "Mon 09:00", as the model picker says when a limit resets.
pub(crate) fn clock(ms: u64) -> String {
    let tm = brigadier_core::os::local_time((ms / 1000) as i64);
    let day = ["Sun ", "Mon ", "Tue ", "Wed ", "Thu ", "Fri ", "Sat "][tm.tm_wday as usize % 7];
    let far = ms >= brigadier_frames::log::now_ms() + 86_400_000;
    format!(
        "{}{:02}:{:02}",
        if far { day } else { "" },
        tm.tm_hour,
        tm.tm_min
    )
}

/// Whether session `id`'s answered turn is still held open by what it started (`Fold::holding`),
/// `child` saying its agent's process lives. A message sent then, a Steer and a worker's result
/// carry the block on [D521]. Workers the user paused keep the block open but make
/// no message wait, as the old app's: they may wait for that very message.
pub fn holds(data: &Path, id: &str, f: &Fold, child: bool) -> bool {
    let paused = |w: &str| super::link(data, w).is_some_and(|l| l.paused);
    f.holding(child, |w| paused(w) || super::over(data, id, w))
}

/// The same, read from its log and its host.
pub fn holding(data: &Path, id: &str) -> bool {
    core::fold(&core::session_dir(data, id), true)
        .is_ok_and(|f| holds(data, id, &f.fold, crate::child(data, id).is_some()))
}

/// Workers done but not merged are looked at again now and then, so once a parent merges one with
/// git, its row says Done [D3003]; and its merge queue's wait or conflict goes on (`merge`). Off the
/// loop, one after another: git over many takes seconds, and no row goes out meanwhile.
pub(super) fn merged(data: &Path, wids: Vec<String>) {
    static CHECKED: Mutex<Option<HashMap<String, Instant>>> = Mutex::new(None);
    static LOOKING: Mutex<()> = Mutex::new(());
    const AGAIN: Duration = Duration::from_secs(10);
    let due = |wid: &String| {
        let mut checked = CHECKED.lock().unwrap_or_else(|e| e.into_inner());
        let at = checked.get_or_insert_with(HashMap::new).get(wid);
        at.is_none_or(|at| at.elapsed() >= AGAIN)
    };
    if !wids.iter().any(due) {
        return;
    }
    let data = data.to_path_buf();
    std::thread::spawn(move || {
        // One look at a time: the next pass asks again for what this one leaves.
        let Ok(_looking) = LOOKING.try_lock() else {
            return;
        };
        for wid in wids.iter().filter(|w| due(w)) {
            look(&data, wid);
            let mut checked = CHECKED.lock().unwrap_or_else(|e| e.into_inner());
            (checked.get_or_insert_with(HashMap::new)).insert(wid.clone(), Instant::now());
        }
    });
}

fn look(data: &Path, wid: &str) {
    let dir = core::session_dir(data, wid);
    if core::worktrees::merged(&dir).unwrap_or(false) {
        // Under its queue lock, as every change to its link, so none is lost.
        if let Ok(_queue) = crate::queue::hold(&dir)
            && let Some(mut l) = link(data, wid)
        {
            l.last["landed"] = true.into();
            let _ = write_json(&dir.join("worker.json"), &l);
            crate::queue::wake::now();
        }
    } else {
        super::merge::pass(data, wid);
    }
}

/// How a worker ended once it's stopped. One that waited at its limit has its result written already:
/// what it made and whether that landed stay true.
pub(super) fn stopped(was: &Value, by: &str, who: Option<&str>) -> Value {
    let mut last = json!({"how": "stopped", "at": log::now_ms(), "by": by, "who": who});
    if was["how"] == "limit" {
        for k in ["landed", "merged", "commits", "added", "removed"] {
            last[k] = was[k].clone();
        }
    }
    last
}

/// What ended a worker's last task where it didn't finish: "infrastructure", "environment",
/// "quota", "user", "refused" or "unknown"; "" where it did. One written before causes were kept: a failure
/// its log has no end of was its host dying.
pub(crate) fn cause<'a>(l: &'a Link, notes: &[Value]) -> &'a str {
    if let Some(c) = l.last["cause"].as_str() {
        return c;
    }
    let end = notes.iter().rev().find(|n| n["phase"] == "end");
    match l.last["how"].as_str() {
        Some("failed") if end.is_none_or(|e| e["how"] != "failed" || e["temporary"] == true) => {
            "infrastructure"
        }
        Some("failed" | "context") => "unknown",
        Some("limit") => "quota",
        Some("stopped") => "user",
        _ => "",
    }
}

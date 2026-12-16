//! The daemon's pass over each night: what still needs its user is answered for them, a turn that
//! ended before the job did is carried on, a limit or a failure is waited out, and once its agent
//! is done or got nowhere, it's handed over. All of it is judged from the log and the kept state, so
//! a restart, an update or a sleep goes on where it was; every message has its own command id, so
//! it goes once [D54].

use super::handover::{self, Next, fatal, hand_over, stuck};
use super::{end, grant, load, settle};
use crate::{control, owner, queue, switching, workers};
use brigadier_core::overnight::{Overnight, change};
use brigadier_core::{self as core, Spec, fold::Fold};
use brigadier_frames::log;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use std::io;
use std::path::Path;
use std::sync::Mutex;
use std::thread;

/// What an ask that would wait on the user hears instead.
const AWAY: &str = "The user is away overnight and can't answer. Decide it yourself by research, and go on without asking.";
const SCHEDULED: &str = "This is a scheduled run and nobody is at the computer to answer. Decide it yourself by research, and go on without asking.";

const MINUTE: u64 = 60_000;
/// Proposed: a turn's end is left this long, for what is already on its way to go first.
const SETTLE_MS: u64 = 3_000;
/// Proposed: how long a session's own background jobs alone hold its next message back, and how
/// long a silent turn is left before it's stopped.
const JOBS_MS: u64 = 15 * MINUTE;
const SILENT_MS: u64 = 30 * MINUTE;
/// Proposed: how long a message the agent took has to begin its turn before it's stopped.
const BEGIN_MS: u64 = 5 * MINUTE;
/// Proposed: Overnight turned on between turns, how long the user has to say the job first.
const ASK_MS: u64 = 20_000;
/// Proposed: when a limit that gave no reset is tried again.
const LIMIT_MS: u64 = 30 * MINUTE;
/// Proposed: failures in a row, none of them passing, that end the night.
const FAILURES: u32 = 8;
const FAILING: &str = "Its agent kept failing, so the night ended early.";
const LEVEL: &str = "It couldn’t get Full access, so the night never began.";
const CUT: &str =
    "your last turn was cut off before it started: check where you were before you go on";
const NEVER: u64 = u64::MAX / 2; // Not again while its row stays the same.

/// Sessions and workers looked at now, or not again before this (ms) while the row's turn is this.
static NEXT: Mutex<Option<HashMap<String, (u64, Value)>>> = Mutex::new(None);

/// Runs `f` for `id` off the daemon's loop, one at a time, and again only once `f`'s wait is over
/// or its row moved on.
fn once(id: &str, row: &Value, f: impl FnOnce() -> io::Result<u64> + Send + 'static) {
    let at = json!([
        row["state"],
        row["finished"],
        row["reason"],
        row["overnight"],
        row["overnight_due"]
    ]);
    let now = log::now_ms();
    {
        let mut next = NEXT.lock().unwrap();
        let next = next.get_or_insert_with(HashMap::new);
        match next.get(id) {
            Some((u64::MAX, _)) => return,
            Some((until, was)) if now < *until && *was == at => return,
            _ => next.insert(id.into(), (u64::MAX, Value::Null)),
        };
    }
    let id = id.to_string();
    thread::spawn(move || {
        let wait = f().unwrap_or_else(|e| {
            eprintln!("brigadierd: overnight {id}: {e}");
            MINUTE
        });
        if let Some(next) = NEXT.lock().unwrap().as_mut() {
            next.insert(id, (log::now_ms() + wait, at));
        }
    });
}

pub fn pass(data: &Path, rows: &BTreeMap<String, Value>) {
    let nights = || (rows.iter()).filter(|(_, r)| r["overnight"]["state"] == "night");
    for (id, row) in rows.iter().filter(|(_, r)| r["overnight_due"] == true) {
        let (data, sid) = (data.to_path_buf(), id.clone());
        once(&format!("{id} due"), row, move || {
            settle(&data, &sid).map(|()| 10_000)
        });
    }
    let asks = |r: &Value| {
        let between = matches!(r["state"].as_str(), Some("idle" | "idle_jobs" | "stopped"));
        r["overnight"]["state"] == "asking" && between
    };
    for (id, row) in rows.iter().filter(|(_, r)| asks(r)) {
        let (data, sid) = (data.to_path_buf(), id.clone());
        once(id, &row.clone(), move || ask(&data, &sid));
    }
    // A scheduled Full access run's allow card has nobody to answer it: denied as the night denies one.
    let unattended = |id: &str, r: &Value| {
        r["state"] == "waiting_answer"
            && r["level"] == "full"
            && crate::schedules::unattended(data, id)
    };
    for (id, row) in rows.iter().filter(|(id, r)| unattended(id, r)) {
        let (data, sid) = (data.to_path_buf(), id.clone());
        once(&format!("{id} scheduled"), row, move || {
            deny(&data, &sid).map(|()| 2_000)
        });
    }
    // A scheduled run's question left unanswered past its schedule's minutes: decided by its agent.
    for (id, row) in rows.iter().filter(|(_, r)| r["state"] == "waiting_answer") {
        let (data, sid) = (data.to_path_buf(), id.clone());
        once(&format!("{id} decide"), row, move || {
            crate::schedules::decide(&data, &sid)
        });
    }
    for (id, row) in nights() {
        let team: Vec<Value> = (workers::below(data, id).iter())
            .filter_map(|r| rows.get(&r.wid).cloned())
            .collect();
        for row in team.iter().filter(|r| waits_on_us(r)) {
            let (data, row) = (data.to_path_buf(), row.clone());
            let wid = str_of(&row, "id");
            once(&wid.clone(), &row.clone(), move || {
                unstick(&data, &wid, &row)
            });
        }
        let (data, sid, row) = (data.to_path_buf(), id.clone(), row.clone());
        once(id, &row.clone(), move || step(&data, &sid, &row, &team));
    }
}

/// Turned on and not begun: its agent is told as its turn ends, or a little later between turns,
/// unless the user's own message told it; and once more where a turn it was told in ended without
/// starting the night, as nothing else would.
fn ask(data: &Path, id: &str) -> io::Result<u64> {
    let dir = core::session_dir(data, id);
    let (o, f) = (load(&dir), core::fold(&dir, true)?.fold);
    let Some(last) = f.last.as_ref().filter(|_| f.turn.is_none()) else {
        return Ok(MINUTE);
    };
    let (cid, from, text) = match o.told {
        false => (
            format!("ask{}", o.on),
            o.on + ASK_MS,
            "[Brigadier: the user turned Overnight on, for the job you have. Ask what only they can say before they go, or start the night if nothing is open.]",
        ),
        true => (
            format!("ready{}", o.on),
            0,
            "[Brigadier: the night hasn't started. If what you asked the user is still open, end your turn and wait. If nothing is open, run `brigadier overnight ready` now.]",
        ),
    };
    let theirs = o.told && last["outcome"] == "stopped"; // The user's own Stop.
    if !o.on() || o.night() || theirs || f.cids.contains_key(&cid) {
        return Ok(MINUTE);
    }
    let ended = last["ts"].as_u64().unwrap_or(0) + SETTLE_MS;
    let wait = ended.max(from).saturating_sub(log::now_ms());
    if wait > 0 || queue::takes(&dir, None) {
        return Ok(wait.max(1_000));
    }
    let takes = || queue::takes(&dir, None);
    queue::own(data, id, &str_of(last, "id"), &cid, text, true, &takes)?;
    Ok(5_000)
}

fn str_of(row: &Value, key: &str) -> String {
    row[key].as_str().unwrap_or("").into()
}

/// Whether a worker stands still till someone acts: the user's ask, a cut-off run, a silent turn.
fn waits_on_us(row: &Value) -> bool {
    matches!(
        row["state"].as_str(),
        Some(
            "waiting_answer"
                | "interrupted"
                | "undelivered"
                | "uncertain"
                | "stalled"
                | "no_turn_started"
        )
    )
}

/// Moves a session or a worker on from what its user would settle. Says how long to leave it (ms).
fn unstick(data: &Path, id: &str, row: &Value) -> io::Result<u64> {
    match row["state"].as_str().unwrap_or("") {
        "waiting_answer" => answer(data, id).map(|()| 2_000),
        "stalled" => {
            // Its process stopped, or not a word for long: a tool it runs would show as working.
            let silent = row["reason"]["silent_ms"].as_u64().unwrap_or(SILENT_MS);
            if silent >= SILENT_MS {
                halt(data, id)?;
            }
            Ok(MINUTE)
        }
        "no_turn_started" => {
            if row["reason"].as_u64().unwrap_or(0) >= BEGIN_MS {
                halt(data, id)?;
            }
            Ok(MINUTE)
        }
        "interrupted" => {
            let dir = core::session_dir(data, id);
            let (o, f) = (load(&dir), core::fold(&dir, true)?.fold);
            // The user's own Stop on it stays theirs; a night handed over needs no turn of its.
            let halted = (f.last.as_ref()).is_some_and(|l| f.turn.is_none() && l["halted"] == true);
            if halted && !o.handed() {
                return Ok(MINUTE);
            }
            let r = queue::recover(data, id, false)?;
            if r["ok"] == true {
                return Ok(MINUTE);
            }
            eprintln!("brigadierd: overnight {id}: {}", r["error"]);
            // Never sent again unproven [D66, D80]: a worker's result tells its parent; a lead's cut,
            // once logged closed (the refusal logs it), counts once its message goes.
            match (workers::link(data, id).is_some(), f.turn.is_none()) {
                (true, _) => Ok(NEVER),
                (_, false) => Ok(2_000),
                _ if o.handed() => hand(data, id, &core::load(data, id)?, &o),
                _ if o.tries.failed >= FAILURES => finish(data, id, Some(FAILING)),
                _ => {
                    let turn = f.last.as_ref().map(|l| str_of(l, "id")).unwrap_or_default();
                    carry_on(data, id, &f, &turn, true, true).map(|()| MINUTE)
                }
            }
        }
        // Never sent again unproven: stopped, so its session goes on with a message of its own.
        _ => {
            if queue::recover(data, id, false)?["ok"] != true {
                halt(data, id)?;
            }
            Ok(MINUTE)
        }
    }
}

/// Ends a turn that can't end itself, as Brigadier's, never the user's Stop.
fn halt(data: &Path, id: &str) -> io::Result<()> {
    if control::interrupt(data, id, "overnight")?.is_none() {
        owner::call(data, id, json!({"op": "stop", "by": "overnight"}))?;
    }
    Ok(())
}

/// Every request of `id`'s that waits on its user, answered for them: a question hears they're
/// away, an approval is denied with that, a plan goes ahead, a mockup is skipped, a worker out of
/// quota waits for its reset.
fn answer(data: &Path, id: &str) -> io::Result<()> {
    let f = core::fold(&core::session_dir(data, id), true)?.fold;
    let choose = |request: &str, choice: &str| {
        let answers = json!([choice]).to_string();
        let args = ["answer", id, request, "--answers", &answers].map(String::from);
        control::answer(data, &args).map(|_| ())
    };
    if let Some(hold) = f.hold.as_ref().filter(|_| core::fold::held(&f)) {
        let options = hold["request"]["items"][0]["options"].as_array();
        // Out of retries it stops, its lead told; else it waits.
        let at = match hold["retry"] == true {
            true => options.and_then(|o| o.last()),
            false => options.and_then(|o| o.first()),
        };
        let choice = at.map(|o| str_of(o, "label")).unwrap_or_default();
        return choose(&str_of(hold, "id"), &choice);
    }
    let Some(turn) = f.turn.as_ref() else {
        return Ok(());
    };
    for (request, r) in turn.asks.iter().filter(|(_, r)| r["to"].is_null()) {
        if r["items"].is_array() {
            control::reply(data, id, AWAY, &Value::Null, None, Some("overnight"))?;
        } else if r["action"] == "plan" {
            control::answer_as(data, id, request, "allow", None, "overnight")?;
        } else {
            control::answer_as(data, id, request, "deny", Some(AWAY), "overnight")?;
        }
    }
    Ok(())
}

/// Every allow card of scheduled run `id`'s still up, denied as `answer` denies one; questions and plans wait.
fn deny(data: &Path, id: &str) -> io::Result<()> {
    let f = core::fold(&core::session_dir(data, id), true)?.fold;
    let Some(turn) = f.turn.as_ref() else {
        return Ok(());
    };
    let cards = (turn.asks.iter())
        .filter(|(_, r)| r["to"].is_null() && !r["items"].is_array() && r["action"] != "plan");
    for (request, _) in cards {
        control::answer_as(data, id, request, "deny", Some(SCHEDULED), "overnight")?;
    }
    Ok(())
}

/// Whether anything of its team still works or has a result on its way to it.
fn team_works(data: &Path, id: &str, team: &[Value]) -> bool {
    let row = |wid: &str| team.iter().find(|r| r["id"] == wid);
    let working = |r: &Value| {
        // Waiting out its model's limit, or answered above this instant.
        r["worker"]["due"].is_u64()
            || r["worker"]["kind"] == "working"
            || r["state"] == "waiting_answer"
    };
    team.iter().any(working)
        || workers::records(data, id).iter().any(|r| {
            let row = row(&r.wid);
            // A mockup left from before the night waits on the user's eyes.
            let idle = row.is_some_and(|r| r["worker"]["kind"] == "needsYou");
            let paused = row.is_some_and(|r| r["worker"]["kind"] == "paused");
            !idle && !paused && !workers::over(data, id, &r.wid)
        })
}

/// Whether a job of its ended turns is still waited for. What listens on a port, shows a window or
/// is a test copy isn't: a server or an app left open never ends by itself.
fn jobs(row: &Value) -> bool {
    let list = |k: &str| row[k].as_array().into_iter().flatten();
    let open =
        |j: &Value| j["copy"].is_string() || j["ports"] != json!([]) || j["apps"] != json!([]);
    let running = list("watches").next().is_some() || !list("background").all(open);
    row["holding"] == true || (row["state"] == "idle_jobs" && running)
}

/// What its night needs now, if anything. Says how long to leave it while its row stays the same.
fn step(data: &Path, id: &str, row: &Value, team: &[Value]) -> io::Result<u64> {
    if waits_on_us(row) {
        return unstick(data, id, row);
    }
    let spec = core::load(data, id)?;
    let dir = &spec.dir;
    let (o, f) = (load(dir), core::fold(dir, true)?.fold);
    let state = row["state"].as_str().unwrap_or("");
    let Some(last) = f.last.as_ref().filter(|_| f.turn.is_none()) else {
        return Ok(2_000);
    };
    if !o.night() || row["rebirth"].is_string() || row["optimizing"] == true {
        return Ok(1_000);
    }
    if o.full {
        // What the night works on comes first: it never begins without.
        if o.tries.failed >= FAILURES {
            return finish(data, id, Some(LEVEL));
        }
        return match grant(data, id) {
            Ok(()) => Ok(0),
            Err(e) => failed(dir).and(Err(e)),
        };
    }
    let (now, ended) = (log::now_ms(), last["ts"].as_u64().unwrap_or(0));
    if !o.handed() {
        if let Some(why) = fatal(data, &spec, state, &f, ended) {
            return finish(data, id, Some(why));
        }
        if stuck(data, &spec, &o, &f)? {
            return Ok(0);
        }
    }
    if queue::takes(dir, None) {
        return Ok(1_000);
    }
    if team_works(data, id, team) {
        return Ok(5_000);
    }
    if o.handed() {
        return hand(data, id, &spec, &o);
    }
    let until = |due: u64| due.saturating_sub(now);
    let go = |act: &dyn Fn() -> io::Result<()>, due: u64| match until(due) {
        0 => act().map(|()| 5_000),
        wait => Ok(wait),
    };
    // 1, 2, 4, 8, then 15 minutes apart.
    let backoff = ended + (MINUTE << o.tries.failed.min(4)).min(15 * MINUTE);
    let turn = str_of(last, "id");
    let carry = || carry_on(data, id, &f, &turn, false, false);
    match state {
        "limited" | "out_of_credits" => {
            let due = match f.resets {
                Some(at) => at.max(ended) + MINUTE,
                None => ended + LIMIT_MS,
            };
            go(&carry, due)
        }
        // Its conversation can't be resumed: a fresh one, from the hand-off, on the same account.
        "unresumable" => go(
            &|| {
                let r = switching::switch_session(data, id, None, false, None, false)?;
                match r["ok"] == true {
                    true => Ok(()),
                    false => Err(io::Error::other(r["error"].to_string())),
                }
            },
            ended + MINUTE,
        ),
        "failed" if core::adapters::temporary(&str_of(last, "why")) => go(
            &|| {
                failed(dir)?;
                switching::reconnect::run(data, id, true).map(drop)
            },
            backoff,
        ),
        "failed" if o.tries.failed >= FAILURES => finish(data, id, Some(FAILING)),
        "failed" => go(&|| carry_on(data, id, &f, &turn, true, false), backoff),
        "idle" | "idle_jobs" | "stopped" => {
            let by = last["reason"]
                .as_str()
                .filter(|_| last["outcome"] == "stopped" && ended >= o.since);
            // Stopped or rewound by the user in the night: it's theirs till they go on.
            if by.is_some_and(|by| !matches!(by, "overnight" | "stall")) {
                return Ok(5_000);
            }
            if jobs(row) && now < ended + JOBS_MS {
                return Ok(5_000); // Looked at again soon: a server may only now be up.
            }
            let due = ended + SETTLE_MS;
            // Its one fix is over with its turn, whether or not it said so.
            match o.over.is_some() && f.cids.contains_key(&fix_cid(&o)) {
                true => go(&|| hand_over(dir), due),
                false => go(&carry, due),
            }
        }
        _ => Ok(5_000),
    }
}

/// A night handed over, on to its next step.
fn hand(data: &Path, id: &str, spec: &Spec, o: &Overnight) -> io::Result<u64> {
    match handover::next(data, id, spec, o)? {
        Next::Wait(ms) => Ok(ms),
        Next::End => finish(data, id, None),
        // Kept before its message goes, which starts with how the night stands.
        Next::Fix => change(&spec.dir, |o| {
            if o.night()
                && let Some(v) = &mut o.over
            {
                v.fixing = true;
                (o.tries.at, o.tries.same) = (log::now_ms(), 0);
            }
            Ok(0)
        }),
    }
}

fn finish(data: &Path, id: &str, why: Option<&str>) -> io::Result<u64> {
    change(&core::session_dir(data, id), |o| {
        if o.night() {
            end(data, id, o, false, why);
        }
        Ok(())
    })?;
    queue::wake::now();
    settle(data, id).map(|()| MINUTE)
}

fn failed(dir: &Path) -> io::Result<()> {
    change(dir, |o| {
        o.tries.failed += 1;
        Ok(())
    })
}

/// The id of the one message that sends back what's broken.
fn fix_cid(o: &Overnight) -> String {
    format!("fix{}", o.since)
}

/// Brigadier's own next message, under an id of its own: the parts to do, or what its one fix is of.
/// `fails`: the last turn failed, which says nothing of the work. `cut`: it was cut before it started.
fn carry_on(data: &Path, id: &str, f: &Fold, turn: &str, fails: bool, cut: bool) -> io::Result<()> {
    let dir = core::session_dir(data, id);
    let last = f.last.clone().unwrap_or_default();
    let o = load(&dir);
    let fix = o.over.is_some() && !f.cids.contains_key(&fix_cid(&o));
    let cid = match fix {
        true => fix_cid(&o),
        false => format!("on{}-{}", o.since, o.tries.sent + 1),
    };
    // Cut with a conversation before it (a hand-off's launch, or its resend cut again): the fresh
    // one gets the hand-off, from the record. shortcut: a resend's says rebirth for its reason.
    let (sw, from) = (&last["switch"], str_of(&last["switch"], "from_label"));
    let why = sw["why"].as_str().unwrap_or("rebirth");
    let mut text = match cut && !f.convs.is_empty() {
        true => core::handoff::renewal(&core::load(data, id)?, f, why, &last, &from)?,
        false => String::new(),
    };
    let plain = cut && text.is_empty(); // A hand-off says where it was.
    // A fix cut before it started may never have reached its agent: its list goes again.
    text += &words(&o, fix || cut, plain);
    let takes = || queue::takes(&dir, None);
    if !f.cids.contains_key(&cid) && !queue::own(data, id, turn, &cid, &text, true, &takes)? {
        return Ok(());
    }
    let ran = matches!(last["outcome"].as_str(), Some("done" | "stopped"));
    change(&dir, |o| {
        // Closed while the message was on its way, it counts for nothing.
        if o.night() {
            o.tries.sent += 1;
            let failed = if ran { 0 } else { o.tries.failed };
            o.tries.failed = failed + u32::from(fails);
        }
        Ok(())
    })
}

/// `list`: what's broken is said, not only that its fix goes on.
fn words(o: &Overnight, list: bool, cut: bool) -> String {
    let (first, fixing) = (o.tries.sent == 0, o.over.is_some());
    let mut say = vec![];
    if first {
        say.push("the night has started, on Full access: this job is yours".to_string());
    }
    if cut {
        say.push(CUT.into());
    } else if !first && !fixing {
        say.push("your turn ended before the job did".into());
    }
    let open: Vec<String> = o.open().into_iter().map(|at| o.part(at)).collect();
    say.push(match fixing {
        true if list => handover::fix(o),
        true => "go on with the fix, then run `brigadier overnight done`".into(),
        false => format!(
            "do these parts, then run `brigadier overnight done`: {}",
            open.join("; ")
        ),
    });
    let said: Vec<String> = (say.iter())
        .map(|s| s[..1].to_uppercase() + &s[1..])
        .collect();
    format!("[Brigadier: {}.]", said.join(". "))
}

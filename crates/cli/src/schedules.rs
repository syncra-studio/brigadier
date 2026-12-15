//! `schedule [list | add <json> | edit <id> <json> | on <id> | off <id> | run <id> | delete <id>]`:
//! scheduled chats, each a saved New chat and a time, kept in `schedules.json` in the data folder
//! across every project. The daemon's pass starts each one due as an ordinary new session, through
//! `start`'s own path, so every agent works. Times are the computer's local time. Every change
//! answers the whole list with a `rev` that only grows, so the app reconciles by id.

use crate::attach::book::opt;
use crate::tabs::terminal;
use crate::{arg, owner, queue, workers};
use brigadier_core::message::{self, notes};
use brigadier_core::{self as core, adapters, fold, projects, title};
use brigadier_frames::{log, procs, take_lock};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use std::{fs, io, thread};

const MIN: u64 = 60_000;
const DAY: u64 = 24 * 60 * MIN;
const RUNS: usize = 50;
const NAME_MAX: usize = 120;
/// Past this, a due time started late: the daemon was closed or the computer asleep.
const LATE: u64 = 2 * MIN;
/// How often the daemon's pass reads the list.
const EVERY: Duration = Duration::from_secs(5);
/// How long a run is quiet before its folder goes, and how often the quiet ones are looked at: one
/// kept for its changes may have landed since.
const QUIET: Duration = Duration::from_secs(5 * 60);
const GONE: &str = "Its project is gone, so it was turned off.";

/// When it runs, in local time: `time` "HH:MM", `days` 0 (Sunday) to 6, `at` unix ms.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum When {
    Once { at: u64 },
    Hourly { minute: u32 },
    Daily { time: String },
    Weekdays { time: String },
    Weekly { days: Vec<u8>, time: String },
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct Run {
    due: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ran: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    session: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Schedule {
    id: String,
    name: String,
    on: bool,
    when: When,
    next: Option<u64>,
    start: Vec<String>,
    #[serde(default)]
    runs: Vec<Run>,
}

impl Schedule {
    fn record(&mut self, run: Run) {
        self.runs.insert(0, run);
        self.runs.truncate(RUNS);
    }

    /// Its project, when it names one that's gone or going.
    fn project_gone(&self, data: &Path) -> bool {
        opt(&self.start, "--project")
            .is_some_and(|p| projects::get(data, p).map_or(true, |p| p.removing))
    }

    fn turn_off(&mut self) {
        self.on = false;
        self.next = None;
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Saved {
    #[serde(default)]
    rev: u64,
    #[serde(default)]
    schedules: Vec<Schedule>,
}

/// `add`'s and `edit`'s JSON: what's given changes.
#[derive(Deserialize)]
struct Given {
    name: Option<String>,
    when: Option<When>,
    start: Option<Vec<String>>,
}

fn local(ms: u64) -> libc::tm {
    core::os::local_time((ms / 1000) as i64)
}

/// "HH:MM" as minutes into the day.
fn minutes(time: &str) -> Option<u32> {
    let (h, m) = time.split_once(':')?;
    let (h, m): (u32, u32) = (h.parse().ok()?, m.parse().ok()?);
    (h < 24 && m < 60).then_some(h * 60 + m)
}

/// The first due time after `from` (ms). A day's time the clocks skip runs at the first minute
/// after it; one they pass twice runs the first time only.
fn next_after(when: &When, from: u64) -> Option<u64> {
    let first = from / MIN * MIN + MIN;
    let (target, days) = match when {
        When::Once { at } => return (*at > from).then_some(*at),
        When::Hourly { minute } => {
            return (0..3 * 60)
                .map(|i| first + i * MIN)
                .find(|m| local(*m).tm_min as u32 == *minute);
        }
        When::Daily { time } => (minutes(time)?, [true; 7]),
        When::Weekdays { time } => (minutes(time)?, [false, true, true, true, true, true, false]),
        When::Weekly { days, time } => {
            let mut on = [false; 7];
            days.iter().for_each(|d| on[*d as usize % 7] = true);
            (minutes(time)?, on)
        }
    };
    let hm = |t: &libc::tm| (t.tm_hour * 60 + t.tm_min) as u32;
    let day = |t: &libc::tm| (t.tm_year, t.tm_yday);
    let start = local(from);
    let mut prev = local(first - MIN);
    for i in 0..9 * 24 * 60 {
        let m = first + i * MIN;
        let now = local(m);
        let reached = hm(&now) >= target && (day(&prev) != day(&now) || hm(&prev) < target);
        let had = day(&now) == day(&start) && hm(&start) >= target;
        if reached && !had && days[now.tm_wday as usize % 7] {
            return Some(m);
        }
        prev = now;
    }
    None
}

/// The newest due time at or before `now`, from `next`, the first one missed.
fn newest(when: &When, next: u64, now: u64) -> u64 {
    let mut due = next;
    if now.saturating_sub(due) > 8 * DAY {
        due = next_after(when, now - 8 * DAY)
            .filter(|d| *d <= now)
            .unwrap_or(due);
    }
    while let Some(n) = next_after(when, due).filter(|n| *n <= now) {
        due = n;
    }
    due
}

fn check_when(when: When) -> io::Result<When> {
    let bad = |what: &str| io::Error::other(format!("Pick a {what}."));
    let time = |t: &String| minutes(t).map(|_| ()).ok_or_else(|| bad("time as HH:MM"));
    match when {
        When::Once { at } if at <= log::now_ms() => {
            return Err(io::Error::other("Pick a time that's still to come."));
        }
        When::Hourly { minute } if minute >= 60 => return Err(bad("minute from 0 to 59")),
        When::Daily { time: ref t } | When::Weekdays { time: ref t } => time(t)?,
        When::Weekly { mut days, time: t } => {
            time(&t)?;
            days.sort_unstable();
            days.dedup();
            if days.is_empty() || days.iter().any(|d| *d > 6) {
                return Err(bad("day or more"));
            }
            return Ok(When::Weekly { days, time: t });
        }
        _ => {}
    }
    Ok(when)
}

/// `start`'s options as Home sends them, without its session's own; a run gets a fresh id and
/// command id. A draft's files would be taken by the first run, so they're refused.
fn check_start(start: Vec<String>) -> io::Result<Vec<String>> {
    let mut out = vec![];
    let mut each = start.into_iter();
    while let Some(a) = each.next() {
        match a.as_str() {
            "--home" | "--cid" => drop(each.next()),
            "--carry-tabs" => {}
            "--text" => out.extend([a].into_iter().chain(each.next())),
            _ => out.push(a),
        }
    }
    if out.first().is_some_and(|a| !a.starts_with("--")) {
        return Err(io::Error::other(
            "start takes options only, not a session id",
        ));
    }
    if opt(&out, "--text").is_none_or(|t| t.trim().is_empty()) {
        return Err(io::Error::other("A scheduled chat needs a message."));
    }
    if let Some(parts) = opt(&out, "--parts") {
        let parts: Value =
            serde_json::from_str(parts).map_err(|e| io::Error::other(format!("bad parts: {e}")))?;
        if !message::ids(&parts).is_empty() || !notes::kept(&parts).is_empty() {
            return Err(io::Error::other(
                "A scheduled chat can't carry attached files. Remove them and save it again.",
            ));
        }
    }
    Ok(out)
}

fn named(name: Option<String>, start: &[String]) -> String {
    let name: String = (name.unwrap_or_default().split_whitespace())
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(NAME_MAX)
        .collect();
    if name.is_empty() {
        title::from(opt(start, "--text").unwrap_or_default())
    } else {
        name
    }
}

fn read(data: &Path) -> io::Result<Saved> {
    match fs::read(data.join("schedules.json")) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes).unwrap_or_default()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Saved::default()),
        Err(e) => Err(e),
    }
}

fn save(data: &Path, saved: &mut Saved) -> io::Result<()> {
    saved.rev += 1;
    fs::create_dir_all(data)?;
    core::write_atomic(
        &data.join("schedules.json"),
        &serde_json::to_vec_pretty(saved)?,
    )
}

fn reply(saved: &Saved) -> Value {
    json!({"ok": true, "rev": saved.rev, "schedules": saved.schedules})
}

/// Changes the list under its lock and saves it when `f` says it changed.
fn change<T>(data: &Path, f: impl FnOnce(&mut Saved) -> io::Result<(bool, T)>) -> io::Result<T> {
    let _lock = projects::lock(data, "schedules.lock")?;
    let mut saved = read(data)?;
    let (changed, out) = f(&mut saved)?;
    if changed {
        save(data, &mut saved)?;
    }
    Ok(out)
}

fn find<'a>(saved: &'a mut Saved, id: &str) -> io::Result<&'a mut Schedule> {
    (saved.schedules.iter_mut())
        .find(|s| s.id == id)
        .ok_or_else(|| io::Error::other("That schedule is gone."))
}

fn new_session(data: &Path) -> String {
    loop {
        let id = format!("s-{}", &adapters::uuid()[..8]);
        if !core::session_dir(data, &id).exists() {
            return id;
        }
    }
}

/// Starts run `sid` of schedule `id` through `start`'s own path, and records on the run why it
/// couldn't. Says the error.
fn launch(data: &Path, id: &str, sid: &str, due: u64, start: &[String]) -> Option<String> {
    let tag = format!("schedule={id}"); // its row's `schedule`
    let args: Vec<String> = (["start", sid, "--opt", &tag].map(String::from).into_iter())
        .chain(start.iter().cloned())
        .collect();
    let error = match crate::run(data, &args) {
        Ok(r) if r["ok"] == false => Some(
            (r["message"].as_str().or(r["error"].as_str()))
                .unwrap_or("It couldn't start.")
                .to_string(),
        ),
        Ok(_) => None,
        Err(e) => Some(e.to_string()),
    };
    crate::queue::wake::now();
    if error.is_none() {
        let _ = core::spaces::land(data, sid, id);
    }
    let error = error?;
    let made = core::session_dir(data, sid).join("session.json").exists();
    let _ = change(data, |saved| {
        let run = (saved.schedules.iter_mut())
            .find(|s| s.id == id)
            .and_then(|s| {
                (s.runs.iter_mut()).find(|r| r.due == due && r.session.as_deref() == Some(sid))
            });
        let Some(run) = run else {
            return Ok((false, ()));
        };
        run.error = Some(error.clone());
        if !made {
            run.session = None;
        }
        Ok((true, ()))
    });
    Some(error)
}

/// The daemon's pass: each schedule due starts its run off the daemon's loop, recorded first so it
/// never runs twice. Due times missed while it was closed or the computer slept run once, the
/// newest only.
pub fn pass(data: &Path) {
    // The daemon's first pass, and its last.
    static SEEN: Mutex<Option<(u64, Option<Instant>)>> = Mutex::new(None);
    let now = log::now_ms();
    let started = {
        let mut seen = SEEN.lock().unwrap();
        let (started, last) = seen.get_or_insert((now, None));
        if last.is_some_and(|l| l.elapsed() < EVERY) {
            return;
        }
        *last = Some(Instant::now());
        *started
    };
    let due = change(data, |saved| {
        let mut all = None;
        let mut starts = vec![];
        let mut changed = false;
        for s in saved.schedules.iter_mut().filter(|s| s.on) {
            let Some(next) = s.next.filter(|n| *n <= now) else {
                continue;
            };
            changed = true;
            let due = newest(&s.when, next, now);
            s.next = match s.when {
                When::Once { .. } => None,
                _ => next_after(&s.when, due),
            };
            s.on = s.next.is_some();
            if s.project_gone(data) {
                s.turn_off();
                s.record(Run {
                    due,
                    error: Some(GONE.into()),
                    ..Default::default()
                });
                continue;
            }
            let last = s.runs.iter().find_map(|r| r.session.clone());
            let all = all.get_or_insert_with(procs::all);
            if last.is_some_and(|sid| crate::sessions::working(data, &sid, all)) {
                s.record(Run {
                    due,
                    note: Some("working".into()),
                    ..Default::default()
                });
                continue;
            }
            let late = now.saturating_sub(due) > LATE;
            let note = late.then_some(if due < started { "closed" } else { "asleep" });
            let sid = new_session(data);
            s.record(Run {
                due,
                ran: Some(now),
                session: Some(sid.clone()),
                note: note.map(String::from),
                error: None,
            });
            starts.push((s.id.clone(), sid, due, s.start.clone()));
        }
        Ok((changed, starts))
    });
    match due {
        Ok(due) => {
            for (id, sid, due, start) in due {
                let data = data.to_path_buf();
                thread::spawn(move || launch(&data, &id, &sid, due, &start));
            }
        }
        Err(e) => eprintln!("brigadierd: schedules: {e}"),
    }
}

/// The daemon's other pass: each quiet run with nothing to keep gives its worktree up, judged by its
/// row, then again under a send's locks.
pub fn tidy(data: &Path, rows: &BTreeMap<String, Value>) {
    static LAST: Mutex<Option<Instant>> = Mutex::new(None);
    static TIDYING: Mutex<()> = Mutex::new(());
    let mut last = LAST.lock().unwrap();
    if last.is_some_and(|l| l.elapsed() < QUIET) {
        return;
    }
    *last = Some(Instant::now());
    let empty = |v: &Value| v.as_array().is_none_or(|l| l.is_empty());
    let quiet = |row: &Value| {
        !row["schedule"].is_null()
            && row["archived"].is_null()
            && OVER.contains(&row["state"].as_str().unwrap_or(""))
            && !matches!(row["mark"].as_str(), Some("needs" | "working"))
            && row["holding"] != true
            && row["optimizing"] != true
            // Resume and these go on by themselves, without a send to bring the folder back.
            && row["resumable"] != true
            && ["reset", "rebirth", "reconnect", "queue"].iter().all(|k| row[k].is_null())
            && ["background", "arriving"].iter().all(|k| empty(&row[k]))
    };
    let ids: Vec<String> = (rows.iter().filter(|(_, row)| quiet(row)))
        .map(|(id, _)| id.clone())
        .collect();
    let data = data.to_path_buf();
    thread::spawn(move || {
        let Ok(_one) = TIDYING.try_lock() else {
            return;
        };
        for id in ids {
            if let Err(e) = give_up(&data, &id) {
                eprintln!("brigadierd: freeing scheduled run {id}'s folder: {e}");
            }
        }
    });
}

/// States a run is over in.
const OVER: [&str; 3] = ["idle", "stopped", "failed"];

/// Stops run `id`'s idle agent and frees its worktree, unless something runs in it, will wake it or
/// would be lost. Its next message or terminal brings the folder back (`workers::bring_back`).
fn give_up(data: &Path, id: &str) -> io::Result<()> {
    let dir = core::session_dir(data, id);
    if !core::worktrees::present(&dir) {
        return Ok(());
    }
    // Taken only if free, in a send's order: no turn starts meanwhile.
    let Some(_queue) = take_lock(&dir.join("queue.lock"))? else {
        return Ok(());
    };
    let Some(_fence) = take_lock(&dir.join("worktree.lock"))? else {
        return Ok(());
    };
    let spec = core::load(data, id)?;
    let f = core::fold(&dir, true)?.fold;
    let live = fold::live(&f, owner::state(data, id), &dir, &procs::all());
    let quiet = fs::metadata(dir.join("log"))?.modified()?.elapsed();
    let held = core::session::closed(&dir).is_some()
        || live.owner == fold::Owner::Frozen
        || !OVER.contains(&fold::status(&f, &live)["state"].as_str().unwrap_or(""))
        || !f.turn.is_none()
        || f.pending.wakes()
        || !f.agents.is_empty()
        || (live.jobs, live.left.len()) != (0, 0)
        || !queue::row(&dir).is_null()
        // A worker's result goes to it without bringing its folder back.
        || !workers::records(data, id).is_empty()
        || !terminal::terminals(data, id).is_empty()
        || terminal::running(data, id)
        || core::overnight::load(&dir).night()
        || crate::computer::holds(id)
        || quiet.is_ok_and(|q| q < QUIET);
    if held || !core::session::freeable(data, &spec) {
        return Ok(());
    }
    if live.child.is_some() {
        let stop = || owner::call(data, id, json!({"op": "stop", "by": "idle"}));
        let Some(stopped) = crate::browser::unless_acting(id, stop) else {
            return Ok(());
        };
        stopped?;
    }
    core::session::free_finished(data, &spec).map(drop)
}

/// Schedule `id`'s project and its runs' chats, for a folder made to keep them.
pub fn runs_of(data: &Path, id: &str) -> io::Result<(Option<String>, Vec<String>)> {
    let mut saved = read(data)?;
    let s = find(&mut saved, id)?;
    let runs = s.runs.iter().filter_map(|r| r.session.clone()).collect();
    Ok((opt(&s.start, "--project").map(String::from), runs))
}

pub fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    let cmd = args.get(1).map_or("list", String::as_str);
    let now = log::now_ms();
    if cmd == "run" {
        let id = arg(args, 2)?;
        let ready = change(data, |saved| {
            let s = find(saved, id)?;
            if s.project_gone(data) {
                s.turn_off();
                s.record(Run {
                    due: now,
                    error: Some(GONE.into()),
                    ..Default::default()
                });
                return Ok((true, None));
            }
            let sid = new_session(data);
            s.record(Run {
                due: now,
                ran: Some(now),
                session: Some(sid.clone()),
                ..Default::default()
            });
            Ok((true, Some((sid, s.start.clone()))))
        })?;
        if let Some((sid, start)) = ready {
            launch(data, id, &sid, now, &start);
        }
        return Ok(reply(&read(data)?));
    }
    if cmd == "list" {
        return Ok(reply(&read(data)?));
    }
    change(data, |saved| {
        match cmd {
            "add" => {
                let given: Given = serde_json::from_str(arg(args, 2)?)
                    .map_err(|e| io::Error::other(format!("bad schedule: {e}")))?;
                let when = check_when(given.when.ok_or_else(|| io::Error::other("Pick when."))?)?;
                let start = check_start(given.start.unwrap_or_default())?;
                saved.schedules.push(Schedule {
                    id: format!("sch-{}", &adapters::uuid()[..8]),
                    name: named(given.name, &start),
                    on: true,
                    next: next_after(&when, now),
                    when,
                    start,
                    runs: vec![],
                });
            }
            "edit" => {
                let given: Given = serde_json::from_str(arg(args, 3)?)
                    .map_err(|e| io::Error::other(format!("bad schedule: {e}")))?;
                let s = find(saved, arg(args, 2)?)?;
                if let Some(start) = given.start {
                    s.start = check_start(start)?;
                }
                if let Some(when) = given.when {
                    s.when = check_when(when)?;
                    if s.on {
                        s.next = next_after(&s.when, now);
                    }
                }
                if given.name.is_some() {
                    s.name = named(given.name, &s.start);
                }
            }
            "on" => {
                let s = find(saved, arg(args, 2)?)?;
                s.next = next_after(&s.when, now);
                if s.next.is_none() {
                    return Err(io::Error::other("Its time has passed. Pick a new one."));
                }
                s.on = true;
            }
            "off" => find(saved, arg(args, 2)?)?.turn_off(),
            // Its chats stay.
            "delete" => {
                let id = arg(args, 2)?;
                saved.schedules.retain(|s| s.id != id);
            }
            other => {
                return Err(io::Error::other(format!(
                    "unknown schedule command {other:?}"
                )));
            }
        }
        Ok((true, ()))
    })?;
    Ok(reply(&read(data)?))
}

/// Whether schedule `id` is still there; a list that can't be read says yes.
pub fn kept(data: &Path, id: &str) -> bool {
    read(data).map_or(true, |saved| saved.schedules.iter().any(|s| s.id == id))
}

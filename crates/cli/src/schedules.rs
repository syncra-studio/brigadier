//! `schedule [list | add <json> | edit <id> <json> | on|off|archive|unarchive|run|delete <id>]`:
//! scheduled chats, each a saved New chat and a time, kept in `schedules.json` in the data folder
//! across every project. The daemon's pass starts each one due as an ordinary new session, or as
//! the next message of the one chat its runs share, so every agent works. Times are the computer's local time. Every change
//! answers the whole list with a `rev` that only grows, so the app reconciles by id.

use crate::arg;
use crate::attach::book::opt;
use brigadier_core::message::{self, notes};
use brigadier_core::{self as core, adapters, projects, title};
use brigadier_frames::{log, procs};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::Path;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};
use std::{fs, io};

pub(crate) mod agent;
mod away;
mod runs;
mod tidy;
pub mod wake;
pub use away::{decide, unattended};
use runs::{Run, launch, launch_all, settle};
pub use runs::{limits, runs_of};
pub use tidy::tidy;

pub(crate) const MIN: u64 = 60_000;
const DAY: u64 = 24 * 60 * MIN;
const RUNS: usize = 50;
const NAME_MAX: usize = 120;
/// Past this, a due time started late: the daemon was closed or the computer asleep.
const LATE: u64 = 2 * MIN;
/// How often the daemon's pass reads the list.
const EVERY: Duration = Duration::from_secs(5);
const GONE: &str = "Its project is gone, so it was turned off.";

/// When it runs, in local time: `time` "HH:MM", `days` 0 (Sunday) to 6, `at` unix ms; `every`
/// each `hours` hours from midnight, `monthly` on `day` 1 to 28.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum When {
    Once { at: u64 },
    Hourly { minute: u32 },
    Every { hours: u32, minute: u32 },
    Daily { time: String },
    Weekdays { time: String },
    Weekly { days: Vec<u8>, time: String },
    Monthly { day: u32, time: String },
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Schedule {
    id: String,
    name: String,
    on: bool,
    when: When,
    next: Option<u64>,
    start: Vec<String>,
    /// Its runs go on in one chat, `chat` since the first made it.
    #[serde(default)]
    same: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    chat: Option<String>,
    /// Minutes a run may work, its waits on the user left out, before it's stopped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    limit: Option<u64>,
    /// Minutes a run's question waits before it's told to decide itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    decide: Option<u64>,
    #[serde(default)]
    runs: Vec<Run>,
    /// Out of the sidebar and never run, its `on` kept for when it's back; `on` brings it back.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    archived: bool,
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
    same: Option<bool>,
    /// Minutes; 0 takes it off.
    limit: Option<u64>,
    decide: Option<u64>,
}

/// Minutes given, 0 for none.
fn minutes_of(n: u64) -> io::Result<Option<u64>> {
    match n {
        0 => Ok(None),
        1..=1440 => Ok(Some(n)),
        _ => Err(io::Error::other("Pick minutes from 1 to 1440.")),
    }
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
    let all = [true; 7];
    let (targets, days, month, look) = match when {
        When::Once { at } => return (*at > from).then_some(*at),
        When::Hourly { minute } => {
            return (0..3 * 60)
                .map(|i| first + i * MIN)
                .find(|m| local(*m).tm_min as u32 == *minute);
        }
        When::Every { hours, minute } => {
            let each = (0..24).step_by((*hours).max(1) as usize);
            (each.map(|h| h * 60 + minute).collect(), all, None, 2)
        }
        When::Daily { time } => (vec![minutes(time)?], all, None, 9),
        When::Weekdays { time } => {
            let on = [false, true, true, true, true, true, false];
            (vec![minutes(time)?], on, None, 9)
        }
        When::Weekly { days, time } => {
            let mut on = [false; 7];
            days.iter().for_each(|d| on[*d as usize % 7] = true);
            (vec![minutes(time)?], on, None, 9)
        }
        When::Monthly { day, time } => (vec![minutes(time)?], all, Some(*day as i32), 32),
    };
    let hm = |t: &libc::tm| (t.tm_hour * 60 + t.tm_min) as u32;
    let day = |t: &libc::tm| (t.tm_year, t.tm_yday);
    let start = local(from);
    let mut prev = local(first - MIN);
    for i in 0..look * 24 * 60 {
        let m = first + i * MIN;
        let now = local(m);
        let reached = |t: u32| hm(&now) >= t && (day(&prev) != day(&now) || hm(&prev) < t);
        let had = |t: u32| day(&now) == day(&start) && hm(&start) >= t;
        let on = days[now.tm_wday as usize % 7] && month.is_none_or(|d| d == now.tm_mday);
        if on && targets.iter().any(|t| reached(*t) && !had(*t)) {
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
        When::Hourly { minute } | When::Every { minute, .. } if minute >= 60 => {
            return Err(bad("minute from 0 to 59"));
        }
        When::Every { hours, .. } if !(2..=12).contains(&hours) => {
            return Err(bad("number of hours from 2 to 12"));
        }
        When::Monthly { day, .. } if !(1..=28).contains(&day) => {
            return Err(bad("day of the month from 1 to 28"));
        }
        When::Daily { time: ref t }
        | When::Weekdays { time: ref t }
        | When::Monthly { time: ref t, .. } => time(t)?,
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

/// `start`'s options without what each run is told: the chat they make.
fn setup(start: &[String]) -> Vec<&String> {
    let told = |a: &String| a == "--text" || a == "--parts";
    (start.iter().enumerate())
        .filter(|(i, a)| !told(a) && (*i == 0 || !told(&start[i - 1])))
        .map(|(_, a)| a)
        .collect()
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

/// The daemon's pass: each schedule due starts its run off the daemon's loop, recorded first so it
/// never runs twice. Due times missed while it was closed or the computer slept run once, the
/// newest only.
pub fn pass(data: &Path) {
    // The daemon's first pass, and its last.
    static SEEN: Mutex<Option<(u64, Option<Instant>)>> = Mutex::new(None);
    let now = log::now_ms();
    let started = {
        let mut seen = SEEN.lock().unwrap_or_else(PoisonError::into_inner);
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
        for s in saved.schedules.iter_mut().filter(|s| s.on && !s.archived) {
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
            starts.push(s.begin(data, due, now, note));
        }
        Ok((changed, starts))
    });
    match due {
        Ok(due) => launch_all(data, due),
        Err(e) => eprintln!("brigadierd: schedules: {e}"),
    }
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
            let busy = |sid: &String| crate::sessions::working(data, sid, &procs::all());
            if s.same && s.chat.as_ref().is_some_and(busy) {
                return Err(io::Error::other(
                    "Its chat is still working on the last run.",
                ));
            }
            Ok((true, Some(s.begin(data, now, now, None))))
        })?;
        if let Some(ready) = ready {
            launch(data, &ready);
        }
        return Ok(reply(&read(data)?));
    }
    if cmd == "list" {
        settle(data)?;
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
                    same: given.same.unwrap_or_default(),
                    chat: None,
                    limit: given.limit.map_or(Ok(None), minutes_of)?,
                    decide: given.decide.map_or(Ok(None), minutes_of)?,
                    runs: vec![],
                    archived: false,
                });
            }
            "edit" => {
                let given: Given = serde_json::from_str(arg(args, 3)?)
                    .map_err(|e| io::Error::other(format!("bad schedule: {e}")))?;
                let s = find(saved, arg(args, 2)?)?;
                if let Some(start) = given.start {
                    let start = check_start(start)?;
                    // Its one chat was made with the old setup: the next run makes another.
                    if setup(&start) != setup(&s.start) {
                        s.chat = None;
                    }
                    s.start = start;
                }
                if let Some(when) = given.when {
                    s.when = check_when(when)?;
                    if s.on {
                        s.next = next_after(&s.when, now);
                    }
                }
                s.same = given.same.unwrap_or(s.same);
                if let Some(n) = given.limit {
                    s.limit = minutes_of(n)?;
                }
                if let Some(n) = given.decide {
                    s.decide = minutes_of(n)?;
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
                (s.on, s.archived) = (true, false);
            }
            "off" => find(saved, arg(args, 2)?)?.turn_off(),
            "archive" => find(saved, arg(args, 2)?)?.archived = true,
            // Its time is worked out again: what it missed while archived doesn't run.
            "unarchive" => {
                let s = find(saved, arg(args, 2)?)?;
                s.archived = false;
                if s.on {
                    s.next = next_after(&s.when, now);
                    s.on = s.next.is_some();
                }
            }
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

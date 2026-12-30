//! `schedule [list | add <json> [--after <id>] | edit <id> <json> | on|off|archive|unarchive|run <id>
//! | next <when json> | holds <id> | forget <id> <due>… | delete <id> [--by <chat>] [--chats [--unmerged <chat>]…]]`:
//! scheduled chats, each a saved New chat and a time, kept in `schedules.json` in the data folder
//! across every project. The daemon's pass starts each one due as an ordinary new session, or as
//! the next message of the one chat its runs share, so every agent works. Times are the computer's local time. Every change
//! answers the whole list with a `rev` that only grows, so the app reconciles by id.

use crate::arg;
use crate::attach::book::opt;
use brigadier_core::message::{self, notes};
use brigadier_core::{self as core, projects, title};
use brigadier_frames::system;
use brigadier_frames::{log, procs};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::Path;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};
use std::{fs, io};

pub(crate) mod agent;
mod away;
pub(crate) mod card;
mod holds;
mod runs;
mod tidy;
pub mod wake;
mod when;
pub use away::{decide, unattended};
use runs::{Run, launch, launch_all, settle};
pub use runs::{limits, runs_of};
pub use tidy::tidy;
use when::{When, check_when, local, newest, next_after};

pub(crate) const MIN: u64 = 60_000;
const DAY: u64 = 24 * 60 * MIN;
const RUNS: usize = 50;
const NAME_MAX: usize = 120;
/// Past this, a due time started late: the daemon was closed or the computer asleep.
const LATE: u64 = 2 * MIN;
/// How often the daemon's pass reads the list.
const EVERY: Duration = Duration::from_secs(5);
const GONE: &str = "Its project is gone, so it was turned off.";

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
    /// `add`'s, made by the app, so what it shows at once is the one saved; the same again adds nothing.
    id: Option<String>,
    on: Option<bool>,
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

/// `start`'s options as Home sends them, without its session's own; a run gets a fresh id and
/// command id. A draft's files would be taken by the first run, so they're refused.
fn check_start(start: Vec<String>) -> io::Result<Vec<String>> {
    let mut out = vec![];
    let mut each = start.into_iter();
    while let Some(a) = each.next() {
        match a.as_str() {
            "--home" | "--cid" | "--opt" => drop(each.next()),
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
            let one = s.chat.clone().filter(|_| s.same);
            let same = one.is_some();
            let last = one.or_else(|| s.runs.iter().find_map(Run::chat));
            let all = all.get_or_insert_with(procs::all);
            if last.is_some_and(|sid| away::busy(data, &sid, same, all)) {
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
            let busy = |sid: &String| away::busy(data, sid, true, &procs::all());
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
    if cmd == "holds" {
        let s = read(data)?
            .schedules
            .into_iter()
            .find(|s| args.get(2) == Some(&s.id));
        return Ok(json!({"ok": true, "chats": s.map_or(vec![], |s| holds::holds(data, &s))}));
    }
    // When one not saved yet would first run, for the form.
    if cmd == "next" {
        let when = serde_json::from_str(arg(args, 2)?)
            .map_err(|e| io::Error::other(format!("bad when: {e}")))?;
        return Ok(json!({"ok": true, "next": next_after(&check_when(when)?, now)}));
    }
    let (mut repick, mut gone) = (None, None);
    change(data, |saved| {
        match cmd {
            "add" => {
                let given: Given = serde_json::from_str(arg(args, 2)?)
                    .map_err(|e| io::Error::other(format!("bad schedule: {e}")))?;
                let when = check_when(given.when.ok_or_else(|| io::Error::other("Pick when."))?)?;
                let start = check_start(given.start.unwrap_or_default())?;
                let id = (given.id).unwrap_or_else(|| format!("sch-{}", &system::uuid()[..8]));
                core::check_id(&id)?;
                if saved.schedules.iter().any(|s| s.id == id) {
                    return Ok((false, ()));
                }
                let after = crate::flag(args, "--after");
                let at = saved.schedules.iter().position(|s| Some(&*s.id) == after);
                let on = given.on.unwrap_or(true);
                let new = Schedule {
                    id,
                    name: named(given.name, &start),
                    on,
                    next: next_after(&when, now).filter(|_| on),
                    when,
                    start,
                    same: given.same.unwrap_or_default(),
                    chat: None,
                    limit: given.limit.map_or(Ok(None), minutes_of)?,
                    decide: given.decide.map_or(Ok(None), minutes_of)?,
                    runs: vec![],
                    archived: false,
                };
                saved.schedules.insert(at.map_or(0, |i| i + 1), new);
            }
            "edit" => {
                let given: Given = serde_json::from_str(arg(args, 3)?)
                    .map_err(|e| io::Error::other(format!("bad schedule: {e}")))?;
                let s = find(saved, arg(args, 2)?)?;
                if let Some(start) = given.start {
                    let start = check_start(start)?;
                    // Its one chat stays where it was made: elsewhere, the next run makes another.
                    if runs::place(&start) != runs::place(&s.start) {
                        s.chat = None;
                    }
                    let was = std::mem::replace(&mut s.start, start.clone());
                    repick = s.chat.clone().map(|chat| (chat, was, start));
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
            "archive" | "unarchive" => find(saved, arg(args, 2)?)?.archive(cmd == "archive", now),
            // Single runs off its list, by when they were due; their chats stay.
            "forget" => {
                let s = find(saved, arg(args, 2)?)?;
                s.runs.retain(|r| !args[3..].contains(&r.due.to_string()));
            }
            // Its chats stay, but with `--chats`; a run going on stops, but `--by`'s own.
            "delete" => {
                let id = arg(args, 2)?;
                let at = saved.schedules.iter().position(|s| s.id == id);
                gone = at.map(|i| saved.schedules.remove(i));
            }
            other => {
                return Err(io::Error::other(format!(
                    "unknown schedule command {other:?}"
                )));
            }
        }
        Ok((true, ()))
    })?;
    if let Some((chat, was, start)) = repick {
        runs::repick(data, &chat, &was, &start)?;
    }
    // Off the list first: no run starts in a chat on its way out.
    if let Some(s) = gone {
        let deleted = match crate::has(args, "--chats") {
            true => holds::delete_chats(data, &s, args),
            false => Ok(()),
        };
        holds::stop_runs(data, &s, crate::flag(args, "--by"))?;
        deleted?;
    }
    Ok(reply(&read(data)?))
}

/// Whether schedule `id` is still there; a list that can't be read says yes.
pub fn kept(data: &Path, id: &str) -> bool {
    read(data).map_or(true, |saved| saved.schedules.iter().any(|s| s.id == id))
}

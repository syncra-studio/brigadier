//! A schedule's runs: each started in a chat of its own or sent to the schedule's one chat, and
//! what came of it once its turn is over.

use super::{MIN, Schedule, change, opt, read};
use brigadier_core::{self as core, fold::Fold};
use brigadier_frames::system;
use brigadier_frames::{log, procs};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Instant;
use std::{io, thread};

impl Schedule {
    /// Out of the sidebar and never run, or back; back on, its time is worked out again, so what
    /// it missed while archived doesn't run.
    pub(super) fn archive(&mut self, archived: bool, now: u64) {
        self.archived = archived;
        if archived {
            self.next = None;
        } else if self.on {
            self.next = super::next_after(&self.when, now);
            self.on = self.next.is_some();
        }
    }
}

/// What's kept of a reply: more than a row's one line shows.
const SAID: usize = 400;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub(super) struct Run {
    pub due: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ran: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Its turn in that chat; none on a run from before turns were kept.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn: Option<String>,
    /// How that turn ended, the start of its last reply or why it failed, and how long it took
    /// (ms), less its waits on the user.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub how: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub said: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub took: Option<u64>,
}

impl Run {
    /// The chat its own turn went to; none for the chat that set the schedule up.
    pub fn chat(&self) -> Option<String> {
        self.turn.as_ref().and(self.session.clone())
    }
}

/// A run recorded and ready to start.
pub(super) struct Ready {
    id: String,
    sid: String,
    turn: String,
    start: Vec<String>,
    /// Goes to the chat the last one ran in.
    again: bool,
}

impl Schedule {
    /// Records a run due at `due` and started `now`, in its one chat while that's there.
    pub(super) fn begin(&mut self, data: &Path, due: u64, now: u64, note: Option<&str>) -> Ready {
        let there = |sid: &String| {
            let dir = core::session_dir(data, sid);
            dir.join("session.json").exists() && !dir.join("archived").exists()
        };
        let kept = self.chat.take().filter(|sid| self.same && there(sid));
        let again = kept.is_some();
        let sid = kept.unwrap_or_else(|| new_session(data));
        self.chat = self.same.then(|| sid.clone());
        let turn = crate::control::new_cid();
        self.record(Run {
            due,
            ran: Some(now),
            session: Some(sid.clone()),
            note: note.map(String::from),
            turn: Some(turn.clone()),
            ..Default::default()
        });
        Ready {
            id: self.id.clone(),
            sid,
            turn,
            start: self.start.clone(),
            again,
        }
    }
}

fn new_session(data: &Path) -> String {
    loop {
        let id = format!("s-{}", &system::uuid()[..8]);
        if !core::session_dir(data, &id).exists() {
            return id;
        }
    }
}

/// The options that only pick who works in a chat, what it's told, or its space, which a run's chat
/// leaves for Scheduled; the rest say where it is.
const TOLD: [&str; 8] = [
    "--text",
    "--parts",
    "--backend",
    "--model",
    "--effort",
    "--account",
    "--level",
    "--space",
];

/// `start`'s options that say where its chat works.
pub(super) fn place(start: &[String]) -> Vec<&String> {
    let told = |a: &String| TOLD.contains(&a.as_str());
    (start.iter().enumerate())
        .filter(|(i, a)| !told(a) && *a != "--fast" && (*i == 0 || !told(&start[i - 1])))
        .map(|(_, a)| a)
        .collect()
}

/// Moves a schedule's one chat to the model and level an edit picked, as their pickers do. One that
/// can't take them is let go: the next run makes another.
pub(super) fn repick(data: &Path, chat: &str, was: &[String], now: &[String]) -> io::Result<()> {
    let differ = |keys: &[&str]| keys.iter().any(|k| opt(was, k) != opt(now, k));
    let fast = |a: &[String]| a.iter().any(|a| a == "--fast");
    let op = crate::control::new_cid();
    let took = |args: Vec<&str>| {
        let args: Vec<String> = args.into_iter().map(String::from).collect();
        crate::run(data, &args).is_ok_and(|r| r["ok"] == true)
    };
    let model = || {
        let (Some(b), Some(m)) = (opt(now, "--backend"), opt(now, "--model")) else {
            return false;
        };
        let mut args = vec!["set", chat, "--agent", b, "--model", m, "--op", &op];
        for k in ["--effort", "--account"] {
            args.extend(opt(now, k).into_iter().flat_map(|v| [k, v]));
        }
        args.extend(fast(now).then_some("--fast"));
        took(args)
    };
    let level = || opt(now, "--level").is_some_and(|l| took(vec!["level", chat, l, "--op", &op]));
    let picked =
        differ(&["--backend", "--model", "--effort", "--account"]) || fast(was) != fast(now);
    if (!picked || model()) && (!differ(&["--level"]) || level()) {
        return Ok(());
    }
    change(data, |saved| {
        let mut on = (saved.schedules.iter_mut()).filter(|s| s.chat.as_deref() == Some(chat));
        Ok((on.next().map(|s| s.chat = None).is_some(), ()))
    })
}

/// Starts a run through `start`'s own path, or `send`'s in its schedule's one chat, and records on
/// it why it couldn't.
pub(super) fn launch(data: &Path, run: &Ready) {
    let Ready { id, sid, turn, .. } = run;
    // Deleted since it was due.
    if !super::kept(data, id) {
        return;
    }
    let args: Vec<String> = if run.again {
        let text = opt(&run.start, "--text").unwrap_or_default();
        let parts = opt(&run.start, "--parts").map(|p| ["--parts", p]);
        (["send", sid, text, "--cid", turn].into_iter())
            .chain(parts.into_iter().flatten())
            .map(String::from)
            .collect()
    } else {
        let tag = format!("schedule={id}"); // its row's `schedule`
        (["start", sid, "--cid", turn, "--opt", &tag]
            .map(String::from)
            .into_iter())
        .chain(run.start.iter().cloned())
        .collect()
    };
    let ready = match run.again {
        true => super::away::make_ready(data, sid),
        false => Ok(()),
    };
    let error = match ready.and_then(|()| crate::run(data, &args)) {
        Ok(r) if r["ok"] == false => Some(
            (r["message"].as_str().or(r["error"].as_str()))
                .unwrap_or("It couldn't start.")
                .to_string(),
        ),
        Ok(_) => None,
        Err(e) => Some(e.to_string()),
    };
    crate::queue::wake::now();
    let Some(error) = error else {
        if !run.again {
            let _ = core::spaces::land(data, sid, id);
        }
        // Deleted while it started: the delete may have looked before its turn began.
        if !super::kept(data, id)
            && let Err(e) = super::holds::stop_run(data, sid, turn)
        {
            eprintln!("brigadierd: stopping {sid}, a run of a deleted schedule: {e}");
        }
        return;
    };
    let made = core::session_dir(data, sid).join("session.json").exists();
    let lost = run.again && super::away::lost(data, sid);
    let _ = change(data, |saved| {
        let Some(s) = saved.schedules.iter_mut().find(|s| s.id == *id) else {
            return Ok((false, ()));
        };
        if (!made || lost) && s.chat.as_ref() == Some(sid) {
            s.chat = None;
        }
        if let Some(r) = (s.runs.iter_mut()).find(|r| r.turn.as_ref() == Some(turn)) {
            r.error = Some(error);
            if !made {
                r.session = None;
            }
        }
        Ok((true, ()))
    });
}

/// `launch`, off the daemon's loop.
pub(super) fn launch_all(data: &Path, ready: Vec<Ready>) {
    for run in ready {
        let data = data.to_path_buf();
        thread::spawn(move || launch(&data, &run));
    }
}

/// The turn that carries run turn `turn` on now, and how long it waited at usage limits on the
/// way (ms).
pub(super) fn carried<'a>(f: &'a Fold, turn: &'a String) -> (&'a String, u64) {
    let (mut last, mut waited) = (turn, 0);
    while let Some(next) = f.carried.get(last) {
        let hit = f.end(last).filter(|e| e.how == "limited").map(|e| e.at);
        let began = (f.ends.get(next).and_then(|e| e.first()).map(|e| e.began))
            .or_else(|| f.turn.as_ref().filter(|t| t.id == *next).map(|t| t.ts));
        waited += (began.zip(hit)).map_or(0, |(on, at)| on.saturating_sub(at));
        last = next;
    }
    (last, waited)
}

/// Keeps what came of each run whose turn is over since the list was last read. One that didn't
/// end well is looked at again: it may have been carried on.
pub(super) fn settle(data: &Path) -> io::Result<()> {
    let saved = read(data)?;
    let mut all = None;
    let mut ended = vec![];
    let runs = (saved.schedules.iter()).flat_map(|s| s.runs.iter().map(move |r| (s.limit, r)));
    for (limit, run) in runs {
        let (Some(sid), Some(turn)) = (&run.session, &run.turn) else {
            continue;
        };
        if matches!(
            run.how.as_deref(),
            Some("done" | "limit" | "unanswered" | "hung")
        ) {
            continue;
        }
        let Ok(f) = core::fold(&core::session_dir(data, sid), true) else {
            continue;
        };
        let f = f.fold;
        let (last, limited) = carried(&f, turn);
        let Some(end) = f.end(last) else {
            continue;
        };
        if super::away::busy(data, sid, true, all.get_or_insert_with(procs::all)) {
            continue;
        }
        let own = f.last.as_ref().filter(|l| l["id"] == end.id.as_str());
        // At a usage limit it still waits out: not over yet.
        let waits = |spec| crate::accounts::reset::row(&spec, &f, false);
        if own.is_some()
            && end.how == "limited"
            && (core::load(data, sid).ok().and_then(waits))
                .is_some_and(|r| r["held"].is_null() || r["held"] == "unknown")
        {
            continue;
        }
        // A later turn in its chat took `last`, which says why: what was kept while it was there stays.
        if own.is_none() && run.how.as_ref() == Some(&end.how) {
            continue;
        }
        let waited = limited + own.and_then(|l| l["waited"].as_u64()).unwrap_or(0);
        let said = match end.how.as_str() {
            "done" => crate::workers::last_of_turn(data, sid, last),
            "stopped" => None,
            _ => own.and_then(|l| l["reason"].as_str().map(String::from)),
        };
        // Stopped by Brigadier: at its time limit (`limits`), or to let the next run go on (`away::stuck`).
        let by = end.by.as_deref().filter(|_| end.how == "stopped");
        let (how, said) = match (by, limit) {
            (Some("limit"), Some(1)) => (
                "limit",
                Some("It worked 1 minute, its time limit, so it was stopped.".into()),
            ),
            (Some("limit"), Some(n)) => (
                "limit",
                Some(format!(
                    "It worked {n} minutes, its time limit, so it was stopped."
                )),
            ),
            (Some("limit"), None) => (
                "limit",
                Some("It reached its time limit, so it was stopped.".into()),
            ),
            (Some("unanswered"), _) => (
                "unanswered",
                Some("Nobody answered it, so it was stopped when the next run was due.".into()),
            ),
            (Some("overnight"), _) => (
                "hung",
                Some("It stopped responding, so it was stopped.".into()),
            ),
            _ => (end.how.as_str(), said),
        };
        let now = Run {
            how: Some(how.into()),
            said: said
                .map(|s| s.trim().chars().take(SAID).collect::<String>())
                .filter(|s| !s.is_empty()),
            took: (run.ran).map(|ran| end.at.saturating_sub(ran).saturating_sub(waited)),
            ..run.clone()
        };
        if (&now.how, &now.said, now.took) != (&run.how, &run.said, run.took) {
            ended.push(now);
        }
    }
    if ended.is_empty() {
        return Ok(());
    }
    change(data, |saved| {
        for run in saved.schedules.iter_mut().flat_map(|s| &mut s.runs) {
            if let Some(now) = ended.iter().find(|e| e.turn == run.turn) {
                (run.how, run.said, run.took) = (now.how.clone(), now.said.clone(), now.took);
            }
        }
        Ok((true, ()))
    })
}

/// The daemon's pass: each run still working once it has worked its schedule's limit, its waits
/// on the user left out as `took` leaves them, stopped as the user's Stop stops one, by "limit".
pub fn limits(data: &Path, rows: &BTreeMap<String, Value>) {
    /// The turns being stopped, until their stop fails or they no longer work.
    static STOPPING: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
    static LAST: Mutex<Option<Instant>> = Mutex::new(None);
    fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
        m.lock().unwrap_or_else(PoisonError::into_inner)
    }
    {
        let mut last = lock(&LAST);
        if last.is_some_and(|l| l.elapsed() < super::EVERY) {
            return;
        }
        *last = Some(Instant::now());
    }
    let working = (rows.iter()).filter(|(_, r)| r["schedule"].is_string() && r["running"] == true);
    let mut working = working.peekable();
    if working.peek().is_none() {
        lock(&STOPPING).clear();
        return;
    }
    let Ok(saved) = read(data) else {
        return;
    };
    let now = log::now_ms();
    let mut live = BTreeSet::new();
    for (sid, row) in working {
        let s = saved
            .schedules
            .iter()
            .find(|s| row["schedule"] == s.id.as_str());
        let Some(limit) = s.and_then(|s| s.limit).map(|l| l * MIN) else {
            continue;
        };
        let runs = s.into_iter().flat_map(|s| &s.runs);
        let Some(run) = runs.into_iter().find(|r| r.session.as_ref() == Some(sid)) else {
            continue;
        };
        let (Some(ran), Some(turn)) = (run.ran, &run.turn) else {
            continue;
        };
        // One kept as cut short may have been carried on, as `settle` looks at it again.
        if matches!(run.how.as_deref(), Some("done" | "limit")) {
            continue;
        }
        live.insert(turn.clone());
        if now.saturating_sub(ran) < limit || lock(&STOPPING).contains(turn) {
            continue;
        }
        let Ok(f) = core::fold(&core::session_dir(data, sid), true).map(|f| f.fold) else {
            continue;
        };
        let (last, limited) = carried(&f, turn);
        let Some(t) = f.turn.as_ref().filter(|t| t.id == *last) else {
            continue;
        };
        // A card nobody is there for, its agent refusing Brigadier's answer, still ends at the limit.
        let asking = if t.asks.is_empty() || f.tried().is_some() {
            0
        } else {
            now.saturating_sub(t.asked_at)
        };
        if now
            .saturating_sub(ran)
            .saturating_sub(limited + t.waited + asking)
            < limit
        {
            continue;
        }
        lock(&STOPPING).insert(turn.clone());
        let (data, sid, turn) = (data.to_path_buf(), sid.clone(), turn.clone());
        thread::spawn(move || {
            if let Err(e) = crate::queue::stop(&data, &sid, "limit", None) {
                eprintln!("brigadierd: stopping scheduled run {sid} at its limit: {e}");
                // Tried again at the next pass.
                lock(&STOPPING).remove(&turn);
            }
        });
    }
    lock(&STOPPING).retain(|turn| live.contains(turn));
}

/// Schedule `id`'s project and its runs' chats, for a folder made to keep them.
pub fn runs_of(data: &Path, id: &str) -> io::Result<(Option<String>, Vec<String>)> {
    let mut saved = read(data)?;
    let s = super::find(&mut saved, id)?;
    let runs = s.runs.iter().filter_map(|r| r.session.clone()).collect();
    Ok((opt(&s.start, "--project").map(String::from), runs))
}

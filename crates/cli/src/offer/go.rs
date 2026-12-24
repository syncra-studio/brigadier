//! A card's run: each missing step checked, started, then watched until the real state says it's
//! done. An opened page or dialog is never taken for that.

use super::log::Card;
use super::{add, setup};
use brigadier_core::{self as core, offer::Feature};
use serde_json::{Map, Value, json};
use std::io;
use std::time::{Duration, Instant};

/// How a step stands.
pub(super) enum At {
    Done,
    /// Missing, and nothing works on it yet.
    Todo,
    /// Still being looked up.
    Unsure,
    /// Worked on, or waiting on the user: what the step shows meanwhile.
    Going(Value),
    Failed(String),
    /// A detail the user gave was wrong: the card is theirs again.
    Wrong(String),
}

impl From<io::Error> for At {
    fn from(e: io::Error) -> Self {
        At::Failed(e.to_string())
    }
}

/// How long a step may show nothing, and a waiting one the user.
const STARTS: Duration = Duration::from_secs(60);
const WAITS: Duration = Duration::from_secs(30 * 60);
pub(super) const RESTARTED: &str = "Brigadier restarted before this finished.";

/// One try of a card, and what only this process knows of it: the secrets, a page's address.
pub(super) struct Job {
    pub card: Card,
    pub feature: &'static Feature,
    pub target: String,
    /// The details accepted, secrets too.
    pub values: Map<String, Value>,
    /// When it was accepted (ms).
    pub since: u64,
    pub live: setup::Live,
}

impl Job {
    pub fn value(&self, key: &str) -> &str {
        self.values.get(key).and_then(Value::as_str).unwrap_or("")
    }

    pub fn of(
        card: &Card,
        feature: &'static Feature,
        note: &Value,
        values: Map<String, Value>,
    ) -> Self {
        Self {
            card: card.clone(),
            feature,
            target: note["offer"]["target"].as_str().unwrap_or("").into(),
            values,
            since: note["made"]["since"].as_u64().unwrap_or(0),
            live: Default::default(),
        }
    }
}

/// Runs try `n` in the background to its end.
pub(super) fn start(job: Job, n: u64) {
    core::wait_at_exit(std::thread::spawn(move || {
        let end = match job.feature.setup {
            true => steps(&job, n),
            false => add::run(&job).map(Some).map_err(At::from),
        };
        // None: cancelled, or Brigadier is closing and picks it up as it starts.
        let end = match end {
            Ok(None) => return,
            Ok(Some((did, result))) => Ok((did, result)),
            Err(e) => Err(e),
        };
        if let Err(e) = finish(&job, n, end) {
            eprintln!("brigadierd: card {} couldn't be finished: {e}", job.card.id);
        }
    }));
}

/// Writes how try `n` ended, and tells the agent.
pub(super) fn finish(job: &Job, n: u64, end: Result<(Value, String), At>) -> io::Result<()> {
    let ended = job.card.change(|note| {
        if !super::log::running(note, n) {
            return false;
        }
        match end {
            Ok((did, result)) => {
                if !did.is_null() {
                    note["made"]["did"]["it"] = did;
                }
                let undo = undo_word(job.feature, &note["made"]["did"]);
                let next = next(job);
                let o = &mut note["offer"];
                o["next"] = next;
                o["undo"] = undo.into();
                o["state"] = "done".into();
                o["result"] = result.into();
            }
            Err(At::Wrong(why)) => reopen(note, Some(why)),
            Err(At::Failed(why)) => fail(note, &why),
            Err(_) => fail(note, "It didn't finish."),
        }
        true
    })?;
    if let Some(note) = ended {
        job.card.tell(&note);
    }
    Ok(())
}

/// What helps after it, once: sign-ins for a browser just turned on, unless the user brought some
/// or keeps saying no.
fn next(job: &Job) -> Value {
    let data = job.card.data.as_path();
    let id = "browser-import";
    match job.feature.id == "browser"
        && crate::browser::imported(data) == 0
        && !core::offer::declined(data, id)
    {
        true => json!({"feature": id, "label": "Import your sign-ins"}),
        false => Value::Null,
    }
}

/// What Undo's button says it does to `did`, none when there's nothing to take back.
pub(super) fn undo_word(f: &Feature, did: &Value) -> Option<&'static str> {
    let did = did.as_object()?;
    // Its switch as it was, when it was here already.
    let was = ["mcp-on", "install"]
        .iter()
        .find_map(|id| did.get(*id)?.get("was"));
    let word = match was {
        Some(was) if did.len() == 1 && was["on"] == false => "Turn off",
        Some(_) => "Undo",
        None if did.len() == 1 && did.contains_key("extension-sign-in") => "Sign out",
        None => f.undo,
    };
    (!word.is_empty()).then_some(word)
}

pub(super) fn fail(note: &mut Value, why: &str) {
    let o = &mut note["offer"];
    o["state"] = "failed".into();
    o["error"] = why.into();
    for s in o["steps"].as_array_mut().into_iter().flatten() {
        if matches!(s["state"].as_str(), Some("running" | "waiting")) {
            *s = json!({"id": s["id"], "label": s["label"], "state": "failed", "detail": why});
        }
    }
}

/// The user's again, its steps as they were before it ran but for what's done.
pub(super) fn reopen(note: &mut Value, why: Option<String>) {
    let o = &mut note["offer"];
    o["state"] = "open".into();
    o["error"] = why.into();
    for s in o["steps"].as_array_mut().into_iter().flatten() {
        if s["state"] != "done" {
            *s = json!({"id": s["id"], "label": s["label"], "state": "todo"});
        }
    }
}

type End = Result<Option<(Value, String)>, At>;

fn steps(job: &Job, n: u64) -> End {
    let mut at = 0;
    for (id, label) in job.feature.steps {
        let note = job.card.now()?;
        let mut listed = note["offer"]["steps"].as_array().into_iter().flatten();
        if !listed.any(|s| s["id"] == *id) {
            // There when the card went up: listed now only if it's gone since.
            if !setup::applies(id, &job.target) || matches!(setup::check(job, id, false), At::Done)
            {
                continue;
            }
            let new = json!({"id": id, "label": label, "state": "todo"});
            if !job.card.while_on(n, |note| {
                if let Some(all) = note["offer"]["steps"].as_array_mut() {
                    all.insert(at.min(all.len()), new);
                }
            })? {
                return Ok(None);
            }
        }
        at += 1;
        if !step(job, n, id)? {
            return Ok(None);
        }
    }
    Ok(Some((Value::Null, job.feature.done.into())))
}

/// One step to its end; false when the try is over without one.
fn step(job: &Job, n: u64, id: &str) -> Result<bool, At> {
    let show = |what: Value| -> io::Result<bool> {
        let now = job.card.now()?;
        if !super::log::running(&now, n) {
            return Ok(false);
        }
        let same = |s: &Value| {
            s["id"] == id
                && ["state", "detail", "progress", "code", "open"]
                    .iter()
                    .all(|k| s[k] == what[k])
        };
        if now["offer"]["steps"]
            .as_array()
            .is_some_and(|l| l.iter().any(same))
        {
            return Ok(true);
        }
        job.card.while_on(n, |note| {
            let steps = note["offer"]["steps"].as_array_mut().into_iter().flatten();
            for s in steps.filter(|s| s["id"] == id) {
                let mut next = what.clone();
                (next["id"], next["label"]) = (s["id"].clone(), s["label"].clone());
                *s = next;
            }
        })
    };
    let mut acted: Option<Instant> = None;
    let mut waits: Option<Instant> = None;
    let mut quiet = Instant::now();
    loop {
        if core::ending() {
            return Ok(false);
        }
        let at = setup::check(job, id, acted.is_some());
        match at {
            At::Done => return Ok(show(json!({"state": "done"}))?),
            At::Wrong(_) => return Err(at),
            // Not the last try's, still read for a moment after this one began.
            At::Failed(_) if acted.is_some_and(|a| a.elapsed() > Duration::from_secs(2)) => {
                return Err(at);
            }
            At::Todo | At::Failed(_) if acted.is_none() => {
                if !show(json!({"state": "running"}))? {
                    return Ok(false);
                }
                let did = setup::act(job, id)?;
                quiet = Instant::now();
                acted = Some(quiet);
                // Kept even if it was cancelled meanwhile, for the undo once it's accepted again.
                if !did.is_null() {
                    job.card.change(|note| {
                        let here = !note.is_null();
                        if here {
                            note["made"]["did"][id] = did;
                        }
                        here
                    })?;
                }
                continue;
            }
            At::Going(what) => {
                if what["state"] == "waiting" {
                    if waits.get_or_insert_with(Instant::now).elapsed() > WAITS {
                        return Err(At::Failed(
                            "This waited too long. Retry when you're ready.".into(),
                        ));
                    }
                } else {
                    waits = None;
                }
                if !show(what)? {
                    return Ok(false);
                }
                quiet = Instant::now();
            }
            _ => {
                if quiet.elapsed() > STARTS {
                    return Err(At::Failed("It didn't start.".into()));
                }
                if !show(json!({"state": "running"}))? {
                    return Ok(false);
                }
            }
        }
        std::thread::sleep(setup::pace(id));
    }
}

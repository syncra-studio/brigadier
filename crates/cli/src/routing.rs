//! Settings › Routing [D378, D383, D338, D341]: the user's jobs, each an ordered list of agent ·
//! model · effort, and their exact rules; and the resolver that picks a worker's model and account
//! from its job, kept for its life [D2037, D2040, D2041, D375]. A job out of quota holds the worker
//! for the user's call [D2028, D342].

use crate::accounts::{self, accounts_of};
use crate::workers::{self, row::clock};
use crate::{models, owner, settings, usage};
use brigadier_core::{self as core, Ready, Spec, adapters, fold::Fold};
use brigadier_frames::log;
use serde_json::{Value, json};
use std::fs;
use std::io;
use std::path::Path;

pub(crate) mod asked;
mod cache;
mod hold;
mod jobs;
mod now;
mod off;
mod pick;
mod place;
mod receipt;
mod renamed;
mod retry;
mod rules;
mod sync;
mod words;

pub(crate) use hold::{ask, due, held, real, refuses, stopped, stops, unbriefed};
pub(crate) use jobs::{REVIEW, picked};
pub(crate) use now::current_now;
pub(crate) use off::{driver, on, review_on, worded};
pub(crate) use pick::{next, resolve};
pub(crate) use place::{account_for, room, rooms, starts_on};
pub(crate) use receipt::{brief_of, label as account_label, no_email, receipt};
pub(crate) use retry::plan as retry;
use rules::{
    FULL, NO_LOGIN, TRIED_REVIEW, allowed, barred, cap, effort_of, rules_of, unusable, why_off,
};
pub(crate) use rules::{launch, picks};
pub(crate) use sync::{on_start_note, record_launch, updated as jobs_updated};
pub use sync::{pass, stamp};
pub(crate) use words::said;

const FILE: &str = "routing.json";
const RESERVED: &str = "reservations.json";
/// How long a hold with no known reset waits, and an account at its limit is skipped by an automatic
/// pick when its CLI gave no reset time: the shortest plan window (proposed, D51).
pub(crate) const SKIP_MS: u64 = 5 * 3600 * 1000;

fn read(path: &Path) -> Value {
    fs::read(path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// The job whose name or line names the first of `words` that one names (custom jobs checked
/// before seeded defaults), falling back to built-in `quick` for driving and look-ups, else a list of the real jobs to pick from; None when the user has none, or Routing is off.
pub(crate) fn job_for(data: &Path, words: &[&str]) -> Option<String> {
    let t = Some(current(data)).filter(|t| t["on"] == true)?;
    let jobs = t["jobs"].as_array().map_or(&[][..], Vec::as_slice);
    if let Some(j) = jobs::job_of(jobs, words) {
        return Some(str_of(j, "name").into());
    }
    let all: Vec<&str> = jobs::custom_first(jobs)
        .iter()
        .map(|j| str_of(j, "name"))
        .collect();
    (!all.is_empty()).then(|| format!("<one of: {}>", all.join(", ")))
}

/// By agent, the model a lead's own look-up subagents run on: its entry on the job that names
/// look-ups (custom jobs first, falling back to built-in `quick`), else its cheapest.
fn lookups(data: &Path, all: &[Value]) -> std::collections::BTreeMap<String, String> {
    let job = jobs::job_of(all, &["lookup", "look-up"]);
    let entries = job.and_then(|j| j["entries"].as_array());
    (adapters::all().into_iter())
        .filter_map(|a| {
            let on = (entries.into_iter().flatten()).find(|e| e["agent"] == a.name());
            let model = (on.map(|e| str_of(e, "model").to_string()))
                .or_else(|| a.cheap(None, &crate::commit::models(data, a.name())))?;
            Some((a.name().to_string(), model))
        })
        .collect()
}

fn str_of<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}

/// The pick's flag for the switch's reviewer's effort, by its change's size, from its plan's mark.
pub(crate) const REVIEW_EFFORT: &str = "review-effort";

/// An effort as the picker words it: "Extra high" for "xhigh", "High" for "high".
pub(crate) fn level(effort: &str) -> String {
    match effort {
        "xhigh" => "Extra high".into(),
        e => capital(e),
    }
}

/// "High" for "high"; a row's title for one from before jobs.
pub(crate) fn capital(word: &str) -> String {
    let mut c = word.chars();
    c.next()
        .map_or(String::new(), |f| f.to_uppercase().chain(c).collect())
}

/// One lock over the data dir for every pick and the table's change.
fn lock(data: &Path) -> io::Result<fs::File> {
    core::projects::lock(data, "routing.lock")
}

/// Proposed: an instance only the CLI or daemon drives was never checked, so no job has a model.
/// Checks home, as the app does, each agent `cwd` reads no saved check for (an empty or failed
/// one stands), then accounts whose word is old [C97]; called before any start lock, so other
/// starts never wait on it [C66, C27].
pub(crate) fn check_unchecked(data: &Path, cwd: &str) {
    let all = crate::setup::available();
    let missing: Vec<&str> = (all.iter().map(|a| a.name()))
        .filter(|a| core::checked::kept(data, a, Path::new(cwd)).is_none())
        .collect();
    if missing.is_empty() {
        return place::recheck(data, cwd);
    }
    // All missing: the app's own args, so a check running is reused (its lock).
    let runs: Vec<Vec<String>> = match missing.len() == all.len() {
        true => vec![vec!["agents".into()]],
        false => (missing.iter())
            .map(|a| vec!["agents".into(), a.to_string()])
            .collect(),
    };
    for args in runs {
        let _ = crate::setup::run(data, &args);
    }
    place::recheck(data, cwd);
}

/// `agent`'s default model for `me`, else its first, that Settings and Routing's rules let work
/// run on; None where it has none.
pub(crate) fn default_model(data: &Path, me: &str, agent: &str) -> Option<String> {
    let groups = groups(data, Some(me));
    let rules = rules_of(&table(data, &groups));
    default_in(data, &groups, &rules, agent).map(String::from)
}

fn default_in<'a>(
    data: &Path,
    groups: &'a [Value],
    rules: &[Value],
    agent: &str,
) -> Option<&'a str> {
    let mut all: Vec<&Value> = (groups.iter().filter(|g| g["provider"] == agent))
        .flat_map(|g| g["models"].as_array().into_iter().flatten())
        .collect();
    all.sort_by_key(|m| m["default"] != true);
    all.iter()
        .filter_map(|m| m["id"].as_str())
        .find(|id| allowed(data, groups, rules, agent, id).is_ok())
}

/// The agents and models the user lets work run on: on, installed, set up, none hidden [D2079,
/// D2082]; in `me`'s folder where given.
fn groups(data: &Path, me: Option<&str>) -> Vec<Value> {
    let of = |args: &[String]| {
        models::run(data, args).map_or(vec![], |r| {
            r["groups"].as_array().cloned().unwrap_or_default()
        })
    };
    // Barred models too: the table and its checks name them [D376]. `me`'s folder reads its own
    // check, else its project's, else home's, per agent (checked.rs) [C27]; home's without one.
    let here = me.map(|m| {
        of(&[
            "models".into(),
            "--all".into(),
            "--session".into(),
            m.into(),
        ])
    });
    let all = here
        .filter(|g| !g.is_empty())
        .unwrap_or_else(|| of(&["models".into(), "--all".into()]));
    (all.into_iter())
        .filter(|g| g["unavailable"].is_null() && settings::enabled(data, str_of(g, "provider")))
        .map(|mut g| {
            let off = settings::models_off(data, str_of(&g, "provider"));
            if let Some(ms) = g["models"].as_array_mut() {
                let gone = ms.extract_if(.., |m| off.iter().any(|o| m["id"] == o.as_str()));
                let gone: Vec<Value> = gone.map(|m| m["id"].clone()).collect();
                let mut hidden = g["hidden"].as_array().cloned().unwrap_or_default();
                hidden.extend(gone);
                g["hidden"] = hidden.into();
            }
            g
        })
        .collect()
}

fn model_of<'a>(groups: &'a [Value], agent: &str, id: &str) -> Option<&'a Value> {
    let g = groups.iter().find(|g| g["provider"] == agent)?;
    (g["models"].as_array()?.iter()).find(|m| m["id"] == id)
}

/// A model's name as the pickers show it: from `me`'s folder's check, else the home folder's.
pub(crate) fn name_of(data: &Path, me: &str, agent: &str, id: &str) -> Option<String> {
    let groups = groups(data, Some(me));
    model_of(&groups, agent, id)?["name"]
        .as_str()
        .map(String::from)
}

/// The table [C5]: the user's jobs (the seeds until the first save), rules, and the switches for
/// Routing and review.
fn table(data: &Path, groups: &[Value]) -> Value {
    let saved = renamed::settled(data, groups);
    let now = jobs::held::settle(&saved, groups);
    json!({"jobs": now.jobs, "news": now.news, "rules": rules_of(&saved),
        "on": saved["on"] != false, "review": saved["reviews"] != false})
}

/// The table, for agents and results, cached in memory while its input files are unchanged.
pub(crate) fn current(data: &Path) -> Value {
    cache::get_or_build(data, || table(data, &groups(data, None)))
}

/// A lead's look-up model and startable jobs, or a worker's own job instructions, at launch.
/// Every launch carries the rules' check [D376].
pub fn told(data: &Path, spec: &Spec) -> Ready {
    let mut spec = Ready::from(spec);
    spec.rules = Some(launch);
    spec.told.browser = crate::settings::get(data, "agent_browser") == "brigadier";
    spec.told.on = core::standing::extensions::on(data);
    spec.told.drawings = core::answer::enabled(data);
    let link = crate::workers::link(data, &spec.id);
    if !spec.naked {
        let t = current(data);
        let all = (t["jobs"].as_array().filter(|_| t["on"] == true)).map_or(&[][..], Vec::as_slice);
        spec.lookups = lookups(data, all);
        spec.told.jobs = jobs::pairs(all);
        spec.told.rule_lines = rules::lines(data);
        // Each by the words its own command looks its job up with (offer.rs, computer/agent.rs, sim.rs).
        let drives: [(&str, &[&str]); 3] = [
            ("browser", &["browser", "computer"]),
            ("computer-use", &["computer"]),
            ("simulators", &["simulator", "emulator"]),
        ];
        spec.told.drive = (drives.iter())
            .filter_map(|(id, words)| Some((*id, job_for(data, words)?)))
            .collect();
        sync::seed_told(data, &spec.id, all);
    } else if let Some(l) = link.as_ref().filter(|l| l.asked["skill"].is_null()) {
        spec.told.job = jobs::instructions_of(data, &l.ran);
    }
    // A reviewer's own plans aren't reviewed: one review, never a chain [§6].
    spec.review = review_on(data) && link.is_none_or(|l| l.review["of"].is_null());
    spec
}

/// Why an entry can't be one: an agent off or missing, a model it doesn't list, an effort that
/// model hasn't. Plain words, for the page and the agent alike.
fn entry_error(groups: &[Value], e: &Value) -> Option<String> {
    let (agent, id) = (str_of(e, "agent"), str_of(e, "model"));
    if !groups.iter().any(|g| g["provider"] == agent) {
        return Some(format!("{agent:?} isn't an agent you have on."));
    }
    let Some(m) = model_of(groups, agent, id) else {
        return Some(format!("{id:?} isn't a model of {agent} you may use."));
    };
    let effort = e["effort"].as_str()?;
    let has = (m["efforts"].as_array().into_iter().flatten()).any(|x| x == effort);
    (!has).then(|| format!("{id} has no effort {effort:?}."))
}

/// An Images entry of a model that doesn't make images [D298].
fn drawing_error(groups: &[Value], e: &Value) -> Option<String> {
    let (agent, id) = (str_of(e, "agent"), str_of(e, "model"));
    let m = model_of(groups, agent, id)?;
    let name = m["name"].as_str().unwrap_or(id);
    (!jobs::rank::makes_images(m)).then(|| {
        format!(
            "{name} doesn't make images, so it can't be in {}.",
            jobs::IMAGES
        )
    })
}

/// A whole new value checked against the table as it stands: what's already in it isn't checked
/// again, only what the user just added is refused. The first save writes the whole list and
/// drops the carried rows [D388 Q4]; no `jobs` keeps the list as it stands.
fn checked(groups: &[Value], v: &Value, now: &Value, saved: &Value) -> Result<Value, String> {
    let kept = |x: &Value| {
        (now["jobs"].as_array().into_iter().flatten())
            .flat_map(|j| [&j["entries"], &j["own"]])
            .any(|l| l.as_array().is_some_and(|l| l.contains(x)))
    };
    let mut out = match saved {
        Value::Object(_) => saved.clone(),
        _ => json!({}),
    };
    let rules = rules::checked(groups, v, now)?;
    if let Some(sent) = v["jobs"].as_array() {
        let was = now["jobs"].as_array().map_or(&[][..], Vec::as_slice);
        let list = jobs::limits(sent, was)?;
        if let Some(why) = (list.iter())
            .flat_map(|j| j["own"].as_array().cloned().unwrap_or_default())
            .filter(|e| !kept(e))
            .find_map(|e| {
                entry_error(groups, &e).or_else(|| rules::barred_error(groups, &rules, &e))
            })
        {
            return Err(why);
        }
        // Only a model that makes images joins Images, wherever it was before [D298].
        let images = |l: &[Value]| {
            (jobs::named(l, jobs::IMAGES).and_then(|j| j["own"].as_array().cloned()))
                .unwrap_or_default()
        };
        let had = images(was);
        if let Some(why) = (images(&list).iter())
            .filter(|e| !had.contains(e))
            .find_map(|e| drawing_error(groups, e))
        {
            return Err(why);
        }
        out["jobs"] = list.into();
        if let Some(o) = out.as_object_mut() {
            o.remove("rows");
            o.remove("images"); // the old Images pick, now Images' first [D298]
            o.remove("picks"); // the old switch for every job, now each job's `mode`
        }
    }
    // Left out, a switch stays as it is.
    let is = |k: &str| (v.get(k).unwrap_or(&now[k]) == true).into();
    (out["rules"], out["on"], out["reviews"]) = (rules.into(), is("on"), is("review"));
    if let Some(o) = out.as_object_mut() {
        o.remove("review"); // the old key, no longer read [beat-competitors D49]
    }
    Ok(out)
}

/// Saves a new table checked against `now`, or says why not; the caller holds the lock.
fn save(data: &Path, groups: &[Value], v: &Value, now: &Value) -> io::Result<Option<String>> {
    match checked(groups, v, now, &read(&data.join(FILE))) {
        Ok(mut kept) => {
            jobs::held::after_set(&mut kept, groups, now);
            core::write_atomic(&data.join(FILE), kept.to_string().as_bytes())?;
            crate::queue::wake::now();
            Ok(None)
        }
        Err(why) => Ok(Some(why)),
    }
}

/// `routing [--json]`, `routing set <json>`, `routing news <job> <answer>`, `routing results`, `routing resume`, `routing answer`.
pub fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    let arg = |i: usize| args.get(i).map(String::as_str).unwrap_or("");
    match arg(1) {
        "" | "--json" => {
            let groups = groups(data, None);
            let _one = lock(data)?;
            Ok(shown(data, &groups, None))
        }
        "set" => {
            let v: Value = serde_json::from_str(arg(2))
                .map_err(|e| io::Error::other(format!("routing set: {e}")))?;
            let groups = groups(data, None);
            let _one = lock(data)?;
            let why = save(data, &groups, &v, &table(data, &groups))?;
            Ok(shown(data, &groups, why))
        }
        "news" => {
            let groups = groups(data, None);
            let _one = lock(data)?;
            renamed::remember(data, &groups)?;
            let mut saved = read(&data.join(FILE));
            let why = jobs::held::answer(&mut saved, &groups, arg(2), arg(3)).err();
            if why.is_none() {
                core::write_atomic(&data.join(FILE), saved.to_string().as_bytes())?;
                crate::queue::wake::now();
            }
            Ok(shown(data, &groups, why))
        }
        "results" => Ok(crate::outcomes::results(data)),
        "resume" => hold::resume(data, arg(2)),
        "answer" => hold::answer(data, arg(2), arg(3), arg(4)),
        _ => Err(io::Error::other(
            "usage: brigadier routing [set <json> | news <job> back|ok|take|dismiss|undo | results | resume <wid> | answer <wid> <request> <choice>]",
        )),
    }
}

/// The table as the page reads it [C5], with its grey lines; `why` a refused change's. Caller holds lock.
fn shown(data: &Path, groups: &[Value], why: Option<String>) -> Value {
    let _ = renamed::remember(data, groups);
    let mut t = table(data, groups);
    // An older app reads `offers`; there are none now.
    (t["offers"], t["notes"]) = (json!([]), words::notes(groups));
    t["now"] = now::now(data, groups, &t);
    t["ok"] = why.is_none().into();
    if let Some(why) = why {
        (t["error"], t["message"]) = ("invalid".into(), why.into());
    }
    t
}

/// Why a start ran on what it did, in a line, for its reply and start outcome [D2037]: the
/// next-entry or user's note, a rule's cap, the retry's step, else what was asked.
pub(crate) fn why(asked: &Value, ran: &Value, retry: &Value) -> String {
    let step = match retry["step"].as_str() {
        Some("effort") => Some("a retry: the same model one effort up"),
        Some("again") => Some("a retry: the same model once more"),
        Some("next") => Some("a retry: the job's next model"),
        Some("same") => Some("a retry on the same pick, as its last end wasn't its work"),
        _ => None,
    };
    let named = match (asked["model"].is_string(), ran["job"].as_str()) {
        (false, Some(job)) => match ran["other_than"].as_str() {
            Some(a) => format!("the first in {job} of another company than {a}"),
            None => match asked["agent"].as_str() {
                Some(a) => {
                    let label = adapters::get(a).map_or(a, |x| x.short_label());
                    format!("the first {label} model in {job}")
                }
                None => format!("the first model in {job}"),
            },
        },
        _ if ran["own"] == true => "the lead's own model".into(),
        _ => "the model asked for".into(),
    };
    let base =
        (ran["note"].as_str().or(ran["capped"].as_str()).or(step)).map_or(named, String::from);
    match ran["effort_source"].as_str() {
        Some("pinned") if ran["effort"].is_string() => {
            format!("{base}; effort pinned in Routing")
        }
        Some("orchestrator") if ran["effort"].is_string() => {
            format!("{base}; effort chosen by lead")
        }
        Some("review_size") if ran["effort"].is_string() => {
            format!("{base}; effort scaled by diff size")
        }
        _ => base,
    }
}

/// What was asked, in words, where it isn't what ran: "Asked for Write code · fake-large" [D2037].
pub(crate) fn asked(asked: &Value, ran: &Value) -> Option<String> {
    let differs =
        (["agent", "model", "effort"].iter()).any(|k| asked[k].is_string() && asked[k] != ran[k]);
    let words: Vec<&str> = (["job", "agent", "model", "effort"].iter())
        .filter_map(|k| asked[k].as_str())
        .collect();
    differs.then(|| format!("Asked for {}", words.join(" · ")))
}

/// Lead backups in the user's order, independent of the model chosen for the chat; with Routing
/// off, each other agent's default. A full legacy table may have no room for the new job.
pub(crate) fn after(
    data: &Path,
    agent: &str,
    session: &str,
) -> Result<Vec<(String, String, Option<String>)>, String> {
    let groups = groups(data, Some(session));
    let t = table(data, &groups);
    let rules = t["rules"].as_array().map_or(&[][..], Vec::as_slice);
    let all = t["jobs"].as_array().map_or(&[][..], Vec::as_slice);
    let (entries, none) = if t["on"] == false {
        let none = "No other agent is on and set up with a model you allow.".to_string();
        (off::nexts(data, &groups, rules, agent), none)
    } else {
        let job = jobs::by_id(all, jobs::ORCHESTRATE_ID)
            .or_else(|| jobs::by_id(all, jobs::CODE_ID))
            .ok_or("Choose backup models for the lead in Settings › Routing.")?;
        let none = format!(
            "No other agent is eligible. Add an allowed model from another agent to {} in Settings › Routing.",
            job["name"].as_str().unwrap_or("Its job")
        );
        (job["entries"].as_array().cloned().unwrap_or_default(), none)
    };
    let found: Vec<_> = (entries.iter())
        .filter(|e| e["agent"] != agent)
        .filter_map(|e| {
            let (a, id) = (str_of(e, "agent"), str_of(e, "model"));
            let m = allowed(data, &groups, rules, a, id).ok()?;
            let (effort, _) = effort_of(rules, a, m, e["effort"].as_str()).ok()?;
            // Said outright: the effort the chat last had on that agent was for another model.
            let effort = effort.or(m["default_effort"].as_str().map(String::from));
            Some((a.to_string(), id.to_string(), effort))
        })
        .collect();
    if found.is_empty() {
        return Err(none);
    }
    Ok(found)
}

//! Settings › Routing [D378, D383, D338, D341]: the user's jobs, each an ordered list of agent ·
//! model · effort, and their exact rules; and the resolver that picks a worker's model and account
//! from its job, kept for its life [D2037, D2040, D2041, D375]. A job out of quota holds the worker
//! for the user's call [D2028, D342].

use crate::accounts::{self, accounts_of};
use crate::workers::{self, row::clock};
use crate::{models, owner, settings, usage};
use brigadier_core::{self as core, Spec, adapters, fold::Fold};
use brigadier_frames::log;
use serde_json::{Value, json};
use std::fs::{self, OpenOptions};
use std::io;
use std::path::Path;

mod hold;
mod jobs;
mod now;
mod pick;
mod place;
mod receipt;
mod renamed;
mod retry;
mod rules;

pub(crate) use hold::{ask, due, real, refuses, set_ran, stopped, stops, unbriefed};
pub(crate) use jobs::{picked, said};
pub(crate) use pick::{next, resolve};
pub(crate) use place::{account_for, room};
pub(crate) use receipt::{label as account_label, receipt};
pub(crate) use retry::plan as retry;
use rules::{FULL, NO_EFFORT, NO_LOGIN, TRIED_REVIEW, allowed, barred, cap, effort_of, unusable};
pub(crate) use rules::{launch, picks};

const FILE: &str = "routing.json";
const RESERVED: &str = "reservations.json";
/// How long a hold with no known reset waits: the shortest plan window (proposed, as D51's).
const SKIP_MS: u64 = 5 * 3600 * 1000;

fn read(path: &Path) -> Value {
    fs::read(path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// The job a lead names to start computer use's worker [D941]: the one whose line covers it; None
/// when the user has no job to start one on.
pub(crate) fn computer_job(data: &Path) -> Option<String> {
    job_for(data, &["computer"])
}

/// The job whose line names the first of `words` that one names, else a list of the real jobs to
/// pick from; None when the user has none.
pub(crate) fn job_for(data: &Path, words: &[&str]) -> Option<String> {
    let t = current(data);
    let all: Vec<&Value> =
        jobs::startable(t["jobs"].as_array().map_or(&[], Vec::as_slice)).collect();
    let line = |j: &Value| str_of(j, "for").to_lowercase();
    let found = (words.iter()).find_map(|w| all.iter().find(|j| line(j).contains(w)));
    match found {
        Some(j) => Some(str_of(j, "name").into()),
        // No line names it: the lead picks one of the real jobs, not a placeholder.
        None if !all.is_empty() => Some(format!(
            "<one of: {}>",
            all.iter()
                .map(|j| str_of(j, "name"))
                .collect::<Vec<_>>()
                .join(", ")
        )),
        None => None,
    }
}

/// By agent, the model a lead's own look-up subagents run on: its entry on the job whose line
/// names look-ups ("Quick actions"), found as `computer_job` finds its, else its cheapest.
fn lookups(data: &Path, all: &[Value]) -> std::collections::BTreeMap<String, String> {
    let names = |j: &&Value| {
        let line = str_of(j, "for").to_lowercase();
        line.contains("lookup") || line.contains("look-up")
    };
    let entries = jobs::startable(all)
        .find(names)
        .and_then(|j| j["entries"].as_array());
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

/// Whether Settings › Routing's Adversarial review is on [D3026, C4]: on unless the user turned it
/// off, so it's on by default; a saved choice stands [beat-competitors D46]. Saved as `reviews`, not
/// the old `review`, so every install starts on once [beat-competitors D49].
pub(crate) fn review_on(data: &Path) -> bool {
    read(&data.join(FILE))["reviews"] != false
}

/// An effort as the picker words it: "Extra high" for "xhigh", "High" for "high".
fn level(effort: &str) -> String {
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
    fs::create_dir_all(data)?;
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(data.join("routing.lock"))?;
    file.lock()?;
    Ok(file)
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
    let rules = table(data, &groups)["rules"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let mut all: Vec<&Value> = (groups.iter().filter(|g| g["provider"] == agent))
        .flat_map(|g| g["models"].as_array().into_iter().flatten())
        .collect();
    all.sort_by_key(|m| m["default"] != true);
    let ok = |id: &&str| rules::allowed(data, &groups, &rules, agent, id).is_ok();
    all.iter()
        .filter_map(|m| m["id"].as_str())
        .find(ok)
        .map(String::from)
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

/// The table [C5]: the user's jobs (the seeds or carried rows until the first save), rules and
/// review switch.
fn table(data: &Path, groups: &[Value]) -> Value {
    let saved = renamed::settled(data, groups);
    let rules = rules_of(&saved);
    json!({"jobs": jobs::of(&saved, groups), "rules": rules, "review": saved["reviews"] != false})
}

/// The table, for agents and results.
pub(crate) fn current(data: &Path) -> Value {
    table(data, &groups(data, None))
}

/// A lead's look-up model from the jobs at launch; `brigadier models` tells an agent the jobs
/// themselves [D58]. Every launch carries the rules' check [D376].
pub(crate) fn told(data: &Path, spec: &Spec) -> Spec {
    let mut spec = spec.clone();
    spec.rules = Some(launch);
    if !spec.naked {
        let t = current(data);
        let all: &[Value] = t["jobs"].as_array().map_or(&[], Vec::as_slice);
        spec.lookups = lookups(data, all);
    }
    // A reviewer's own plans aren't reviewed: one review, never a chain [§6].
    // A night's plans are reviewed whatever the switch says.
    spec.review = (review_on(data) || crate::overnight::of(data, &spec.id).is_some())
        && crate::workers::link(data, &spec.id).is_none_or(|l| l.review["of"].is_null());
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
    (m["draws"] != true).then(|| {
        format!(
            "{name} doesn't make images, so it can't be in {}.",
            jobs::IMAGES
        )
    })
}

/// An entry a "never use" rule bars, refused when added as an invalid one is [D341, D363].
fn barred_error(groups: &[Value], rules: &[Value], e: &Value) -> Option<String> {
    let (agent, id) = (str_of(e, "agent"), str_of(e, "model"));
    let name = model_of(groups, agent, id).map_or(id, |m| m["name"].as_str().unwrap_or(id));
    barred(rules, agent, id).then(|| format!("{name} is barred by your rule \"Never use {name}\"."))
}

/// A whole new value checked against the table as it stands: what's already in it isn't checked
/// again, only what the user just added is refused. The first save writes the whole list and
/// drops the carried rows [D388 Q4]; no `jobs` keeps the list as it stands.
fn checked(groups: &[Value], v: &Value, now: &Value, saved: &Value) -> Result<Value, String> {
    let kept = |x: &Value| {
        (now["jobs"].as_array().into_iter().flatten())
            .map(|j| &j["entries"])
            .chain([&now["rules"]])
            .any(|l| l.as_array().is_some_and(|l| l.contains(x)))
    };
    let rules = v["rules"].as_array().cloned().unwrap_or_default();
    let mut out = match saved {
        Value::Object(_) => saved.clone(),
        _ => json!({}),
    };
    if let Some(list) = v["jobs"].as_array() {
        let list = jobs::limits(list, now["jobs"].as_array().map_or(&[], Vec::as_slice))?;
        if let Some(why) = (list.iter())
            .flat_map(|j| j["entries"].as_array().cloned().unwrap_or_default())
            .filter(|e| !kept(e))
            .find_map(|e| entry_error(groups, &e).or_else(|| barred_error(groups, &rules, &e)))
        {
            return Err(why);
        }
        // Only a model that makes images joins Images, wherever it was before [D298].
        let images = |l: &[Value]| {
            (jobs::named(l, jobs::IMAGES).and_then(|j| j["entries"].as_array().cloned()))
                .unwrap_or_default()
        };
        let had = images(now["jobs"].as_array().map_or(&[], Vec::as_slice));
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
        }
    }
    for rule in rules.iter().filter(|r| !kept(r)) {
        match str_of(rule, "never") {
            "model" => {
                let e = json!({"agent": rule["agent"], "model": rule["model"]});
                if let Some(why) = entry_error(groups, &e) {
                    return Err(why);
                }
            }
            "above" => {
                let effort = str_of(rule, "effort");
                let agent = rule["agent"].as_str();
                let listed = (groups.iter())
                    .filter(|g| agent.is_none_or(|a| g["provider"] == a))
                    .flat_map(|g| g["models"].as_array().cloned().unwrap_or_default())
                    .any(|m| (m["efforts"].as_array().into_iter().flatten()).any(|x| x == effort));
                if !listed {
                    return Err(format!("No model you may use has the effort {effort:?}."));
                }
            }
            _ => {
                return Err("A rule is \"never use a model\" or \"never above an effort\".".into());
            }
        }
    }
    // Left out, the switch stays as it is.
    let review = v.get("review").unwrap_or(&now["review"]) == true;
    (out["rules"], out["reviews"]) = (rules.into(), review.into());
    if let Some(o) = out.as_object_mut() {
        o.remove("review"); // the old key, no longer read [beat-competitors D49]
    }
    Ok(out)
}

/// Saves a new table checked against `now`, the table as it stands, or says why not; the caller
/// holds the lock.
fn save(data: &Path, groups: &[Value], v: &Value, now: &Value) -> io::Result<Option<String>> {
    match checked(groups, v, now, &read(&data.join(FILE))) {
        Ok(kept) => core::write_atomic(&data.join(FILE), kept.to_string().as_bytes()).map(|_| None),
        Err(why) => Ok(Some(why)),
    }
}

/// `routing [--json]`, `routing set <json>`, `routing results` and the daemon's and app's own
/// `routing resume <wid>` and `routing answer <wid> <request> <choice>` [C5, D30].
pub fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    let arg = |i: usize| args.get(i).map(String::as_str).unwrap_or("");
    let groups = || groups(data, None);
    match arg(1) {
        "" | "--json" => {
            let groups = groups();
            let _one = lock(data)?;
            Ok(shown(data, &groups, None))
        }
        "set" => {
            let v: Value = serde_json::from_str(arg(2))
                .map_err(|e| io::Error::other(format!("routing set: {e}")))?;
            let groups = groups();
            let _one = lock(data)?;
            let why = save(data, &groups, &v, &table(data, &groups))?;
            Ok(shown(data, &groups, why))
        }
        "results" => Ok(crate::outcomes::results(data)),
        "resume" => hold::resume(data, arg(2)),
        "answer" => hold::answer(data, arg(2), arg(3), arg(4)),
        _ => Err(io::Error::other(
            "usage: brigadier routing [set <json> | results | resume <wid> | answer <wid> <request> <choice>]",
        )),
    }
}

/// The table as the page reads it [C5], with the page's grey lines; `why` a refused change's.
/// The caller holds the lock.
fn shown(data: &Path, groups: &[Value], why: Option<String>) -> Value {
    let _ = renamed::remember(data, groups);
    let mut t = table(data, groups);
    // An older app reads `offers`; there are none now.
    (t["offers"], t["notes"]) = (json!([]), jobs::notes(groups));
    t["now"] = now::now(data, groups, &t);
    t["ok"] = why.is_none().into();
    if let Some(why) = why {
        (t["error"], t["message"]) = ("invalid".into(), why.into());
    }
    t
}

fn rules_of(saved: &Value) -> Vec<Value> {
    saved["rules"].as_array().cloned().unwrap_or_default()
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
            None => format!("the first model in {job}"),
        },
        _ => "the model asked for".into(),
    };
    (ran["note"].as_str().or(ran["capped"].as_str()).or(step)).map_or(named, String::from)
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

/// Whether worker `id` is held for the user's call and refuses its parent's message: only the user
/// answers it. One held at its limit takes it queued: it goes once a usage read lets it past the
/// limit, or after the card's answer, which stays the user's only way to another model or account.
pub(crate) fn held(data: &Path, id: &str) -> bool {
    core::fold(&core::session_dir(data, id), true)
        .is_ok_and(|f| f.fold.hold.is_some() && f.fold.limit.is_none())
}

/// The entries on other agents in the first job holding `agent`'s `model`, in the user's order,
/// each one the user allows at the effort the rules let it run: the session limit switch's order
/// [D2028, D376]. Those after it first; at the job's end, those above it, which the user ranks
/// higher, so never a silent downgrade. Routing naming none, why, in words (proposed).
pub(crate) fn after(
    data: &Path,
    agent: &str,
    model: &str,
) -> Result<Vec<(String, String, Option<String>)>, String> {
    let groups = groups(data, None);
    let t = table(data, &groups);
    let rules = t["rules"].as_array().cloned().unwrap_or_default();
    let it = |e: &Value| e["agent"] == agent && e["model"] == model;
    let named = (model_of(&groups, agent, model).and_then(|m| m["name"].as_str()))
        .unwrap_or(model)
        .to_string();
    let Some(job) = (t["jobs"].as_array().into_iter().flatten())
        .filter(|j| j["name"] != jobs::IMAGES)
        .find(|j| j["entries"].as_array().is_some_and(|l| l.iter().any(it)))
    else {
        return Err(format!(
            "{named} is in no job in Settings › Routing, so no agent comes next. Add it to a job there."
        ));
    };
    let list = job["entries"].as_array().cloned().unwrap_or_default();
    let at = list.iter().position(it).unwrap_or(0);
    let found: Vec<_> = (list[at + 1..].iter().chain(&list[..at]))
        .filter(|e| e["agent"] != agent)
        .filter_map(|e| {
            let (a, id) = (str_of(e, "agent"), str_of(e, "model"));
            let m = allowed(data, &groups, &rules, a, id).ok()?;
            let (effort, _) = effort_of(&rules, a, m, e["effort"].as_str()).ok()?;
            Some((a.to_string(), id.to_string(), effort))
        })
        .collect();
    if found.is_empty() {
        return Err(format!(
            "{} in Settings › Routing has no model of another agent you allow, so no agent comes next.",
            job["name"].as_str().unwrap_or("Its job")
        ));
    }
    Ok(found)
}

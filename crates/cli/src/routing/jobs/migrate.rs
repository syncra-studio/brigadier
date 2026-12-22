//! Moves a saved table onto the default jobs shipped now: an old default goes unless the user
//! rewrote it, and one still shipped takes its new name and line where it has an old shipped one.

use super::*;

/// Every earlier shipped `(name, line)` of the default jobs still shipped.
const RENEWED: [(&str, &[&str], &[&str]); 4] = [
    (CODE_ID, &[], &["Writing or changing code, with its tests."]),
    (
        DEBUG_ID,
        &["Debug & codebase research", "Look into the codebase"],
        &[
            "Root-cause debugging, performance profiling, tracing, audits, and reading the codebase without editing.",
            "Reading and analysing code without changing it: tracing, audits, explaining how something works. Not reviews.",
            "Reading and analysing code without changing it: tracing, audits, explaining how something works.",
        ],
    ),
    (
        QUICK_ID,
        &["Quick"],
        &[
            "Fast lookups, small one-line edits, and simple checks.",
            "Fast, small steps: computer use, a lookup, a one-line edit.",
            "Look-ups and small edits.",
        ],
    ),
    (
        ORCHESTRATE_ID,
        &["Plan and orchestrate"],
        &["Planning or designing a change, splitting it into jobs and leading the workers."],
    ),
];

/// The default jobs no longer shipped, each with every name and line it shipped with.
const RETIRED: [(&str, &[&str], &[&str]); 2] = [
    (
        WEB_ID,
        &["Web research", "Research the web"],
        &[
            "Searching the web, reading external docs and APIs, and summarizing sources with links.",
            "Finding and reading sources on the web, and summing them up with links.",
        ],
    ),
    (
        DRIVE_ID,
        &["Drive apps & devices", "Drive apps & quick actions"],
        &[
            "Driving the browser, simulators, and computer use, plus multi-step UI walkthroughs and QA.",
            "Driving the browser, simulators, and computer use, plus fast lookups and small actions.",
        ],
    ),
];

/// The tiers from before jobs, which some installs saved as jobs: never locked, so an edited one
/// already is the user's own.
const TIERS: [(&str, &str); 2] = [
    ("Best", "Hard problems, plans and reviews."),
    ("Standard", "Most work."),
];

pub(super) fn migrate(jobs: &mut Vec<Value>) {
    for (id, names, lines) in RENEWED {
        let Some(i) = jobs.iter().position(|j| j["id"] == id) else {
            continue;
        };
        let (name, line) = shipped(id);
        if names.contains(&str_of(&jobs[i], "name")) && !taken(jobs, name) {
            jobs[i]["name"] = name.into();
        }
        if lines.contains(&str_of(&jobs[i], "for")) {
            jobs[i]["for"] = line.into();
        }
    }
    jobs.retain(|j| {
        let tier = successor(str_of(j, "id")) == Some(CODE_ID);
        !(tier && plain(j) && TIERS.contains(&(str_of(j, "name"), str_of(j, "for"))))
    });
    for (id, names, lines) in RETIRED {
        retire(jobs, id, names, lines);
    }
    add_orchestrate(jobs);
    quick::fill_instructions(jobs);
}

/// The name and line `id` ships with now.
fn shipped(id: &str) -> (&'static str, &'static str) {
    (SEEDED.iter().find(|s| s.0 == id)).map_or(("", ""), |s| (s.1, s.2))
}

fn taken(jobs: &[Value], name: &str) -> bool {
    (jobs.iter()).any(|j| str_of(j, "name").eq_ignore_ascii_case(name))
}

/// No instructions of its own: none of the old defaults shipped with any.
fn plain(j: &Value) -> bool {
    str_of(j, "instructions").trim().is_empty()
}

/// Whether the table can take a default job named `name`.
fn fits(jobs: &[Value], name: &str) -> bool {
    let work = jobs.iter().filter(|j| j["id"] != IMAGES_ID).count();
    !taken(jobs, name) && work < MOST
}

/// Takes the old default `id` out, whatever its models. One the user rewrote stays as their own
/// job, under an id that isn't locked. An install without the job that replaces it gets that one,
/// on the old one's models.
fn retire(jobs: &mut Vec<Value>, id: &str, names: &[&str], lines: &[&str]) {
    let Some(i) = jobs.iter().position(|j| j["id"] == id) else {
        return;
    };
    let old = &jobs[i];
    let ours =
        names.contains(&str_of(old, "name")) && lines.contains(&str_of(old, "for")) && plain(old);
    let entries = old["entries"].clone();
    let mode = old["mode"].clone();
    let own = old["own"].clone();
    if ours {
        jobs.remove(i);
    } else {
        jobs[i]["id"] = format!("custom-{id}").into();
    }
    let Some(new) = successor(id).filter(|new| by_id(jobs, new).is_none()) else {
        return;
    };
    if fits(jobs, shipped(new).0) {
        let mut job = default_job(new, entries);
        if mode.is_string() {
            job["mode"] = mode;
        }
        if own.is_array() {
            job["own"] = own;
        }
        jobs.insert(i, job);
    }
}

fn default_job(id: &str, entries: Value) -> Value {
    let (name, line) = shipped(id);
    json!({
        "id": id,
        "name": name,
        "for": line,
        "instructions": quick::default_instructions(id),
        "entries": entries
    })
}

/// Adds `orchestrate` where the table has none and has room, on `Write code`'s models, else on
/// Brigadier's pick.
fn add_orchestrate(jobs: &mut Vec<Value>) {
    if by_id(jobs, ORCHESTRATE_ID).is_some() || !fits(jobs, ORCHESTRATE_NAME) {
        return;
    }
    let code = by_id(jobs, CODE_ID).cloned().unwrap_or_default();
    let mut job = default_job(ORCHESTRATE_ID, code["entries"].clone());
    job["mode"] = match code["entries"].as_array().is_none_or(Vec::is_empty) {
        true => "auto".into(),
        false => code["mode"].clone(),
    };
    if code["own"].is_array() {
        job["own"] = code["own"].clone();
    }
    let at = jobs
        .iter()
        .position(|j| j["id"] == REVIEW_ID || j["id"] == IMAGES_ID)
        .unwrap_or(jobs.len());
    jobs.insert(at, job);
}

/// The default job that does the work of one no longer shipped.
pub(super) fn successor(id: &str) -> Option<&'static str> {
    match id {
        WEB_ID => Some(DEBUG_ID),
        DRIVE_ID => Some(QUICK_ID),
        "best" | "custom-best" | "standard" | "custom-standard" => Some(CODE_ID),
        _ => None,
    }
}

/// Whether `job` took over from the removed default `ran` ran on.
pub(in crate::routing) fn moved(job: &Value, ran: &Value) -> bool {
    let id = match ran["job_id"].as_str().filter(|s| !s.is_empty()) {
        Some(id) => id.to_string(),
        None => legacy_id(str_of(ran, "job")),
    };
    successor(&id).is_some_and(|new| job["id"] == new)
}

/// The entries a retry's `next` step tries after the one that ran: those below it, then, in a job
/// that took over from the one it ran on (`moved`), those above it.
pub(in crate::routing) fn after_entries(mut list: Vec<Value>, ran: &Value) -> Vec<Value> {
    let same = |e: &Value| e["agent"] == ran["agent"] && e["model"] == ran["model"];
    if let Some(i) = list.iter().position(same) {
        let below = list.split_off(i + 1);
        list.pop();
        let above = if ran["moved"] == true { list } else { vec![] };
        list = [below, above].concat();
    }
    list
}

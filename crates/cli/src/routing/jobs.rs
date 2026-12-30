//! The user's jobs [D378, D383, D387, D388]: each has a stable `id`, a `name`, a "use this for"
//! line its agents read, and an ordered list of `{agent, model, effort}` where `effort: null` is
//! Auto (the orchestrator chooses effort per worker). The defaults until the first save; who picks
//! the models is `held`'s.

use super::*;
use brigadier_core::standing::{
    Job,
    extensions::{self, QUICK_FOR},
};
use std::collections::BTreeSet;

pub(super) mod held;
mod migrate;
mod quick;
pub(super) use migrate::{after_entries, moved};
pub(super) use quick::{instructions_of, job_of, limits};
pub(super) mod rank;
pub(super) mod scores;

/// Stable IDs for built-in jobs so renames, retries, failover, and UI state stay intact.
pub(crate) const CODE_ID: &str = "code";
pub(crate) const DEBUG_ID: &str = "debug";
pub(crate) const QUICK_ID: &str = "quick";
pub(crate) const ORCHESTRATE_ID: &str = "orchestrate";
pub(crate) const REVIEW_ID: &str = "review";
pub(crate) const IMAGES_ID: &str = "images";
/// The default jobs no longer shipped, for saved tables and workers that still name them.
pub(super) const WEB_ID: &str = "web";
pub(super) const DRIVE_ID: &str = "drive";

/// The fixed job reviews run on: reordered and edited, never renamed or deleted [D385].
pub(crate) const REVIEW: &str = "Review";
/// The fixed job `--images` runs on: only models that make images, never renamed or deleted, never
/// named with `--job` [D298].
pub(crate) const IMAGES: &str = "Images";
const IMAGES_FOR: &str = "Making or editing images, when your agent has no image tool of its own.";
pub(super) const DEBUG_NAME: &str = "Investigate & solve";
pub(super) const DEBUG_FOR: &str = "Root-cause debugging, tracing, audits, codebase analysis, and deep web research with sourced solutions.";
pub(super) const QUICK_NAME: &str = "Quick actions";
pub(super) const ORCHESTRATE_NAME: &str = "Plan & orchestrate";
pub(super) const ORCHESTRATE_FOR: &str =
    "Lead backup on usage limits, plus delegated planning, architecture, and complex coordination.";

/// The default jobs `(id, name, for)`; entries come from each adapter's ranked seeds.
const SEEDED: [(&str, &str, &str); 5] = [
    (
        CODE_ID,
        "Write code",
        "Writing or changing code, features, refactors, and tests.",
    ),
    (DEBUG_ID, DEBUG_NAME, DEBUG_FOR),
    (QUICK_ID, QUICK_NAME, QUICK_FOR),
    (ORCHESTRATE_ID, ORCHESTRATE_NAME, ORCHESTRATE_FOR),
    (
        REVIEW_ID,
        REVIEW,
        "Adversarial reviews: try to break code or a plan.",
    ),
];

/// Limits on the list, Images not counted [D388 Q14].
pub(super) const MOST: usize = 12;

/// Maps built-in and legacy seeded job names to their stable IDs; custom names get a slug ID.
pub(super) fn legacy_id(name: &str) -> String {
    match name.trim().to_lowercase().as_str() {
        "write code" | "code" => CODE_ID.into(),
        "investigate & solve"
        | "investigate and solve"
        | "debug & codebase research"
        | "look into the codebase"
        | "debug" => DEBUG_ID.into(),
        "web research" | "research the web" | "web" => WEB_ID.into(),
        "drive apps & devices" | "drive apps & quick actions" | "drive" => DRIVE_ID.into(),
        "quick actions" | "quick" => QUICK_ID.into(),
        "plan & orchestrate" | "plan and orchestrate" | "orchestrate" => ORCHESTRATE_ID.into(),
        "review" => REVIEW_ID.into(),
        "images" => IMAGES_ID.into(),
        other => {
            let slug: String = other
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
                .collect();
            let slug = slug.trim_matches('-');
            let slug = if slug.is_empty() { "job" } else { slug };
            let cut: String = slug.chars().take(28).collect();
            format!("custom-{cut}")
        }
    }
}

/// Ensures every job object has a unique stable `id`.
fn ensure_ids(jobs: &mut [Value]) {
    let mut used = BTreeSet::new();
    for j in jobs.iter_mut() {
        let cur = str_of(j, "id").trim().to_string();
        let base = if cur.is_empty() {
            legacy_id(str_of(j, "name"))
        } else {
            cur
        };
        let mut id = base.clone();
        let mut n = 2usize;
        while !used.insert(id.clone()) {
            id = format!("{base}-{n}");
            n += 1;
        }
        j["id"] = id.into();
    }
}

/// `agent`'s default model at Auto effort, or its first listed.
pub(super) fn default_of(groups: &[Value], agent: Option<&str>) -> Option<Value> {
    let g = (groups.iter())
        .filter(|g| agent.is_none_or(|a| g["provider"] == a))
        .find(|g| g["models"].as_array().is_some_and(|m| !m.is_empty()))?;
    let ms = g["models"].as_array()?;
    let m = ms.iter().find(|m| m["default"] == true).or(ms.first())?;
    Some(json!({"agent": g["provider"], "model": m["id"], "effort": null}))
}

/// The default jobs, each on Brigadier's pick (`held::settle` fills it in).
fn seeds() -> Vec<Value> {
    (SEEDED.iter())
        .map(|(job_id, name, line)| {
            json!({
                "id": job_id,
                "name": name,
                "for": line,
                "instructions": quick::default_instructions(job_id),
                "entries": [],
                "mode": "auto"
            })
        })
        .collect()
}

/// The jobs whole: the saved list, else the seeds, rebuilt until first save.
pub(super) fn all(saved: &Value, groups: &[Value]) -> Vec<Value> {
    let has_saved = saved["jobs"].is_array();
    let mut jobs: Vec<Value> = match saved["jobs"].as_array() {
        Some(l) => l.clone(),
        None => {
            let mut jobs = seeds();
            // The quick row from before jobs is the Quick actions job's order [D388 Q4].
            if saved["rows"]["quick"].is_array()
                && let Some(j) = jobs.iter_mut().find(|j| j["id"] == QUICK_ID)
            {
                j["entries"] = saved["rows"]["quick"].clone();
                j["mode"] = Value::Null;
            }
            jobs
        }
    };
    if let Some(j) = jobs
        .iter_mut()
        .find(|j| j["id"] == IMAGES_ID || str_of(j, "name").to_lowercase() == IMAGES.to_lowercase())
    {
        j["id"] = IMAGES_ID.into();
        j["name"] = IMAGES.into();
    } else {
        let old = &saved["images"];
        let (agent, id) = (str_of(old, "agent"), str_of(old, "model"));
        let now = renamed::renamed(saved, groups, agent, id);
        let first = json!({"agent": agent, "model": now.as_deref().unwrap_or(id)});
        // An Images pick from before jobs stays first; with none it's Brigadier's to pick.
        let picked = !id.is_empty();
        let entries = match picked {
            true => rank::rank_drawing(&rules_of(saved), groups, &first),
            false => vec![],
        };
        jobs.push(json!({
            "id": IMAGES_ID,
            "name": IMAGES,
            "for": IMAGES_FOR,
            "instructions": quick::default_instructions(IMAGES_ID),
            "entries": entries,
            "mode": (!picked).then_some("auto")
        }));
    }
    ensure_ids(&mut jobs);
    for l in (jobs.iter_mut().filter_map(Value::as_object_mut))
        .flat_map(|j| j.iter_mut().filter(|(k, _)| *k == "entries" || *k == "own"))
        .filter_map(|(_, l)| l.as_array_mut())
    {
        for i in 0..l.len() {
            let agent = str_of(&l[i], "agent").to_string();
            let Some(id) = renamed::renamed(saved, groups, &agent, str_of(&l[i], "model")) else {
                continue;
            };
            if l.iter()
                .any(|e| e["agent"] == agent.as_str() && e["model"] == id.as_str())
            {
                continue;
            }
            let has = model_of(groups, &agent, &id).is_some_and(|m| {
                (m["efforts"].as_array().into_iter().flatten()).any(|x| *x == l[i]["effort"])
            });
            l[i]["model"] = id.into();
            if !has {
                l[i]["effort"] = Value::Null;
            }
        }
    }
    if has_saved {
        migrate::migrate(&mut jobs);
        ensure_ids(&mut jobs);
    }
    jobs
}

/// Model IDs of `agent` referenced by saved jobs, the old quick row, static seeds, or Git writer.
pub(crate) fn picked(data: &Path, agent: &str) -> Vec<String> {
    let saved = read(&data.join(FILE));
    let mut ids: Vec<String> = if saved["jobs"].is_array() {
        all(&saved, &[])
            .iter()
            .flat_map(|j| [&j["entries"], &j["own"]])
            .flat_map(|l| l.as_array().into_iter().flatten())
            .filter(|e| e["agent"] == agent)
            .map(|e| str_of(e, "model").to_string())
            .collect()
    } else {
        let row = (saved["rows"]["quick"].as_array().into_iter().flatten())
            .filter(|e| e["agent"] == agent)
            .map(|e| str_of(e, "model").to_string());
        let seeded = (adapters::get(agent).into_iter())
            .flat_map(|a| a.seeds().iter().map(|s| s.1.to_string()));
        row.chain(seeded).collect()
    };
    // A model Brigadier holds isn't hidden for turning older either.
    ids.extend(
        (saved["held"].as_object().into_iter().flatten())
            .filter(|(_, h)| h["first"]["agent"] == agent)
            .map(|(_, h)| str_of(&h["first"], "model").to_string()),
    );
    if saved["images"]["agent"] == agent {
        ids.push(str_of(&saved["images"], "model").into());
    }
    if let Ok(Some(c)) = core::writer::choice(data)
        && c.backend == agent
    {
        ids.push(c.model);
    }
    ids
}

/// Lookup a job by stable `id`, case-insensitive `name`, or legacy seeded alias.
pub(super) fn named<'a>(jobs: &'a [Value], query: &str) -> Option<&'a Value> {
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return None;
    }
    (jobs.iter())
        .find(|j| str_of(j, "name").to_lowercase() == q)
        .or_else(|| jobs.iter().find(|j| str_of(j, "id").to_lowercase() == q))
        .or_else(|| {
            let lid = legacy_id(&q);
            let known = is_builtin_id(&lid) || migrate::successor(&lid).is_some();
            known.then(|| by_id_or_alias(jobs, &lid))?
        })
}

pub(super) fn by_id<'a>(jobs: &'a [Value], id: &str) -> Option<&'a Value> {
    (!id.is_empty())
        .then(|| jobs.iter().find(|j| str_of(j, "id") == id))
        .flatten()
}

/// The job with `id`; for one no longer shipped, the user's own rewrite of it, else the default
/// that took over from it.
pub(super) fn by_id_or_alias<'a>(jobs: &'a [Value], id: &str) -> Option<&'a Value> {
    by_id(jobs, id).or_else(|| {
        let new = migrate::successor(id)?;
        by_id(jobs, &format!("custom-{id}")).or_else(|| by_id(jobs, new))
    })
}

pub(super) fn is_builtin_id(id: &str) -> bool {
    matches!(
        id,
        CODE_ID | DEBUG_ID | QUICK_ID | ORCHESTRATE_ID | REVIEW_ID | IMAGES_ID
    )
}

pub(super) fn is_system(j: &Value) -> bool {
    matches!(str_of(j, "id"), REVIEW_ID | IMAGES_ID) || j["name"] == REVIEW || j["name"] == IMAGES
}

pub(super) fn is_seeded(j: &Value) -> bool {
    is_builtin_id(str_of(j, "id"))
        || SEEDED
            .iter()
            .any(|(_, s, _)| s.eq_ignore_ascii_case(str_of(j, "name")))
}

/// The jobs an agent may name with `--job`: all work jobs (not Review or Images).
pub(super) fn startable(jobs: &[Value]) -> impl Iterator<Item = &Value> {
    jobs.iter().filter(|j| !is_system(j))
}

/// Startable jobs with custom jobs before seeded defaults so custom jobs aren't shadowed.
pub(super) fn custom_first(jobs: &[Value]) -> Vec<&Value> {
    let (custom, seeded): (Vec<&Value>, Vec<&Value>) = startable(jobs).partition(|j| !is_seeded(j));
    custom.into_iter().chain(seeded).collect()
}

/// `jobs` as an agent reads them: a shipped line names only the extensions that are on.
pub(super) fn said(data: &Path, jobs: &[Value]) -> Vec<Value> {
    let on = extensions::on(data);
    let mut jobs = jobs.to_vec();
    for j in &mut jobs {
        j["for"] = extensions::shipped(str_of(j, "for"), &on).into();
    }
    jobs
}

/// Startable jobs with their "Use this for" descriptions, one per line.
pub(super) fn listed(jobs: &[Value]) -> String {
    startable(jobs)
        .map(|j| format!("  {}", told(j).line()))
        .collect::<Vec<_>>()
        .join("\n")
}

/// The model a job runs on by the user's own choice, first in their order; None on Brigadier's pick.
pub(super) fn users_pick(j: &Value) -> Option<String> {
    if j["mode"] != "yours" {
        return None;
    }
    let own = j["own"].as_array().or(j["entries"].as_array());
    let e = own?.first()?;
    Some(format!("{} · {}", str_of(e, "agent"), str_of(e, "model")))
}

/// Whether the job named `name` is on such a model.
pub(crate) fn on_users_pick(data: &Path, name: &str) -> bool {
    let t = current(data);
    let jobs = t["jobs"].as_array().map_or(&[][..], Vec::as_slice);
    named(jobs, name).is_some_and(|j| users_pick(j).is_some())
}

fn told(j: &Value) -> Job {
    Job {
        name: str_of(j, "name").into(),
        what: str_of(j, "for").into(),
        picked: users_pick(j),
    }
}

/// The startable jobs for a lead's standing prompt.
pub(super) fn for_lead(jobs: &[Value]) -> Vec<Job> {
    startable(jobs).map(told).collect()
}

/// Refusal message when `--job` is missing, unknown, or names a system job.
pub(super) fn refusal(jobs: &[Value]) -> String {
    format!(
        "Name a work job with --job \"<job>\". Your jobs:\n{}\nOr --model, for a model the user asked for.",
        listed(jobs)
    )
}

pub(super) use super::words::{and, one_model, reasons};

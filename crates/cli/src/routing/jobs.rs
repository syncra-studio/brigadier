//! The user's jobs [D378, D383, D387, D388]: each has a stable `id`, a `name`, a "use this for"
//! line its agents read, and an ordered list of `{agent, model, effort}` where `effort: null` is
//! Auto (the orchestrator chooses effort per worker). Seeds from each adapter until the first save.

use super::*;
use std::collections::BTreeSet;

mod migrate;
mod quick;
pub(super) use migrate::{after_entries, chain_entries, legacy_entries, migrated_legacy};
pub(super) use quick::{instructions_of, job_of, limits};

/// Stable IDs for built-in jobs so renames, retries, failover, and UI state stay intact.
pub(crate) const CODE_ID: &str = "code";
pub(crate) const DEBUG_ID: &str = "debug";
pub(crate) const QUICK_ID: &str = "quick";
pub(crate) const ORCHESTRATE_ID: &str = "orchestrate";
pub(crate) const REVIEW_ID: &str = "review";
pub(crate) const IMAGES_ID: &str = "images";
/// Legacy IDs kept for safe migration of saved tables and alias resolution.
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
pub(super) const QUICK_FOR: &str = "Driving the browser, simulators, and computer use, plus fast lookups, small edits, and simple checks.";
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

/// Saved pre-jobs rows carried over as jobs on legacy installs [D388 Q4].
const CARRIED: [(&str, &str, &str, &str); 3] = [
    ("best", "best", "Best", "Hard problems, plans and reviews."),
    ("standard", "standard", "Standard", "Most work."),
    ("quick", "quick", "Quick", "Look-ups and small edits."),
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

/// For enabled adapters that declare no static seeds (e.g. dynamic multi-vendor catalogs), picks
/// their cheap model for `quick` and their default model for other seeded jobs at Auto effort.
fn unseeded_entry(groups: &[Value], job_id: &str, a: &dyn adapters::Adapter) -> Option<Value> {
    if !a.seeds().is_empty() {
        return None;
    }
    let g = groups.iter().find(|g| g["provider"] == a.name())?;
    let ms = g["models"].as_array().filter(|m| !m.is_empty())?;
    if job_id == QUICK_ID {
        let infos: Vec<adapters::ModelInfo> = ms
            .iter()
            .map(|m| adapters::ModelInfo {
                id: str_of(m, "id").into(),
                name: str_of(m, "name").into(),
                local: m["local"] == true,
                cost: m["cost"].as_f64(),
                legacy: m["legacy"] == true,
                ..Default::default()
            })
            .collect();
        if let Some(id) = a.cheap(None, &infos)
            && model_of(groups, a.name(), &id).is_some()
        {
            return Some(json!({"agent": a.name(), "model": id, "effort": null}));
        }
    }
    default_of(groups, Some(a.name()))
}

/// The default jobs: each adapter's ranked seeds its CLI lists, then unseeded adapters, all at Auto.
pub(super) fn seeds(groups: &[Value]) -> Vec<Value> {
    (SEEDED.iter())
        .map(|(job_id, name, line)| {
            let seed_id = if *job_id == ORCHESTRATE_ID
                && !adapters::all()
                    .into_iter()
                    .any(|a| a.seeds().iter().any(|(jid, ..)| *jid == ORCHESTRATE_ID))
            {
                CODE_ID
            } else {
                *job_id
            };
            let mut ranked: Vec<(u8, usize, Value)> = (adapters::all().into_iter())
                .enumerate()
                .flat_map(|(ai, a)| {
                    a.seeds()
                        .iter()
                        .filter(move |(jid, ..)| *jid == seed_id)
                        .filter_map(move |(_, id, effort, rank)| {
                            let now = renamed::renamed(&Value::Null, groups, a.name(), id);
                            let id = now.as_deref().unwrap_or(id);
                            let m = model_of(groups, a.name(), id)?;
                            let has = |e: &&str| {
                                (m["efforts"].as_array().into_iter().flatten()).any(|x| x == e)
                            };
                            let entry = json!({
                                "agent": a.name(),
                                "model": id,
                                "effort": effort.filter(has)
                            });
                            Some((*rank, ai, entry))
                        })
                })
                .collect();
            ranked.sort_by_key(|(rank, ai, _)| (*rank, *ai));
            let mut entries: Vec<Value> = ranked.into_iter().map(|(_, _, e)| e).collect();
            for a in adapters::all() {
                if let Some(e) = unseeded_entry(groups, job_id, a)
                    && !entries
                        .iter()
                        .any(|x| x["agent"] == e["agent"] && x["model"] == e["model"])
                {
                    entries.push(e);
                }
            }
            if entries.is_empty() {
                entries.extend(default_of(groups, None));
            }
            json!({
                "id": job_id,
                "name": name,
                "for": line,
                "instructions": quick::default_instructions(job_id),
                "entries": entries
            })
        })
        .collect()
}

/// The jobs whole: the saved list, else carried rows + seeds, rebuilt until first save.
pub(super) fn all(saved: &Value, groups: &[Value]) -> Vec<Value> {
    let has_saved = saved["jobs"].is_array();
    let mut jobs: Vec<Value> = match saved["jobs"].as_array() {
        Some(l) => l.clone(),
        None => (CARRIED.iter())
            .filter_map(|(key, id, name, line)| {
                let entries = saved["rows"][key].as_array()?;
                Some(json!({
                    "id": id,
                    "name": name,
                    "for": line,
                    "instructions": quick::default_instructions(id),
                    "entries": entries
                }))
            })
            .chain(seeds(groups).into_iter().filter(|j| {
                // A carried Quick row is the Quick actions job.
                !(j["id"] == QUICK_ID && saved["rows"]["quick"].is_array())
            }))
            .collect(),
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
        let entries = drawing(groups, &first);
        jobs.push(json!({
            "id": IMAGES_ID,
            "name": IMAGES,
            "for": IMAGES_FOR,
            "instructions": quick::default_instructions(IMAGES_ID),
            "entries": entries
        }));
    }
    ensure_ids(&mut jobs);
    for l in jobs.iter_mut().filter_map(|j| j["entries"].as_array_mut()) {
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
        migrate::migrate(&mut jobs, groups);
        ensure_ids(&mut jobs);
    } else {
        quick::fill_instructions(&mut jobs);
    }
    jobs
}

/// The jobs as they stand, dropping entries an enabled agent no longer lists.
pub(super) fn of(saved: &Value, groups: &[Value]) -> Vec<Value> {
    let mut jobs = all(saved, groups);
    for j in &mut jobs {
        if let Some(l) = j["entries"].as_array_mut() {
            l.retain(|e| {
                let a = str_of(e, "agent");
                let lists = |g: &Value| g["models"].as_array().is_some_and(|m| !m.is_empty());
                !groups.iter().any(|g| g["provider"] == a && lists(g))
                    || model_of(groups, a, str_of(e, "model")).is_some()
            });
        }
    }
    jobs
}

/// Model IDs of `agent` referenced by saved jobs, seeds (before first save), or Git writer.
pub(crate) fn picked(data: &Path, agent: &str) -> Vec<String> {
    let saved = read(&data.join(FILE));
    let mut ids: Vec<String> = if saved["jobs"].is_array() {
        all(&saved, &[])
            .iter()
            .flat_map(|j| j["entries"].as_array().into_iter().flatten())
            .filter(|e| e["agent"] == agent)
            .map(|e| str_of(e, "model").to_string())
            .collect()
    } else {
        adapters::get(agent)
            .map(|a| a.seeds().iter().map(|s| s.1.to_string()).collect())
            .unwrap_or_default()
    };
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
            let known = is_builtin_id(&lid) || matches!(lid.as_str(), WEB_ID | DRIVE_ID);
            known.then(|| by_id_or_alias(jobs, &lid))?
        })
}

pub(super) fn by_id<'a>(jobs: &'a [Value], id: &str) -> Option<&'a Value> {
    (!id.is_empty())
        .then(|| jobs.iter().find(|j| str_of(j, "id") == id))
        .flatten()
}

pub(super) fn by_id_or_alias<'a>(jobs: &'a [Value], id: &str) -> Option<&'a Value> {
    by_id(jobs, id).or_else(|| match id {
        WEB_ID => by_id(jobs, DEBUG_ID),
        DRIVE_ID => by_id(jobs, QUICK_ID),
        _ => None,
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

/// Startable jobs with their "Use this for" descriptions, one per line.
pub(super) fn listed(jobs: &[Value]) -> String {
    startable(jobs)
        .map(|j| {
            let (name, line) = (str_of(j, "name"), str_of(j, "for"));
            if line.is_empty() {
                format!("  {name}")
            } else {
                format!("  {name}: {line}")
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Startable `(name, for)` pairs for a lead's standing prompt.
pub(super) fn pairs(jobs: &[Value]) -> Vec<(String, String)> {
    startable(jobs)
        .map(|j| (str_of(j, "name").to_string(), str_of(j, "for").to_string()))
        .collect()
}

/// Refusal message when `--job` is missing, unknown, or names a system job.
pub(super) fn refusal(jobs: &[Value]) -> String {
    format!(
        "Name a work job with --job \"<job>\". Your jobs:\n{}\nOr --model, for a model the user asked for.",
        listed(jobs)
    )
}

/// Seeds the Images job from image-capable models, `draws_first()` leading.
fn drawing(groups: &[Value], first: &Value) -> Vec<Value> {
    let all = groups.iter().flat_map(|g| {
        (g["models"].as_array().into_iter().flatten())
            .filter(|m| m["draws"] == true)
            .map(|m| json!({"agent": g["provider"], "model": m["id"], "effort": null}))
    });
    let first = json!({"agent": first["agent"], "model": first["model"], "effort": null});
    let mut list: Vec<Value> = all.collect();
    let leads = |e: &Value| adapters::get(str_of(e, "agent")).is_some_and(|a| a.draws_first());
    list.sort_by_key(|e| !leads(e));
    let mut agents = vec![];
    list.retain(|e| {
        let new = !agents.contains(&e["agent"]);
        agents.push(e["agent"].clone());
        new && *e != first
    });
    if first["model"].as_str().is_some_and(|m| !m.is_empty()) {
        list.insert(0, first);
    }
    list
}

pub(super) use super::words::{and, one_model, reasons};

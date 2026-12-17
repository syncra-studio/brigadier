//! The user's jobs [D378, D383, D387, D388]: each has a stable `id`, a `name`, a "use this for"
//! line its agents read, and an ordered list of `{agent, model, effort}` where `effort: null` is
//! Auto (the orchestrator chooses effort per worker). Seeds from each adapter until the first save.

use super::*;
use std::collections::BTreeSet;

mod quick;
pub(super) use quick::job_of;

/// Stable IDs for built-in jobs so renames, retries, failover, and UI state stay intact.
pub(crate) const CODE_ID: &str = "code";
pub(crate) const DEBUG_ID: &str = "debug";
pub(crate) const WEB_ID: &str = "web";
pub(crate) const DRIVE_ID: &str = "drive";
pub(crate) const QUICK_ID: &str = "quick";
pub(crate) const REVIEW_ID: &str = "review";
pub(crate) const IMAGES_ID: &str = "images";

/// The fixed job reviews run on: reordered and edited, never renamed or deleted [D385].
pub(crate) const REVIEW: &str = "Review";
/// The fixed job `--images` runs on: only models that make images, never renamed or deleted, never
/// named with `--job` [D298].
pub(crate) const IMAGES: &str = "Images";
const IMAGES_FOR: &str = "Making or editing images, when your agent has no image tool of its own.";

/// The default jobs `(id, name, for)`; entries come from each adapter's ranked seeds.
const SEEDED: [(&str, &str, &str); 6] = [
    (
        CODE_ID,
        "Write code",
        "Writing or changing code, features, refactors, and tests.",
    ),
    (
        DEBUG_ID,
        "Debug & codebase research",
        "Root-cause debugging, performance profiling, tracing, audits, and reading the codebase without editing.",
    ),
    (
        WEB_ID,
        "Web research",
        "Searching the web, reading external docs and APIs, and summarizing sources with links.",
    ),
    (
        DRIVE_ID,
        "Drive apps & devices",
        "Driving the browser, simulators, and computer use, plus multi-step UI walkthroughs and QA.",
    ),
    (
        QUICK_ID,
        "Quick actions",
        "Fast lookups, small one-line edits, and simple checks.",
    ),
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
const NAME: usize = 40;
const LINE: usize = 160;

/// Maps built-in and legacy seeded job names to their stable IDs; custom names get a slug ID.
pub(super) fn legacy_id(name: &str) -> String {
    match name.trim().to_lowercase().as_str() {
        "write code" | "code" => CODE_ID.into(),
        "debug & codebase research" | "look into the codebase" | "debug" => DEBUG_ID.into(),
        "web research" | "research the web" | "web" => WEB_ID.into(),
        "drive apps & devices" | "drive apps & quick actions" | "drive" => DRIVE_ID.into(),
        "quick actions" | "quick" => QUICK_ID.into(),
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
            let mut ranked: Vec<(u8, usize, Value)> = (adapters::all().into_iter())
                .enumerate()
                .flat_map(|(ai, a)| {
                    a.seeds()
                        .iter()
                        .filter(|(jid, ..)| jid == job_id)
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
            json!({"id": job_id, "name": name, "for": line, "entries": entries})
        })
        .collect()
}

/// The jobs whole: the saved list, else carried rows + seeds, rebuilt until first save.
pub(super) fn all(saved: &Value, groups: &[Value]) -> Vec<Value> {
    let mut jobs: Vec<Value> = match saved["jobs"].as_array() {
        Some(l) => l.clone(),
        None => (CARRIED.iter())
            .filter_map(|(key, id, name, line)| {
                let entries = saved["rows"][key].as_array()?;
                Some(json!({"id": id, "name": name, "for": line, "entries": entries}))
            })
            .chain(seeds(groups).into_iter().filter(|j| {
                // A carried Quick row is the Quick actions job.
                !(j["id"] == QUICK_ID && saved["rows"]["quick"].is_array())
            }))
            .collect(),
    };
    quick::split(&mut jobs, groups);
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
        jobs.push(json!({"id": IMAGES_ID, "name": IMAGES, "for": IMAGES_FOR, "entries": entries}));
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
            is_builtin_id(&lid).then(|| jobs.iter().find(|j| str_of(j, "id") == lid))?
        })
}

pub(super) fn by_id<'a>(jobs: &'a [Value], id: &str) -> Option<&'a Value> {
    (!id.is_empty())
        .then(|| jobs.iter().find(|j| str_of(j, "id") == id))
        .flatten()
}

pub(super) fn is_builtin_id(id: &str) -> bool {
    matches!(
        id,
        CODE_ID | DEBUG_ID | WEB_ID | DRIVE_ID | QUICK_ID | REVIEW_ID | IMAGES_ID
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

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= NAME
        && id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
}

/// Validates a new job list: limits, unique names/IDs, and built-in/system jobs preserved.
pub(super) fn limits(jobs: &[Value], now: &[Value]) -> Result<Vec<Value>, String> {
    if jobs
        .iter()
        .filter(|j| j["id"] != IMAGES_ID && j["name"] != IMAGES)
        .count()
        > MOST
    {
        return Err(format!("You can have up to {MOST} jobs."));
    }
    let mut seen_names: Vec<String> = vec![];
    let mut seen_ids: BTreeSet<String> = BTreeSet::new();
    let mut out = vec![];
    for j in jobs {
        let name = str_of(j, "name").trim();
        let line = str_of(j, "for").trim();
        if name.is_empty() {
            return Err("A job needs a name.".into());
        }
        if name.chars().count() > NAME {
            return Err(format!(
                "A job's name is at most {NAME} characters: {name:?} is longer."
            ));
        }
        let raw_id = str_of(j, "id").trim();
        let id = if valid_id(raw_id) {
            raw_id.to_string()
        } else {
            let inferred = legacy_id(name);
            if is_builtin_id(&inferred) && !seen_ids.contains(&inferred) {
                inferred
            } else {
                format!("job-{}", &adapters::uuid()[..8])
            }
        };
        if !is_builtin_id(&id) && line.is_empty() {
            return Err(format!(
                "Say what {name:?} is for so agents know when to pick it."
            ));
        }
        if line.chars().count() > LINE {
            return Err(format!(
                "A job's \"use this for\" is at most {LINE} characters: {name}'s is longer."
            ));
        }
        if seen_names.contains(&name.to_lowercase()) {
            return Err(format!(
                "You have two jobs named {name:?}. Give each its own name."
            ));
        }
        if !seen_ids.insert(id.clone()) {
            return Err(format!("Duplicate job id {id:?}."));
        }
        seen_names.push(name.to_lowercase());
        let entries = j["entries"].as_array().cloned().unwrap_or_default();
        let old = by_id(now, &id).or_else(|| named(now, name));
        let was_empty = old.is_some_and(|o| o["entries"].as_array().is_none_or(Vec::is_empty));
        if id != IMAGES_ID && entries.is_empty() && !was_empty {
            return Err(format!("Add at least one model to {name:?}."));
        }
        out.push(json!({"id": id, "name": name, "for": line, "entries": entries}));
    }
    if !out.iter().any(|j| j["id"] == REVIEW_ID) {
        return Err(format!(
            "The {REVIEW} job stays: reviews run on it. You can reorder and change its models, not rename or delete it."
        ));
    }
    if !out.iter().any(|j| j["id"] == IMAGES_ID) {
        return Err(format!(
            "The {IMAGES} job stays: image work runs on it. You can reorder and change its models, not rename or delete it."
        ));
    }
    for old in now.iter().filter(|j| is_builtin_id(str_of(j, "id"))) {
        let oid = str_of(old, "id");
        let oname = str_of(old, "name");
        match out.iter().find(|j| j["id"] == oid) {
            None => {
                return Err(format!(
                    "The {oname} job stays: it's one of the default jobs. You can reorder it and change its description and models, not delete it."
                ));
            }
            Some(kept) if str_of(kept, "name") != oname => {
                return Err(format!(
                    "The {oname} job keeps its name: you can reorder it and change its description and models."
                ));
            }
            Some(_) => {}
        }
    }
    Ok(out)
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

//! Safe migration of shipped routing defaults on existing installs, and legacy model-order
//! helpers so pre-upgrade `web` and `drive` worker chains keep their retry and failover order.

use super::*;

/// Historical shipped `debug` names and descriptions, migrated to Investigate & solve when untouched.
const OLD_DEBUG_NAMES: [&str; 2] = ["Debug & codebase research", "Look into the codebase"];
const OLD_DEBUG_FOR: [&str; 2] = [
    "Root-cause debugging, performance profiling, tracing, audits, and reading the codebase without editing.",
    "Reading and analysing code without changing it: tracing, audits, explaining how something works. Not reviews.",
];

/// Historical shipped `web` `(name, for, gen1)` defaults merged into `debug` when untouched.
const OLD_WEB: [(&str, &str, bool); 2] = [
    (
        "Web research",
        "Searching the web, reading external docs and APIs, and summarizing sources with links.",
        false,
    ),
    (
        "Research the web",
        "Finding and reading sources on the web, and summing them up with links.",
        true,
    ),
];

/// Historical shipped `drive` `(name, for)` defaults merged into `quick` when untouched.
const OLD_DRIVE: [(&str, &str); 2] = [
    (
        "Drive apps & devices",
        "Driving the browser, simulators, and computer use, plus multi-step UI walkthroughs and QA.",
    ),
    (
        "Drive apps & quick actions",
        "Driving the browser, simulators, and computer use, plus fast lookups and small actions.",
    ),
];

/// Historical shipped `quick` descriptions updated when untouched.
const OLD_QUICK_FOR: [&str; 2] = [
    "Fast lookups, small one-line edits, and simple checks.",
    "Fast, small steps: computer use, a lookup, a one-line edit.",
];

const OLD_ORCHESTRATE_NAME: &str = "Plan and orchestrate";
const OLD_ORCHESTRATE_FOR: &str =
    "Planning or designing a change, splitting it into jobs and leading the workers.";

/// Migrates saved routing tables safely: updates untouched shipped defaults, merges untouched
/// legacy `web` into `debug` and `drive` into `quick`, adds `orchestrate` from `Write code`'s
/// ordered entries when capacity and names allow, and fills missing default instructions.
pub(super) fn migrate(jobs: &mut Vec<Value>, groups: &[Value]) {
    migrate_debug(jobs, groups);
    migrate_quick(jobs, groups);
    migrate_orchestrate(jobs, groups);
    quick::fill_instructions(jobs);
}

fn has_other_named(jobs: &[Value], skip: usize, name: &str) -> bool {
    jobs.iter()
        .enumerate()
        .any(|(i, j)| i != skip && str_of(j, "name").eq_ignore_ascii_case(name))
}

fn migrate_debug(jobs: &mut Vec<Value>, groups: &[Value]) {
    let Some(di) = jobs.iter().position(|j| j["id"] == DEBUG_ID) else {
        return;
    };
    if OLD_DEBUG_NAMES
        .iter()
        .copied()
        .any(|n| str_of(&jobs[di], "name").eq_ignore_ascii_case(n))
        && !has_other_named(jobs, di, DEBUG_NAME)
    {
        jobs[di]["name"] = DEBUG_NAME.into();
    }
    if OLD_DEBUG_FOR
        .iter()
        .copied()
        .any(|f| str_of(&jobs[di], "for") == f)
    {
        jobs[di]["for"] = DEBUG_FOR.into();
    }
    if groups.is_empty() {
        return;
    }
    if let Some(wi) = jobs.iter().position(|j| j["id"] == WEB_ID)
        && let Some((_, _, gen1)) = OLD_WEB.iter().copied().find(|&(n, f, _)| {
            str_of(&jobs[wi], "name").eq_ignore_ascii_case(n) && str_of(&jobs[wi], "for") == f
        })
        && jobs[wi].get("instructions").is_none_or(Value::is_null)
        && untouched_entries(&jobs[wi], WEB_ID, groups, gen1)
    {
        jobs.remove(wi);
    }
}

fn migrate_quick(jobs: &mut Vec<Value>, groups: &[Value]) {
    if let Some(qi) = jobs.iter().position(|j| j["id"] == QUICK_ID) {
        if str_of(&jobs[qi], "name").eq_ignore_ascii_case(QUICK_NAME)
            && OLD_QUICK_FOR
                .iter()
                .copied()
                .any(|f| str_of(&jobs[qi], "for") == f)
        {
            jobs[qi]["for"] = QUICK_FOR.into();
        }
        if groups.is_empty() {
            return;
        }
        if let Some(dri) = jobs.iter().position(|j| j["id"] == DRIVE_ID)
            && OLD_DRIVE.iter().copied().any(|(n, f)| {
                str_of(&jobs[dri], "name").eq_ignore_ascii_case(n) && str_of(&jobs[dri], "for") == f
            })
            && jobs[dri].get("instructions").is_none_or(Value::is_null)
            && untouched_entries(&jobs[dri], DRIVE_ID, groups, false)
        {
            jobs.remove(dri);
        }
        return;
    }
    // Gen 2 installs had only `drive` ("Drive apps & quick actions") and no `quick` job.
    if let Some(dri) = jobs.iter().position(|j| j["id"] == DRIVE_ID)
        && OLD_DRIVE
            .iter()
            .copied()
            .any(|(n, _)| str_of(&jobs[dri], "name").eq_ignore_ascii_case(n))
        && !has_other_named(jobs, dri, QUICK_NAME)
    {
        jobs[dri]["id"] = QUICK_ID.into();
        jobs[dri]["name"] = QUICK_NAME.into();
        if OLD_DRIVE
            .iter()
            .copied()
            .any(|(_, f)| str_of(&jobs[dri], "for") == f)
        {
            jobs[dri]["for"] = QUICK_FOR.into();
        }
    }
}

fn migrate_orchestrate(jobs: &mut Vec<Value>, groups: &[Value]) {
    if let Some(oi) = jobs.iter().position(|j| j["id"] == ORCHESTRATE_ID) {
        if str_of(&jobs[oi], "name").eq_ignore_ascii_case(OLD_ORCHESTRATE_NAME)
            && !has_other_named(jobs, oi, ORCHESTRATE_NAME)
        {
            jobs[oi]["name"] = ORCHESTRATE_NAME.into();
        }
        if jobs[oi]["for"] == OLD_ORCHESTRATE_FOR {
            jobs[oi]["for"] = ORCHESTRATE_FOR.into();
        }
        return;
    }
    let conflict = jobs
        .iter()
        .any(|j| str_of(j, "name").eq_ignore_ascii_case(ORCHESTRATE_NAME));
    let work = jobs
        .iter()
        .filter(|j| j["id"] != IMAGES_ID && !str_of(j, "name").eq_ignore_ascii_case(IMAGES))
        .count();
    if conflict || work >= MOST {
        return;
    }
    let entries = by_id(jobs, CODE_ID)
        .and_then(|j| j["entries"].as_array().cloned())
        .filter(|e| !e.is_empty())
        .unwrap_or_else(|| {
            seeds(groups)
                .into_iter()
                .find(|j| j["id"] == ORCHESTRATE_ID)
                .and_then(|j| j["entries"].as_array().cloned())
                .unwrap_or_default()
        });
    let job = json!({
        "id": ORCHESTRATE_ID,
        "name": ORCHESTRATE_NAME,
        "for": ORCHESTRATE_FOR,
        "instructions": quick::default_instructions(ORCHESTRATE_ID),
        "entries": entries,
    });
    let at = jobs
        .iter()
        .position(|j| j["id"] == REVIEW_ID || j["id"] == IMAGES_ID)
        .unwrap_or(jobs.len());
    jobs.insert(at, job);
}

type Pairs = Vec<(String, String)>;

/// Historical shipped `(agent, model)` order for a legacy job (`web` or `drive`), returning
/// `(ranked, by_adapter)`. Empty when no enabled provider lists a matching model.
fn legacy_order(groups: &[Value], old_id: &str) -> (Pairs, Pairs) {
    if !matches!(old_id, WEB_ID | DRIVE_ID) {
        return (vec![], vec![]);
    }
    let mut ranked: Vec<(u8, usize, String, String)> = vec![];
    let mut by_adapter: Vec<(String, String)> = vec![];
    let mut unseeded: Vec<(String, String)> = vec![];
    for (ai, a) in adapters::all().into_iter().enumerate() {
        for (_, id, _, rank) in a.seeds().iter().filter(|(jid, ..)| *jid == old_id) {
            let now = renamed::renamed(&Value::Null, groups, a.name(), id);
            let id = now.as_deref().unwrap_or(id);
            if model_of(groups, a.name(), id).is_some() {
                ranked.push((*rank, ai, a.name().to_string(), id.to_string()));
                by_adapter.push((a.name().to_string(), id.to_string()));
            }
        }
        if a.seeds().is_empty()
            && let Some(e) = default_of(groups, Some(a.name()))
        {
            let pair = (
                str_of(&e, "agent").to_string(),
                str_of(&e, "model").to_string(),
            );
            if !unseeded.contains(&pair) {
                unseeded.push(pair);
            }
        }
    }
    ranked.sort_by_key(|(rank, ai, _, _)| (*rank, *ai));
    let mut shipped: Vec<(String, String)> =
        ranked.into_iter().map(|(_, _, a, m)| (a, m)).collect();
    for pair in unseeded {
        if !shipped.contains(&pair) {
            shipped.push(pair.clone());
        }
        if !by_adapter.contains(&pair) {
            by_adapter.push(pair);
        }
    }
    if shipped.is_empty()
        && let Some(e) = default_of(groups, None)
    {
        let pair = (
            str_of(&e, "agent").to_string(),
            str_of(&e, "model").to_string(),
        );
        shipped.push(pair.clone());
        by_adapter.push(pair);
    }
    (shipped, by_adapter)
}

/// Whether `job`'s entries exactly match the historical shipped list for legacy `old_id` (no
/// pinned efforts, no removed, added, duplicated, or reordered models).
fn untouched_entries(job: &Value, old_id: &str, groups: &[Value], gen1: bool) -> bool {
    let entries = job["entries"].as_array().map_or(&[][..], Vec::as_slice);
    if entries.is_empty() || entries.iter().any(|e| !e["effort"].is_null()) {
        return false;
    }
    let (shipped, by_adapter) = legacy_order(groups, old_id);
    if shipped.is_empty() {
        return false;
    }
    let pairs: Vec<(String, String)> = entries
        .iter()
        .map(|e| {
            (
                str_of(e, "agent").to_string(),
                str_of(e, "model").to_string(),
            )
        })
        .collect();
    pairs == shipped || (gen1 && pairs == by_adapter)
}

/// When `ran` belonged to a legacy `web` or `drive` job merged away by migration, returns
/// `(legacy_id, gen1)` so existing retry/failover chains keep their historical model order.
pub(in crate::routing) fn migrated_legacy(
    all: &[Value],
    ran: &Value,
) -> Option<(&'static str, bool)> {
    let lid = match ran["job_id"].as_str().filter(|s| !s.is_empty()) {
        Some(WEB_ID) => WEB_ID,
        Some(DRIVE_ID) => DRIVE_ID,
        Some(_) => return None,
        None => {
            let name = ran["job"].as_str()?;
            if all
                .iter()
                .any(|j| str_of(j, "name").eq_ignore_ascii_case(name))
            {
                return None;
            }
            match legacy_id(name).as_str() {
                WEB_ID => WEB_ID,
                DRIVE_ID => DRIVE_ID,
                _ => return None,
            }
        }
    };
    if by_id(all, lid).is_some() {
        return None;
    }
    let gen1 = lid == WEB_ID
        && ran["job"]
            .as_str()
            .is_some_and(|n| n.eq_ignore_ascii_case("research the web"));
    Some((lid, gen1))
}

/// Historical seeded entries for a migrated-away legacy job (`web` or `drive`).
pub(in crate::routing) fn legacy_entries(groups: &[Value], old_id: &str, gen1: bool) -> Vec<Value> {
    let (shipped, by_adapter) = legacy_order(groups, old_id);
    let pairs = if gen1 { by_adapter } else { shipped };
    pairs
        .into_iter()
        .map(|(agent, model)| json!({"agent": agent, "model": model, "effort": null}))
        .collect()
}

/// Entries for an existing worker's failover chain, preserving legacy `web`/`drive` order.
pub(in crate::routing) fn chain_entries(
    all: &[Value],
    groups: &[Value],
    ran: &Value,
    job: Option<&Value>,
    images: bool,
) -> Vec<Value> {
    if images {
        return by_id(all, IMAGES_ID)
            .or_else(|| named(all, IMAGES))
            .and_then(|j| j["entries"].as_array().cloned())
            .unwrap_or_default();
    }
    if let Some((lid, gen1)) = migrated_legacy(all, ran) {
        let legacy = legacy_entries(groups, lid, gen1);
        if !legacy.is_empty() {
            return legacy;
        }
    }
    job.and_then(|j| j["entries"].as_array().cloned())
        .unwrap_or_default()
}

/// Entries after the one that ran for a retry's `next` step, preserving migrated legacy order.
pub(in crate::routing) fn after_entries(
    groups: &[Value],
    mut list: Vec<Value>,
    ran: &Value,
) -> Vec<Value> {
    if let Some(lid) = ran["legacy"].as_str() {
        let legacy = legacy_entries(groups, lid, ran["gen1"] == true);
        if !legacy.is_empty() {
            list = legacy;
        }
    }
    let same = |e: &Value| e["agent"] == ran["agent"] && e["model"] == ran["model"];
    list.drain(..list.iter().position(same).map_or(0, |i| i + 1));
    list
}

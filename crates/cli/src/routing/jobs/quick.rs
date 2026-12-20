//! Default job instructions, safe migration of shipped defaults on existing installs, job lookup
//! for driving/look-ups, and per-worker instruction resolution.

use super::*;
use std::collections::BTreeSet;

const NAME: usize = 40;
const LINE: usize = 160;
const INSTRUCTIONS: usize = 2000;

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

/// Default instructions shipped for each built-in job; custom jobs start empty.
pub(super) fn default_instructions(id: &str) -> &'static str {
    match id {
        CODE_ID => {
            "Read the relevant code and callers before editing so changes fit existing patterns. Make the smallest complete change that solves the brief, keep edits strictly within your assigned files, and make no unasked refactors or extras. Verify edge cases, run the requested checks, and report any caveats or unchecked paths plainly."
        }
        DEBUG_ID => {
            "Trace the problem in the codebase, logs, and runtime state first to confirm the real root cause before proposing fixes; verify every claim directly in files or command output instead of guessing. When external APIs, libraries, platform behavior, or architectural solutions matter, research the web broadly across multiple angles and compare real options. Use your provider's native read-only subagents in parallel for independent codebase audits and web research when available, and check their evidence yourself before relying on it. Cite exact file paths, line numbers, and reliable primary sources with links. Return concrete, actionable fixes with tradeoffs, and state clearly what is still uncertain or unverified. Make no unasked edits."
        }
        QUICK_ID => {
            "Keep actions fast, focused, and minimal. For browser, simulator, or desktop driving, inspect the live UI state before acting, follow the exact steps requested, and report what you actually observed with evidence. For lookups, small edits, or simple checks, answer directly without broad exploration or unasked changes."
        }
        ORCHESTRATE_ID => {
            "Verify assumptions against the actual codebase and constraints before designing. Use your provider's native read-only subagents in parallel for independent codebase audits or research when available, and verify their findings yourself. Produce a clear, concrete plan with exact file ownership, shared interfaces, risks, and verification steps. Surface genuine product or architecture tradeoffs and unknowns plainly, and make no unasked code edits."
        }
        REVIEW_ID => {
            "Focus on real bugs, regressions, security issues, data loss, and missing requirements introduced by the change. Verify every claim against the code, its callers, and current docs rather than guessing; use native read-only subagents in parallel for large diffs when available and check their evidence yourself. Make no edits, and report zero findings when none meet the bar."
        }
        IMAGES_ID => {
            "Follow the brief's visual requirements, composition, aspect ratio, and style accurately. Save generated or edited images to the requested paths, inspect the result when possible to catch obvious artifacts, and make no unasked edits outside the requested image files."
        }
        _ => "",
    }
}

/// Fills missing `"instructions"` fields on jobs without overwriting explicit clearing (`""`).
pub(super) fn fill_instructions(jobs: &mut [Value]) {
    for j in jobs.iter_mut() {
        if j.get("instructions").is_some_and(Value::is_string) {
            continue;
        }
        let id = str_of(j, "id").to_string();
        j["instructions"] = default_instructions(&id).into();
    }
}

/// Migrates saved routing tables safely: updates untouched shipped defaults, merges untouched
/// legacy `web` into `debug` and `drive` into `quick`, adds `orchestrate` from `Write code`'s
/// ordered entries when capacity and names allow, and fills missing default instructions.
pub(super) fn migrate(jobs: &mut Vec<Value>, groups: &[Value]) {
    migrate_debug(jobs, groups);
    migrate_quick(jobs, groups);
    migrate_orchestrate(jobs, groups);
    fill_instructions(jobs);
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
        "instructions": default_instructions(ORCHESTRATE_ID),
        "entries": entries,
    });
    let at = jobs
        .iter()
        .position(|j| j["id"] == REVIEW_ID || j["id"] == IMAGES_ID)
        .unwrap_or(jobs.len());
    jobs.insert(at, job);
}

/// Whether `job`'s entries are untouched shipped seeds for legacy `old_id` (no pinned efforts, no
/// duplicates or added models, and in the shipped order — or adapter order for Gen 1 saves).
fn untouched_entries(job: &Value, old_id: &str, groups: &[Value], gen1: bool) -> bool {
    let entries = job["entries"].as_array().map_or(&[][..], Vec::as_slice);
    if entries.is_empty() {
        return true;
    }
    if entries.iter().any(|e| !e["effort"].is_null()) {
        return false;
    }
    let mut ranked: Vec<(u8, usize, String, String)> = vec![];
    let mut raw: Vec<(String, String)> = vec![];
    let mut by_adapter: Vec<(String, String)> = vec![];
    for (ai, a) in adapters::all().into_iter().enumerate() {
        let mut seeded = false;
        for (_, id, _, rank) in a.seeds().iter().filter(|(jid, ..)| *jid == old_id) {
            seeded = true;
            raw.push((a.name().into(), (*id).into()));
            let now = renamed::renamed(&Value::Null, groups, a.name(), id);
            let id = now.as_deref().unwrap_or(id);
            if model_of(groups, a.name(), id).is_some() {
                ranked.push((*rank, ai, a.name().into(), id.into()));
                by_adapter.push((a.name().into(), id.into()));
            }
        }
        if !seeded
            && a.seeds().is_empty()
            && let Some(e) = default_of(groups, Some(a.name()))
        {
            let pair = (str_of(&e, "agent").into(), str_of(&e, "model").into());
            ranked.push((u8::MAX, ai, pair.0.clone(), pair.1.clone()));
            by_adapter.push(pair);
        }
    }
    ranked.sort_by_key(|(rank, ai, _, _)| (*rank, *ai));
    let shipped: Vec<(String, String)> = ranked.into_iter().map(|(_, _, a, m)| (a, m)).collect();
    let pairs: Vec<(String, String)> = entries
        .iter()
        .map(|e| (str_of(e, "agent").into(), str_of(e, "model").into()))
        .collect();
    if pairs.iter().enumerate().any(|(i, p)| pairs[i + 1..].contains(p))
        || !pairs.iter().all(|p| shipped.contains(p) || raw.contains(p))
    {
        return false;
    }
    let in_order = |order: &[(String, String)]| {
        let mut last = None::<usize>;
        for p in &pairs {
            if let Some(at) = order.iter().position(|x| x == p) {
                if last.is_some_and(|prev| at <= prev) {
                    return false;
                }
                last = Some(at);
            }
        }
        true
    };
    in_order(&shipped) || (gen1 && in_order(&by_adapter))
}

/// The job whose name or line names the first of `words` that one names, custom jobs before the
/// seeded ones; else the built-in that does that work: preserved `drive` or `quick` for driving,
/// `quick` for look-ups.
pub(in crate::routing) fn job_of<'a>(jobs: &'a [Value], words: &[&str]) -> Option<&'a Value> {
    let all = custom_first(jobs);
    let says = |j: &Value, w: &str| {
        let has = |k: &str| str_of(j, k).to_lowercase().contains(w);
        has("name") || has("for")
    };
    let any = |of: &[&str]| words.iter().any(|w| of.contains(w));
    (words.iter())
        .find_map(|w| all.iter().find(|j| says(j, w)).copied())
        .or_else(|| {
            if any(&["computer", "simulator", "emulator", "browser"]) {
                by_id(jobs, DRIVE_ID).or_else(|| by_id(jobs, QUICK_ID))
            } else {
                any(&["lookup", "look-up", "quick"]).then(|| by_id(jobs, QUICK_ID))?
            }
        })
}

/// The worker's own job `(name, instructions)` from its `ran` record, or None when it has no job
/// or its job's instructions are empty/cleared.
pub(in crate::routing) fn instructions_of(data: &Path, ran: &Value) -> Option<(String, String)> {
    let images = ran["images"] == true;
    let job_id = ran["job_id"].as_str().filter(|s| !s.is_empty());
    let job_name = ran["job"].as_str().filter(|s| !s.is_empty());
    if !images && job_id.is_none() && job_name.is_none() {
        return None;
    }
    let t = crate::routing::current(data);
    let all = t["jobs"].as_array().map_or(&[][..], Vec::as_slice);
    let job = if images {
        by_id(all, IMAGES_ID).or_else(|| named(all, IMAGES))
    } else if let Some(id) = job_id {
        by_id(all, id).or_else(|| named(all, id))
    } else {
        job_name.and_then(|name| named(all, name))
    }?;
    let text = str_of(job, "instructions").trim();
    (!text.is_empty()).then(|| (str_of(job, "name").to_string(), text.to_string()))
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= NAME
        && id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
}

/// Validates a new job list: limits, unique names/IDs, editable instructions, and built-in jobs.
pub(in crate::routing) fn limits(jobs: &[Value], now: &[Value]) -> Result<Vec<Value>, String> {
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
        let instructions = match j.get("instructions") {
            Some(Value::String(s)) => {
                let s = s.trim();
                if s.chars().count() > INSTRUCTIONS {
                    return Err(format!(
                        "A job's instructions are at most {INSTRUCTIONS} characters: {name}'s are longer."
                    ));
                }
                s.to_string()
            }
            Some(Value::Null) => String::new(),
            Some(_) => return Err(format!("A job's instructions must be text: {name}'s aren't.")),
            None => old
                .and_then(|o| o["instructions"].as_str())
                .unwrap_or("")
                .to_string(),
        };
        let was_empty = old.is_some_and(|o| o["entries"].as_array().is_none_or(Vec::is_empty));
        if id != IMAGES_ID && entries.is_empty() && !was_empty {
            return Err(format!("Add at least one model to {name:?}."));
        }
        out.push(json!({"id": id, "name": name, "for": line, "instructions": instructions, "entries": entries}));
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
                    "The {oname} job stays: it's one of the default jobs. You can reorder it and change its description, instructions and models, not delete it."
                ));
            }
            Some(kept) if str_of(kept, "name") != oname => {
                return Err(format!(
                    "The {oname} job keeps its name: you can reorder it and change its description, instructions and models."
                ));
            }
            Some(_) => {}
        }
    }
    Ok(out)
}

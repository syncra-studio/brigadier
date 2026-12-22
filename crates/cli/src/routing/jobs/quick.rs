//! Default job instructions, job lookup for driving/look-ups, per-worker instruction resolution,
//! and routing table validation.

use super::*;
use std::collections::BTreeSet;

const NAME: usize = 40;
const LINE: usize = 160;
const INSTRUCTIONS: usize = 2000;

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

/// Fills missing `"instructions"` on built-in jobs without overwriting explicit clearing (`""`).
pub(super) fn fill_instructions(jobs: &mut [Value]) {
    for j in jobs.iter_mut() {
        if j.get("instructions").is_some_and(Value::is_string) {
            continue;
        }
        let text = default_instructions(str_of(j, "id"));
        if !text.is_empty() {
            j["instructions"] = text.into();
        }
    }
}

/// The job whose name or line names the first of `words` that one names, custom jobs before the
/// seeded ones; else the built-in `quick` for driving and look-ups.
pub(in crate::routing) fn job_of<'a>(jobs: &'a [Value], words: &[&str]) -> Option<&'a Value> {
    let all = custom_first(jobs);
    let says = |j: &Value, w: &str| {
        let has = |k: &str| str_of(j, k).to_lowercase().contains(w);
        has("name") || has("for")
    };
    (words.iter())
        .find_map(|w| all.iter().find(|j| says(j, w)).copied())
        .or_else(|| {
            let quick = [
                "computer",
                "simulator",
                "emulator",
                "browser",
                "lookup",
                "look-up",
                "quick",
            ];
            let any = words.iter().any(|w| quick.contains(w));
            any.then(|| by_id(jobs, QUICK_ID))?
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
        by_id_or_alias(all, id)
    } else {
        job_name.and_then(|name| named(all, name))
    }?;
    let text = str_of(job, "instructions").trim();
    (!text.is_empty()).then(|| (str_of(job, "name").to_string(), text.to_string()))
}

/// Canonicalizes a sent entry list: `auto: true` slots drop transient `agent`/`model`;
/// user-chosen slots keep `{agent, model, effort}` without duplicates.
pub(super) fn clean_list(list: &[Value]) -> Result<Vec<Value>, String> {
    let mut out = vec![];
    for e in list {
        let effort = match e.get("effort") {
            None | Some(Value::Null) => Value::Null,
            Some(Value::String(s)) if s.trim().is_empty() => Value::Null,
            Some(Value::String(s)) => Value::String(s.clone()),
            Some(_) => return Err("An entry's effort must be text or null.".into()),
        };
        if held::is_auto(e) {
            out.push(json!({"auto": true, "effort": effort}));
        } else {
            let entry =
                json!({"agent": str_of(e, "agent"), "model": str_of(e, "model"), "effort": effort});
            if !out.iter().any(|x| {
                !held::is_auto(x) && x["agent"] == entry["agent"] && x["model"] == entry["model"]
            }) {
                out.push(entry);
            }
        }
    }
    Ok(out)
}

/// Strips transient `agent`/`model` from `auto: true` entries before saving to disk.
pub(super) fn strip_auto(list: &[Value]) -> Vec<Value> {
    list.iter()
        .map(|e| match held::is_auto(e) {
            true => json!({"auto": true, "effort": e["effort"]}),
            false => e.clone(),
        })
        .collect()
}

/// A sent job's `mode` and cleaned `own`. An older app sends neither: its job turns the user's own
/// only where its entries aren't what the job tries now.
fn sent(j: &Value, old: Option<&Value>) -> Result<(Value, Value), String> {
    let null = Value::Null;
    let kept = |k: &str| old.map_or(&null, |o| &o[k]).clone();
    let clean = |v: Value| -> Result<Value, String> {
        match v.as_array() {
            Some(list) => Ok(clean_list(list)?.into()),
            None => Ok(v),
        }
    };
    if !j["mode"].is_string() {
        let entries = j["entries"].as_array().cloned().unwrap_or_default();
        return match old {
            Some(o) if held::same_order(&o["entries"], &j["entries"]) => {
                Ok((kept("mode"), clean(kept("own"))?))
            }
            _ => Ok(("yours".into(), clean_list(&entries)?.into())),
        };
    }
    if j["mode"] == "auto" {
        return Ok(("auto".into(), clean(j.get("own").cloned().unwrap_or_else(|| kept("own")))?));
    }
    let own = [j["own"].clone(), kept("own"), kept("entries")]
        .into_iter()
        .find(Value::is_array);
    Ok(("yours".into(), own.map_or(Ok(json!([])), clean)?))
}

/// Checks new entries in `list` against `groups`, `rules` and Images' drawing requirement.
pub(in crate::routing) fn check_entries(
    groups: &[Value],
    rules: &[Value],
    list: &[Value],
    now: &Value,
) -> Result<(), String> {
    let same_entry = |a: &Value, b: &Value| {
        !held::is_auto(a)
            && a["agent"] == b["agent"]
            && a["model"] == b["model"]
            && a["effort"] == b["effort"]
    };
    let kept = |x: &Value| {
        (now["jobs"].as_array().into_iter().flatten())
            .flat_map(|j| [&j["entries"], &j["own"]])
            .flat_map(|l| l.as_array().into_iter().flatten())
            .any(|y| same_entry(y, x))
    };
    if let Some(why) = (list.iter())
        .flat_map(|j| j["own"].as_array().cloned().unwrap_or_default())
        .filter(|e| !held::is_auto(e) && !kept(e))
        .find_map(|e| entry_error(groups, &e).or_else(|| rules::barred_error(groups, rules, &e)))
    {
        return Err(why);
    }
    let images = |l: &[Value]| {
        (named(l, IMAGES).and_then(|j| j["own"].as_array().cloned())).unwrap_or_default()
    };
    let was = now["jobs"].as_array().map_or(&[][..], Vec::as_slice);
    let had = images(was);
    if let Some(why) = (images(list).iter())
        .filter(|e| {
            !held::is_auto(e)
                && !had
                    .iter()
                    .any(|y| !held::is_auto(y) && y["agent"] == e["agent"] && y["model"] == e["model"])
        })
        .find_map(|e| {
            let (agent, id) = (str_of(e, "agent"), str_of(e, "model"));
            let m = model_of(groups, agent, id)?;
            let name = m["name"].as_str().unwrap_or(id);
            (m["draws"] != true)
                .then(|| format!("{name} doesn't make images, so it can't be in {IMAGES}."))
        })
    {
        return Err(why);
    }
    Ok(())
}

/// Writes the settled jobs into `saved`, the user's own orders whole.
pub(in crate::routing) fn keep(saved: &mut Value, now: &held::Settled) {
    let mut jobs = now.jobs.clone();
    for j in &mut jobs {
        if let Some(own) = j["own"].as_array() {
            j["own"] = strip_auto(own).into();
        }
        if j["mode"] == "yours" {
            j["entries"] = j["own"].clone();
        }
        if let Some(o) = j.as_object_mut() {
            o.remove("on");
            o.remove("kept");
        }
    }
    saved.as_object_mut().map(|o| o.remove("picks"));
    saved["jobs"] = jobs.into();
}

/// Switches every job in `jobs` to `mode: "auto"`, keeping any saved user order in `own`.
pub(in crate::routing) fn set_all_auto(jobs: &mut [Value]) {
    for j in jobs {
        if j["mode"] == "yours" && !j["own"].is_array() {
            j["own"] = j["entries"].clone();
        }
        (j["mode"], j["entries"]) = ("auto".into(), json!([]));
    }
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
        let was_blank = by_id(now, &id).is_some_and(|o| str_of(o, "for").trim().is_empty());
        if !is_builtin_id(&id) && line.is_empty() && !was_blank {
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
        let old = by_id(now, &id).or_else(|| named(now, name));
        let (mode, own) = sent(j, old)?;
        let yours = mode == "yours";
        let instructions = match j.get("instructions") {
            Some(Value::String(s)) => {
                let s = s.trim();
                if s.chars().count() > INSTRUCTIONS {
                    return Err(format!(
                        "A job's instructions are at most {INSTRUCTIONS} characters: {name}'s are longer."
                    ));
                }
                Some(s.to_string())
            }
            Some(Value::Null) => Some(String::new()),
            Some(_) => {
                return Err(format!(
                    "A job's instructions must be text: {name}'s aren't."
                ));
            }
            None => old
                .and_then(|o| o["instructions"].as_str())
                .map(String::from),
        };
        let empty = |l: &Value| l.as_array().is_some_and(Vec::is_empty);
        if id != IMAGES_ID && yours && empty(&own) && !old.is_some_and(|o| empty(&o["own"])) {
            return Err(format!("Add at least one model to {name:?}."));
        }
        let entries = match yours {
            true => own.clone(),
            false => old.map_or_else(|| json!([]), |o| o["entries"].clone()),
        };
        let mut job = json!({"id": id, "name": name, "for": line, "entries": entries, "mode": mode, "own": own});
        if let Some(instructions) = instructions {
            job["instructions"] = instructions.into();
        }
        out.push(job);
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

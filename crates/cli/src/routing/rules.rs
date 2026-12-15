//! The rules' checks [D338, D341, D376]: a model a "never use" rule bars, an effort above a
//! "never above" cap, at every launch, in the pickers and for a worker's entries.

use super::*;

/// Every launch's check, as `Spec::rules` [D376, D388 Q9 Q10, D392 P9]: a model a "never use" rule
/// bars is refused in the rule's words, so the user picks another; an effort above a cap runs at
/// the cap. Not a worker's whole `allowed`: a session keeps a model hidden or no longer listed.
pub(crate) fn launch(
    data: &Path,
    cwd: &str,
    agent: &str,
    model: Option<&str>,
    effort: Option<&str>,
) -> Result<core::Ruled, String> {
    let rules = rules_of(&read(&data.join(FILE)));
    let touched = (rules.iter())
        .any(|r| r["agent"] == agent || (r["never"] == "above" && r["agent"].is_null()));
    if !touched {
        return Ok(core::Ruled::default());
    }
    // The agent's whole listed catalogue, hidden models too: the pickers' is filtered [D2082]. The
    // launch folder's check as the pickers read it (checked.rs) [C27]. One that listed nothing
    // (failed, or empty) takes home's here only, to find what a rule bars or caps: it never allows.
    let listed_in = |cwd: &str| -> Vec<Value> {
        let mut args = vec!["agents".to_string(), "--cached".into()];
        if !cwd.is_empty() {
            args.extend(["--cwd".into(), cwd.into()]);
        }
        let check = crate::setup::run(data, &args).unwrap_or_default();
        (check["agents"].as_array().into_iter().flatten())
            .filter(|c| c["name"] == agent)
            .flat_map(|c| c["models"].as_array().into_iter().flatten())
            .cloned()
            .collect()
    };
    let mut listed = listed_in(cwd);
    if listed.is_empty() {
        listed = listed_in("");
    }
    // Nothing to check a rule naming it against: refused, never run unchecked [C96].
    if listed.is_empty() && rules.iter().any(|r| r["agent"] == agent) {
        let name = adapters::get(agent).map_or(agent, |a| a.label());
        return Err(format!(
            "Couldn't read {name}'s models to check your rules. Check it in Providers."
        ));
    }
    // Unpicked, it runs its CLI's default model.
    let id = model
        .or_else(|| (listed.iter().find(|m| m["default"] == true)).and_then(|m| m["id"].as_str()));
    // A renamed model is barred and capped under either id.
    let groups = [json!({"provider": agent, "models": listed})];
    let saved = renamed::settled(data, &groups);
    let rules = rules_of(&saved);
    let now = id.and_then(|id| renamed::renamed(&saved, &groups, agent, id));
    let m = (now.as_deref().or(id)).and_then(|id| listed.iter().find(|m| m["id"] == id));
    if let Some(id) = (now.as_deref().or(id)).filter(|id| barred(&rules, agent, id)) {
        let name = m.and_then(|m| m["name"].as_str()).unwrap_or(id);
        return Err(format!("{name} is barred by your rule; pick another model"));
    }
    let effort = m
        .and_then(|m| effort_of(&rules, agent, m, effort).ok())
        .filter(|(_, note)| note.is_some())
        .and_then(|(e, _)| e);
    let ids = || listed.iter().filter_map(|m| m["id"].as_str());
    // No older version: one named pins its family's alias to it ("haiku" ran Haiku 4.5) [D376].
    let mut models: Vec<String> = (listed.iter().filter(|m| m["legacy"] != true))
        .filter_map(|m| m["id"].as_str())
        .filter(|x| !barred(&rules, agent, x) && Some(*x) != id)
        .map(String::from)
        .collect();
    // Its own model stays, listed or not.
    models.extend(id.map(String::from));
    let models = ids().any(|x| barred(&rules, agent, x)).then_some(models);
    Ok(core::Ruled {
        effort,
        touched,
        models,
    })
}

/// The pickers' models: none a rule bars, no effort above a cap [D376].
pub(crate) fn picks(data: &Path, groups: &mut [Value]) {
    let rules = rules_of(&renamed::settled(data, groups));
    for g in groups {
        let agent = str_of(g, "provider").to_string();
        let Some(ms) = g["models"].as_array_mut() else {
            continue;
        };
        ms.retain(|m| !barred(&rules, &agent, str_of(m, "id")));
        for m in ms {
            let efforts: Vec<String> = (m["efforts"].as_array().into_iter().flatten())
                .filter_map(|e| e.as_str().map(String::from))
                .collect();
            let refs: Vec<&str> = efforts.iter().map(String::as_str).collect();
            let Some(cap) = cap(&rules, &agent, &refs) else {
                continue;
            };
            m["efforts"] = json!(efforts[..=cap]);
            if (m["default_effort"].as_str())
                .is_some_and(|d| !efforts[..=cap].iter().any(|e| e == d))
            {
                m["default_effort"] = efforts[cap].clone().into();
            }
        }
    }
}

pub(super) fn barred(rules: &[Value], agent: &str, id: &str) -> bool {
    (rules.iter()).any(|r| r["never"] == "model" && r["agent"] == agent && r["model"] == id)
}

/// Resolves the effective effort and provenance for a chosen model.
/// - User pin in Routing (`entry_pin`) always wins over orchestrator `--effort`.
/// - When on Auto (`entry_pin == None`), orchestrator's semantic `--effort` (`low|medium|high|max`)
///   or Review diff-size effort maps cleanly onto `efforts` (or `None` when the model has no efforts).
pub(super) fn resolve_effort(
    m: &Value,
    explicit_model: bool,
    is_review: bool,
    entry_pin: Option<&str>,
    asked_effort: Option<&str>,
    review_size: Option<&str>,
    model_id: &str,
) -> Result<(Option<String>, &'static str), Value> {
    let efforts: Vec<String> = (m["efforts"].as_array().into_iter().flatten())
        .filter_map(|x| x.as_str().map(String::from))
        .collect();
    let default_effort = m["default_effort"].as_str();
    let mapped = |want: &str| adapters::map_effort(&efforts, want).map(String::from);
    if explicit_model {
        let Some(req) = asked_effort else {
            return Ok((None, "auto"));
        };
        if efforts.is_empty() {
            return Err(workers::refuse(&format!(
                "{model_id} has no effort levels."
            )));
        }
        if let Some(exact) = efforts.iter().find(|e| e.eq_ignore_ascii_case(req)) {
            return Ok((Some(exact.clone()), "orchestrator"));
        }
        if adapters::canonical_effort_rank(req).is_some()
            && let Some(m) = mapped(req)
        {
            return Ok((Some(m), "orchestrator"));
        }
        return Err(workers::refuse(&format!(
            "{model_id} has no effort {req:?}."
        )));
    }
    if efforts.is_empty() {
        return Ok((None, "none"));
    }
    if let Some(pin) = entry_pin {
        return Ok((mapped(pin), "pinned"));
    }
    if is_review {
        return match review_size {
            Some(sz) => Ok((mapped(sz), "review_size")),
            None => Ok((mapped("high"), "review_default")),
        };
    }
    match asked_effort {
        Some(req) => Ok((mapped(req), "orchestrator")),
        None => Ok((
            default_effort
                .map(String::from)
                .or_else(|| mapped("medium")),
            "auto",
        )),
    }
}

/// The effort words agents share, low to high: for a model whose own list lacks a rule's.
const EFFORTS: [&str; 7] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

/// The highest effort `agent`'s model may run at by the "never above" rules, by its own list;
/// one without the rule's effort, its highest below it by the shared words ("never above high"
/// leaves none, low, medium of none, low, medium, xhigh) [D376, D392 P9]; its lowest where none of
/// its own are among them, so the rule holds.
pub(super) fn cap(rules: &[Value], agent: &str, efforts: &[&str]) -> Option<usize> {
    let rank = |e: &str| EFFORTS.iter().position(|x| *x == e);
    (rules.iter())
        .filter(|r| r["never"] == "above" && (r["agent"].is_null() || r["agent"] == agent))
        .filter_map(|r| {
            let top = str_of(r, "effort");
            (efforts.iter().position(|e| *e == top)).or_else(|| {
                let top = rank(top)?;
                let unknown = !efforts.is_empty() && efforts.iter().all(|e| rank(e).is_none());
                (efforts
                    .iter()
                    .rposition(|e| rank(e).is_some_and(|k| k < top)))
                .or(unknown.then_some(0))
            })
        })
        .min()
}

/// The model of an entry the user allows: listed, not hidden, not barred, its agent on [D338,
/// D2079, D2082]; or why not.
pub(super) fn allowed<'a>(
    data: &Path,
    groups: &'a [Value],
    rules: &[Value],
    agent: &str,
    id: &str,
) -> Result<&'a Value, String> {
    if !groups.iter().any(|g| g["provider"] == agent) {
        return Err(format!(
            "{agent:?} isn't an agent you may use. `brigadier models` lists them."
        ));
    }
    if settings::models_off(data, agent).iter().any(|m| m == id) {
        return Err(format!("{id} is hidden in Settings, so no worker runs it."));
    }
    let m = model_of(groups, agent, id).ok_or_else(|| {
        format!("{id:?} isn't a model of {agent} you may use. `brigadier models` lists them.")
    })?;
    if barred(rules, agent, id) {
        return Err(format!("A rule in Settings › Routing says never use {id}."));
    }
    Ok(m)
}

/// Why an entry was passed by, after its model's name and for one or several.
pub(super) const FULL: &str = "had no account with room";

/// Why the switch's next reviewer passed an entry by [D3026].
pub(super) const TRIED_REVIEW: &str = "failed or met its limit reviewing this";

/// Why an entry was passed by when its agent has no account it may use: its Use pick and this
/// computer's login signed out, with switching off [C36] (proposed).
pub(super) const NO_LOGIN: &str = "had no signed-in account";

/// An entry `allowed` refuses, by its name, and why.
pub(super) fn unusable(
    data: &Path,
    groups: &[Value],
    rules: &[Value],
    agent: &str,
    id: &str,
) -> (String, &'static str) {
    let name = model_of(groups, agent, id).and_then(|m| m["name"].as_str());
    let why = match () {
        _ if !groups.iter().any(|g| g["provider"] == agent) => {
            "can't run (its agent is off or not set up)"
        }
        _ if settings::models_off(data, agent).iter().any(|m| m == id) => {
            "can't run (hidden in Settings)"
        }
        _ if barred(rules, agent, id) => "can't run (barred by your rule)",
        _ => "can't run (its agent doesn't list it now)",
    };
    (name.unwrap_or(id).into(), why)
}

/// The effort an entry runs at: its own (or `--effort`), else the model's default; one above a
/// rule, or a default its CLI doesn't say, runs at the highest the rule allows, with a note, asked
/// for outright too [D338, D376]. Err: the model has no such effort.
pub(super) fn effort_of(
    rules: &[Value],
    agent: &str,
    m: &Value,
    want: Option<&str>,
) -> Result<(Option<String>, Option<String>), String> {
    let id = str_of(m, "id");
    let efforts: Vec<&str> = (m["efforts"].as_array().into_iter().flatten())
        .filter_map(Value::as_str)
        .collect();
    if let Some(w) = want.filter(|w| !efforts.contains(w)) {
        return Err(format!(
            "{id} has no effort {w:?}. `brigadier models` lists its efforts."
        ));
    }
    let now = want.or(m["default_effort"].as_str());
    let at = now.and_then(|e| efforts.iter().position(|x| *x == e));
    match (cap(rules, agent, &efforts), at) {
        (Some(cap), at) if at.is_none_or(|at| at > cap) => Ok((
            Some(efforts[cap].into()),
            Some(format!("{id} runs at {} by your rule", efforts[cap])),
        )),
        _ => Ok((want.map(String::from), None)),
    }
}

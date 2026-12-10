//! The user's jobs [D378, D383, D387, D388]: each a name, a "use this for" line its agents read,
//! and an ordered list of agent · model · effort. Seeds from each adapter until the first save
//! [D392 P1]; saved Best, Standard and Quick rows carried over as jobs [D388 Q4, D392 P3].

use super::*;

/// The fixed job reviews run on: reordered and edited, never renamed or deleted [D385].
pub(crate) const REVIEW: &str = "Review";

/// The fixed job `--images` runs on: only models that make images, never renamed or deleted, never
/// named with `--job` [D298].
pub(crate) const IMAGES: &str = "Images";
const IMAGES_FOR: &str = "Making or editing images, when your agent has no image tool of its own.";

/// The default jobs and their lines; the entries are each adapter's own [D392 P1].
const SEEDED: [(&str, &str); 6] = [
    ("Write code", "Writing or changing code, with its tests."),
    (
        "Look into the codebase",
        "Reading and analysing code without changing it: tracing, audits, explaining how something works. Not reviews.",
    ),
    (
        "Research the web",
        "Finding and reading sources on the web, and summing them up with links.",
    ),
    (
        "Plan and orchestrate",
        "Planning or designing a change, splitting it into jobs and leading the workers.",
    ),
    (
        "Quick actions",
        "Fast, small steps: computer use, a lookup, a one-line edit.",
    ),
    (REVIEW, "Adversarial reviews: try to break code or a plan."),
];

/// Saved rows, by their key, become jobs of these names and lines, in this order [D388 Q4].
const CARRIED: [(&str, &str, &str); 3] = [
    ("best", "Best", "Hard problems, plans and reviews."),
    ("standard", "Standard", "Most work."),
    ("quick", "Quick", "Look-ups and small edits."),
];

/// Limits on the list, Images not counted [D388 Q14].
const MOST: usize = 12;
const NAME: usize = 40;
const LINE: usize = 160;

/// `agent`'s default model at its default effort, or its first listed: a seed job left empty's,
/// and `--agent`'s where its job has none on it.
pub(super) fn default_of(groups: &[Value], agent: Option<&str>) -> Option<Value> {
    let g = (groups.iter())
        .filter(|g| agent.is_none_or(|a| g["provider"] == a))
        .find(|g| g["models"].as_array().is_some_and(|m| !m.is_empty()))?;
    let ms = g["models"].as_array()?;
    let m = ms.iter().find(|m| m["default"] == true).or(ms.first())?;
    Some(json!({"agent": g["provider"], "model": m["id"], "effort": null}))
}

/// The default jobs: each adapter's seeds its CLI lists, in adapter order; an effort its model
/// lacks runs at the model's default.
fn seeds(groups: &[Value]) -> Vec<Value> {
    (SEEDED.iter())
        .map(|(name, line)| {
            let mut entries: Vec<Value> = (adapters::all().into_iter())
                .flat_map(|a| a.seeds().iter().map(move |s| (a.name(), s)))
                .filter(|(_, (job, ..))| job == name)
                .filter_map(|(a, (_, id, effort))| {
                    let now = renamed::renamed(&Value::Null, groups, a, id);
                    let id = now.as_deref().unwrap_or(id);
                    let m = model_of(groups, a, id)?;
                    let has =
                        |e: &&str| (m["efforts"].as_array().into_iter().flatten()).any(|x| x == e);
                    Some(json!({"agent": a, "model": id, "effort": effort.filter(has)}))
                })
                .collect();
            if entries.is_empty() {
                entries.extend(default_of(groups, None));
            }
            json!({"name": name, "for": line, "entries": entries})
        })
        .collect()
}

/// The jobs whole: the saved list, else the saved rows carried over and then the seeds, rebuilt on
/// each read until the first save [D392 P3]. A model its agent renamed stays, under its new id.
pub(super) fn all(saved: &Value, groups: &[Value]) -> Vec<Value> {
    let mut jobs: Vec<Value> = match saved["jobs"].as_array() {
        Some(l) => l.clone(),
        None => (CARRIED.iter())
            .filter_map(|(key, name, line)| {
                let entries = saved["rows"][key].as_array()?;
                Some(json!({"name": name, "for": line, "entries": entries}))
            })
            .chain(seeds(groups))
            .collect(),
    };
    // Images seeds from the models that make images until it's saved, a saved pick first, kept
    // where its agent is off now as other jobs' entries are; a job named so, in any case, is it [D298].
    if let Some(j) = jobs
        .iter_mut()
        .find(|j| str_of(j, "name").to_lowercase() == IMAGES.to_lowercase())
    {
        j["name"] = IMAGES.into();
    } else {
        let old = &saved["images"];
        let (agent, id) = (str_of(old, "agent"), str_of(old, "model"));
        let now = renamed::renamed(saved, groups, agent, id);
        let first = json!({"agent": agent, "model": now.as_deref().unwrap_or(id)});
        let entries = drawing(groups, &first);
        jobs.push(json!({"name": IMAGES, "for": IMAGES_FOR, "entries": entries}));
    }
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

/// The jobs as they stand. An entry its agent no longer lists (gone, or hidden in Settings) is
/// dropped, so it never blocks a save; an agent off, or one that lists nothing now, keeps its entries.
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

/// The ids of `agent`'s models the user's jobs, unmoved images choice and Write with hold, as saved.
pub(crate) fn picked(data: &Path, agent: &str) -> Vec<String> {
    let saved = read(&data.join(FILE));
    let jobs = all(&saved, &[]);
    let mut ids: Vec<String> = (jobs.iter())
        .flat_map(|j| j["entries"].as_array().into_iter().flatten())
        .chain(saved.get("images"))
        .filter(|e| e["agent"] == agent)
        .map(|e| str_of(e, "model").to_string())
        .collect();
    let writer = core::writer::choice(data).ok().flatten();
    ids.extend(writer.filter(|c| c.backend == agent).map(|c| c.model));
    ids
}

/// The job a mockup worker starts on: the user's own named "Mockups", else "Write code" [D555].
pub(crate) fn mockup_job(data: &Path) -> String {
    let t = current(data);
    let all = t["jobs"].as_array().map_or(&[][..], Vec::as_slice);
    (named(all, "Mockups"))
        .map_or("Write code", |j| str_of(j, "name"))
        .to_string()
}

/// A job by name, ignoring case.
pub(super) fn named<'a>(jobs: &'a [Value], name: &str) -> Option<&'a Value> {
    (jobs.iter()).find(|j| str_of(j, "name").to_lowercase() == name.trim().to_lowercase())
}

/// Whether `name` is one of the default seeded jobs.
pub(super) fn is_seeded(name: &str) -> bool {
    SEEDED.iter().any(|(s, _)| s.eq_ignore_ascii_case(name))
}

/// The jobs an agent names with `--job`: all but Review and Images.
pub(super) fn startable(jobs: &[Value]) -> impl Iterator<Item = &Value> {
    jobs.iter()
        .filter(|j| j["name"] != REVIEW && j["name"] != IMAGES)
}

/// Startable jobs with user-created custom jobs before seeded defaults, so custom jobs aren't
/// shadowed by seeded lines like "Quick actions".
pub(super) fn custom_first(jobs: &[Value]) -> Vec<&Value> {
    let (custom, seeded): (Vec<&Value>, Vec<&Value>) =
        startable(jobs).partition(|j| !is_seeded(str_of(j, "name")));
    custom.into_iter().chain(seeded).collect()
}

/// Startable jobs with their "Use this for" descriptions, one per line.
pub(super) fn listed(jobs: &[Value]) -> String {
    startable(jobs)
        .map(|j| {
            let name = str_of(j, "name");
            let line = str_of(j, "for");
            if line.is_empty() {
                format!("  {name}")
            } else {
                format!("  {name}: {line}")
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Startable `(name, for)` pairs, for a lead's standing prompt and mid-session change detection.
pub(super) fn pairs(jobs: &[Value]) -> Vec<(String, String)> {
    startable(jobs)
        .map(|j| (str_of(j, "name").to_string(), str_of(j, "for").to_string()))
        .collect()
}

/// Records the startable jobs a lead session started with if not yet recorded (e.g. on warm or
/// first launch), inside `sessions/<id>/` so session delete removes it automatically.
pub(super) fn seed_told(data: &Path, sid: &str, list: &[(String, String)]) {
    let dir = core::session_dir(data, sid);
    let path = dir.join("jobs-told.json");
    if dir.is_dir() && !path.exists() {
        let _ = fs::write(&path, json!(list).to_string());
    }
}

/// One quiet note appended to a running lead's next turn when the user added, edited, or removed
/// startable jobs in Settings › Routing since the lead last saw them. Empty when unchanged, for
/// workers, or on a brand-new session whose standing prompt already carries the current list.
pub(crate) fn updated(data: &Path, sid: &str) -> String {
    let Ok(spec) = core::load(data, sid) else {
        return String::new();
    };
    if spec.naked {
        return String::new();
    }
    let dir = core::session_dir(data, sid);
    let path = dir.join("jobs-told.json");
    let t = super::current(data);
    let all = t["jobs"].as_array().map_or(&[][..], Vec::as_slice);
    let now = json!(pairs(all));
    let Ok(bytes) = fs::read(&path) else {
        if dir.is_dir() {
            let _ = fs::write(&path, now.to_string());
        }
        return String::new();
    };
    let was: Value = serde_json::from_slice(&bytes).unwrap_or_default();
    if was == now {
        return String::new();
    }
    let _ = fs::write(&path, now.to_string());
    format!(
        "\n\nThe user updated their jobs in Settings › Routing (`brigadier start --job \"<name>\"`):\n{}",
        listed(all)
    )
}

/// A start with neither `--job` nor `--model`, or an unknown job [D387].
pub(super) fn refusal(jobs: &[Value]) -> String {
    format!(
        "Name a job with --job \"<job>\". Your jobs:\n{}\nOr --model, for a model the user asked for.",
        listed(jobs)
    )
}

/// A new list's own checks: its limits, and Review, Images and the table's `now` default jobs kept
/// [D388 Q14, D385, D298]. Its entries are checked with the rules, by the caller.
pub(super) fn limits(jobs: &[Value], now: &[Value]) -> Result<Vec<Value>, String> {
    if jobs.iter().filter(|j| j["name"] != IMAGES).count() > MOST {
        return Err(format!("You can have up to {MOST} jobs."));
    }
    let mut seen: Vec<String> = vec![];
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
        if !is_seeded(name) && name != IMAGES && line.is_empty() {
            return Err(format!(
                "Say what {name:?} is for so agents know when to pick it."
            ));
        }
        if line.chars().count() > LINE {
            return Err(format!(
                "A job's \"use this for\" is at most {LINE} characters: {name}'s is longer."
            ));
        }
        if seen.contains(&name.to_lowercase()) {
            return Err(format!(
                "You have two jobs named {name:?}. Give each its own name."
            ));
        }
        seen.push(name.to_lowercase());
        let entries = j["entries"].as_array().cloned().unwrap_or_default();
        let was_empty = named(now, name)
            .is_some_and(|old| old["entries"].as_array().is_none_or(Vec::is_empty));
        if name != IMAGES && entries.is_empty() && !was_empty {
            return Err(format!("Add at least one model to {name:?}."));
        }
        out.push(json!({"name": name, "for": line, "entries": entries}));
    }
    if !out.iter().any(|j| j["name"] == REVIEW) {
        return Err(format!(
            "The {REVIEW} job stays: reviews run on it. You can reorder and change its models, not rename or delete it."
        ));
    }
    if !out.iter().any(|j| j["name"] == IMAGES) {
        return Err(format!(
            "The {IMAGES} job stays: image work runs on it. You can reorder and change its models, not rename or delete it."
        ));
    }
    // A default job the table has keeps its name; one a saved list lacks already stays gone.
    let gone = (SEEDED.iter().filter_map(|(name, _)| named(now, name)))
        .map(|j| str_of(j, "name"))
        .find(|name| !out.iter().any(|j| j["name"] == *name));
    if let Some(name) = gone {
        return Err(format!(
            "The {name} job stays: it's one of the default jobs. You can reorder it and change its line and models, not rename or delete it."
        ));
    }
    Ok(out)
}

/// The Images job's seed [D298, D337]: the user's old Images model first, then each agent's first
/// model that makes images, the agent whose adapter asks to go first leading, then the others in
/// the pickers' order, each at its own default effort. The rest are added from Add model.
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

/// "A", "A and B", "A, B and C".
pub(super) fn and(words: &[String]) -> String {
    match words {
        [] => String::new(),
        [one] => one.clone(),
        [rest @ .., last] => format!("{} and {last}", rest.join(", ")),
    }
}

/// "A and B had no account with room, and C can't run (barred by your rule)".
pub(super) fn reasons(passed: &[(String, &str)]) -> String {
    let mut whys: Vec<&str> = vec![];
    for (_, why) in passed {
        if !whys.contains(why) {
            whys.push(why);
        }
    }
    let said: Vec<String> = (whys.iter())
        .map(|why| {
            let names: Vec<String> = (passed.iter().filter(|p| p.1 == *why))
                .map(|p| p.0.clone())
                .collect();
            format!("{} {why}", and(&names))
        })
        .collect();
    said.join(", and ")
}

/// The page's two grey lines, from the user's agents' own capabilities and names [D392 P1].
pub(super) fn notes(groups: &[Value]) -> Value {
    let agents: Vec<&dyn adapters::Adapter> = (groups.iter())
        .filter_map(|g| adapters::get(str_of(g, "provider")))
        .collect();
    let names = |f: &dyn Fn(&dyn adapters::Adapter) -> bool, own: bool| -> Vec<String> {
        (agents.iter())
            .filter(|a| f(**a))
            .map(|a| a.short_label().to_string() + if own { "'s" } else { "" })
            .collect()
    };
    let planners = names(&|a| a.plans(), true);
    let others = names(&|a| !a.plans(), false);
    let mut review = match planners.is_empty() {
        true => String::new(),
        false => format!("Plans are reviewed from {} plan mode.", and(&planners)),
    };
    if !others.is_empty() {
        let (verb, their) = if others.len() == 1 {
            ("doesn't", "its")
        } else {
            ("don't", "their")
        };
        review += &format!(
            "{}{} {verb} hand Brigadier a plan, so {their} plans aren't reviewed.",
            if review.is_empty() { "" } else { " " },
            and(&others)
        );
    }
    json!({"review": review, "rules": ""})
}

/// The jobs and rules in words, for the agent's `brigadier models` [C5].
pub(crate) fn said(t: &Value) -> String {
    let entries = |j: &Value| {
        let list: Vec<String> = (j["entries"].as_array().into_iter().flatten())
            .map(|e| {
                let effort = e["effort"]
                    .as_str()
                    .map_or(String::new(), |x| format!(" · {x}"));
                format!("{} · {}{effort}", str_of(e, "agent"), str_of(e, "model"))
            })
            .collect();
        match list.is_empty() {
            true => "no model yet".into(),
            false => list.join(", then "),
        }
    };
    // What a start of it runs now, as Settings › Routing says it [D23].
    let now = |j: &Value| {
        (t["now"][str_of(j, "name")]["runs"].as_str())
            .map_or(String::new(), |r| format!("    Now: {r}\n"))
    };
    let jobs = t["jobs"].as_array().cloned().unwrap_or_default();
    let mut text =
        "Your jobs (start --job \"<job>\"); each runs its first model with room:\n".to_string();
    for j in startable(&jobs) {
        text += &format!(
            "  {}: {}\n    {}\n{}",
            str_of(j, "name"),
            str_of(j, "for"),
            entries(j),
            now(j)
        );
    }
    if let Some(r) = named(&jobs, REVIEW) {
        text += &format!(
            "  {REVIEW}, for --reviewing and the Adversarial review switch, on another agent and company than the author's:\n    {}\n{}",
            entries(r),
            now(r)
        );
    }
    text
}

/// Whether two entries are one model under another agent or an alias: an id past a provider's
/// prefix, or a name, ends the other's, as an alias's versioned name ends its full id's.
pub(super) fn one_model(groups: &[Value], a: &Value, e: &Value) -> bool {
    let keys = |e: &Value| {
        let name = super::model_of(groups, str_of(e, "agent"), str_of(e, "model"));
        [
            str_of(e, "model").rsplit('/').next(),
            name.and_then(|m| m["name"].as_str()),
        ]
        .map(|k| {
            k.unwrap_or("")
                .to_lowercase()
                .replace(|c: char| !c.is_alphanumeric(), "")
        })
    };
    let (a, e) = (keys(a), keys(e));
    // Only a versioned key ends another: an unversioned alias ("x") names no one model.
    let ends = |x: &String, y: &String| {
        !y.is_empty()
            && (x == y || y.contains(|c: char| c.is_ascii_digit()) && x.ends_with(y.as_str()))
    };
    (a.iter()).any(|x| e.iter().any(|y| ends(x, y) || ends(y, x)))
}

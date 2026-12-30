//! Words and summaries for Routing: `brigadier models` output, Settings › Routing plan-review
//! notes, skipped-entry reasons, and same-model matching.

use super::sync::{list, unheard};
use super::*;
use brigadier_core::standing::{PICKED, extensions};

/// "A", "A and B", "A, B and C".
pub(super) fn and(words: &[String]) -> String {
    match words {
        [] => String::new(),
        [one] => one.clone(),
        [rest @ .., last] => format!("{} and {last}", rest.join(", ")),
    }
}

/// "A and B had no account with room, and C can't run".
pub(super) fn reasons(passed: &[(String, &str)]) -> String {
    let mut whys: Vec<&str> = vec![];
    for (_, why) in passed {
        if !whys.contains(why) {
            whys.push(why);
        }
    }
    whys.iter()
        .map(|why| {
            let names: Vec<String> = (passed.iter().filter(|p| p.1 == *why))
                .map(|p| p.0.clone())
                .collect();
            format!("{} {why}", and(&names))
        })
        .collect::<Vec<_>>()
        .join(", and ")
}

/// Dynamic plan-review note from the user's enabled agents' capabilities.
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

/// Jobs formatted for `brigadier models`; none while Routing is off.
pub(crate) fn said(data: &Path, t: &Value) -> String {
    if t["on"] == false {
        return String::new();
    }
    let entries = |j: &Value| {
        let list: Vec<String> = (j["entries"].as_array().into_iter().flatten())
            .map(|e| {
                let effort = e["effort"]
                    .as_str()
                    .map_or(" · auto".to_string(), |x| format!(" · {x} (pinned)"));
                format!("{} · {}{effort}", str_of(e, "agent"), str_of(e, "model"))
            })
            .collect();
        match list.is_empty() {
            true => "no model yet".into(),
            false => list.join(", then "),
        }
    };
    let now = |j: &Value| {
        (t["now"][str_of(j, "name")]["runs"].as_str())
            .map_or(String::new(), |r| format!("    Now: {r}\n"))
    };
    let jobs = jobs::said(data, t["jobs"].as_array().map_or(&[], Vec::as_slice));
    let mut text = "Your jobs (`brigadier start --job \"<job>\" [--effort low|medium|high|max]`); each runs its first model with room:\n".to_string();
    for j in jobs::startable(&jobs) {
        let who = match jobs::users_pick(j) {
            Some(_) => "the user's pick: ",
            None => "Brigadier's pick: ",
        };
        text += &format!(
            "  {}: {}\n    {who}{}\n{}",
            str_of(j, "name"),
            str_of(j, "for"),
            entries(j),
            now(j)
        );
    }
    if let Some(r) =
        jobs::by_id(&jobs, jobs::REVIEW_ID).or_else(|| jobs::named(&jobs, jobs::REVIEW))
    {
        text += &format!(
            "  {}, for --reviewing and Adversarial review, on another company than the author:\n    {}\n{}",
            jobs::REVIEW,
            entries(r),
            now(r)
        );
    }
    if let Some(img) =
        jobs::by_id(&jobs, jobs::IMAGES_ID).or_else(|| jobs::named(&jobs, jobs::IMAGES))
    {
        text += &format!(
            "  {}, for --images:\n    {}\n{}",
            jobs::IMAGES,
            entries(img),
            now(img)
        );
    }
    text
}

/// Whether two entries are one model under another agent or alias.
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
    let ends = |x: &String, y: &String| {
        !y.is_empty()
            && (x == y || y.contains(|c: char| c.is_ascii_digit()) && x.ends_with(y.as_str()))
    };
    (a.iter()).any(|x| e.iter().any(|y| ends(x, y) || ends(y, x)))
}

/// What changed since `was`, in words: Routing on or off, the jobs, the rules, an extension turned on. One turned off
/// says nothing: its command refuses.
pub(super) fn diff_note(data: &Path, was: &Value, now: &Value, all: &[Value]) -> String {
    let (had, jobs) = (list(was, "told"), list(now, "told"));
    let mut parts = vec![];
    let off = now["off"] == true;
    if off != (was["off"] == true) {
        parts.push(match off {
            true => "The user turned Routing off: its jobs no longer apply. Start workers without --job; they run on your own model, unless the user names another.".into(),
            false => format!("The user turned Routing on: start workers with --job again.\n{}", current_jobs(data, all)),
        });
    } else if had != jobs {
        parts.push(jobs_note(data, &had, &jobs, all));
    }
    let rules = list(now, "rules");
    if list(was, "rules") != rules {
        let lines: Vec<&str> = rules.iter().filter_map(Value::as_str).collect();
        parts.push(match lines.is_empty() {
            true => "The user removed all their rules in Settings › Routing: none apply now.".into(),
            false => format!(
                "The user changed their rules in Settings › Routing. Follow these from now on, in this turn too; they replace any earlier list:\n  {}",
                lines.join("\n  ")
            ),
        });
    }
    let new: Vec<String> = (unheard(was, now).iter())
        .filter_map(|e| e.as_str().map(String::from))
        .collect();
    if !new.is_empty() {
        let lines = extensions::words("command", &new).join("\n");
        parts.push(format!("The user turned this on for you to use:\n{lines}"));
    }
    parts.join("\n\n")
}

/// Formats a concise CRUD diff plus the current startable job list.
fn jobs_note(data: &Path, was: &[Value], now: &[Value], all: &[Value]) -> String {
    let on = extensions::on(data);
    let key = |j: &Value| {
        let id = str_of(j, "id");
        if id.is_empty() {
            str_of(j, "name").to_lowercase()
        } else {
            id.to_string()
        }
    };
    let mut changes = vec![];
    for n in now {
        let k = key(n);
        let prev = was.iter().find(|w| key(w) == k);
        let (name, line) = (str_of(n, "name"), str_of(n, "for"));
        let desc = extensions::shipped(line, &on);
        match prev {
            None => changes.push(format!("+ Added {name}: {desc}")),
            Some(w) if str_of(w, "name") != name => {
                changes.push(format!("~ Renamed {} -> {name}: {desc}", str_of(w, "name")));
            }
            Some(w) if str_of(w, "for") != line => {
                changes.push(format!("~ Updated {name}: {desc}"));
            }
            Some(w) if w["on"] != n["on"] => changes.push(match n["on"].as_str() {
                Some(on) => format!("~ {name} is on {on} now, the user's pick"),
                None => format!("~ {name} names no model any more"),
            }),
            Some(_) => {}
        }
    }
    for w in was {
        let k = key(w);
        if !now.iter().any(|n| key(n) == k) {
            changes.push(format!("- Removed {}", str_of(w, "name")));
        }
    }
    let body = if changes.is_empty() {
        String::new()
    } else {
        format!("{}\n", changes.join("\n"))
    };
    format!(
        "The user updated their jobs in Settings › Routing (`brigadier start --job \"<name>\" [--effort low|medium|high|max]`):\n{body}{}",
        current_jobs(data, all)
    )
}

/// The jobs whole, with how one on a model the user picked works.
fn current_jobs(data: &Path, all: &[Value]) -> String {
    let rule = match jobs::startable(all).any(|j| jobs::users_pick(j).is_some()) {
        true => format!("\n{PICKED}"),
        false => String::new(),
    };
    format!(
        "Current jobs:\n{}{rule}",
        jobs::listed(&jobs::said(data, all))
    )
}

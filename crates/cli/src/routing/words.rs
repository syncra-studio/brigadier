//! Words and summaries for Routing: `brigadier models` output, Settings › Routing plan-review
//! notes, skipped-entry reasons, and same-model matching.

use super::*;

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

/// Jobs formatted for `brigadier models`.
pub(crate) fn said(t: &Value) -> String {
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
    let jobs = t["jobs"].as_array().cloned().unwrap_or_default();
    let mut text = "Your jobs (`brigadier start --job \"<job>\" [--effort low|medium|high|max]`); each runs its first model with room:\n".to_string();
    for j in jobs::startable(&jobs) {
        text += &format!(
            "  {}: {}\n    {}\n{}",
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

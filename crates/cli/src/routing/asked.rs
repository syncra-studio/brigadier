//! An agent's own `--model` goes through routing; only a model the user asked for runs as named
//! [D50].

use super::*;

/// The job a worker start's `--model` runs on: none where the user named the model in this
/// session's own messages, so it runs as named; else the first job holding it (on `agent` where
/// named), Images for `images`, in that job's order; refused with the jobs where none holds it.
pub(super) fn unasked(
    parent: &Spec,
    groups: &[Value],
    all: &[Value],
    agent: Option<&str>,
    model: &str,
    images: bool,
) -> Result<Option<String>, Value> {
    // Its id, its name ("Opus 5.5") and that name's first word ("opus"), as people say them.
    let mut names = vec![model.to_lowercase()];
    for g in groups
        .iter()
        .filter(|g| agent.is_none_or(|a| g["provider"] == a))
    {
        let m = model_of(groups, str_of(g, "provider"), model);
        if let Some(name) = m.and_then(|m| m["name"].as_str()).map(str::to_lowercase) {
            names.extend(name.split_whitespace().next().map(String::from));
            names.push(name);
        }
    }
    let mut said = false;
    // What the user still says in it: their messages and card answers, none a rewind dropped.
    let _ = core::rewind::read_active(&parent.dir, |i| {
        if i["kind"] == "input" && i["origin"] == "user" {
            let text = core::archive::answer(i).unwrap_or_else(|| str_of(i, "text").into());
            let text = text.to_lowercase();
            said |= names.iter().any(|n| words(&text, n));
        }
    });
    if said {
        return Ok(None);
    }
    let holds = |j: &&Value| {
        (j["entries"].as_array().into_iter().flatten())
            .any(|e| e["model"] == model && agent.is_none_or(|a| e["agent"] == a))
    };
    let drawing = images.then(|| jobs::named(all, jobs::IMAGES)).flatten();
    let mut found = drawing
        .into_iter()
        .chain(jobs::startable(all).filter(|_| !images));
    match found.find(holds) {
        Some(j) => Ok(Some(str_of(j, "name").into())),
        None => {
            let names: Vec<&str> = jobs::startable(all).map(|j| str_of(j, "name")).collect();
            Err(workers::refuse(&format!(
                "The user didn't ask for {model} in this session and none of their jobs holds it: name a job with --job \"<job>\". Your jobs: {}.",
                names.join(", ")
            )))
        }
    }
}

/// Whether `text` holds `name` as words of its own: "opus" in "use opus.", not in "opuses" or
/// "opus-mini".
fn words(text: &str, name: &str) -> bool {
    let edge = |c: Option<char>| c.is_none_or(|c| !(c.is_alphanumeric() || c == '-' || c == '_'));
    (text.match_indices(name)).any(|(at, _)| {
        edge(text[..at].chars().next_back()) && edge(text[at + name.len()..].chars().next())
    })
}

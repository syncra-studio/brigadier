//! An agent's own `--model` goes through routing; only a model the user asked for runs as named
//! [D50]. A lead's device driving goes to a worker, unless the user asked the lead [D21, D22].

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
    let said = (user_said(&parent.dir).iter()).any(|t| names.iter().any(|n| words(t, n)));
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

/// What the user still says in session `dir`, lowercased: their messages and card answers, none a
/// rewind dropped.
fn user_said(dir: &Path) -> Vec<String> {
    let mut all = vec![];
    let _ = core::rewind::read_active(dir, |i| {
        if i["kind"] == "input" && i["origin"] == "user" {
            let text = core::archive::answer(i).unwrap_or_else(|| str_of(i, "text").into());
            all.push(text.to_lowercase());
        }
    });
    all
}

/// A lead's computer use, simulator driving or page driving goes to a worker on the job whose line
/// names the first of `words` that one names [D21, D22]: that job, or None when the lead runs it.
/// The lead runs it when the user asked it to: `--asked "<their words>"`, three or more of them as
/// they wrote them in this session (Brigadier can't judge intent; the line says when to use it). The
/// default jobs can't be removed, so `job_for` always has one.
pub(crate) fn device_job(data: &Path, me: &str, words: &[&str], args: &[String]) -> Option<String> {
    let spec = core::load(data, me).ok().filter(|s| !s.naked)?;
    let quote = asked_at(args).and_then(|i| args.get(i + 1));
    let plain = |t: &str| {
        t.split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase()
    };
    let quote = quote.map(|q| plain(q.trim_matches(|c: char| c == '"' || c.is_whitespace())));
    let ok = quote.filter(|q| q.split(' ').count() >= 3);
    if ok.is_some_and(|q| user_said(&spec.dir).iter().any(|t| plain(t).contains(&q))) {
        return None;
    }
    super::job_for(data, words)
}

/// The one line a lead's refused device call gets: the start that hands it to a worker, and the
/// override for when the user asked the lead itself [D21].
pub(crate) fn device_refusal(what: &str, job: &str, args: &[String]) -> String {
    let tried = match asked_at(args).is_some() {
        true => "Those aren't three or more words the user wrote in this session. ",
        false => "",
    };
    format!(
        "{tried}{what} runs in a worker: brigadier start --job \"{job}\" --title \"<name>\" \"<brief>\". Only if the user asked you to do it yourself, add --asked \"<their words, as they wrote them>\"."
    )
}

/// A lead's device call whose verb (`args[1]`, past `--asked`) is one of `drives` [D21, D22]:
/// refused with its one line where a worker's job, else `args` without `--asked`, for the
/// command's own parser.
pub(crate) fn lead(
    data: &Path,
    me: &str,
    (what, words): (&str, &[&str]),
    args: &[String],
    drives: &dyn Fn(&str) -> bool,
) -> Result<Vec<String>, Value> {
    let verb = without_asked(args).get(1).cloned().unwrap_or_default();
    let help = args.iter().any(|a| a == "--help");
    match (drives(&verb) && !help)
        .then(|| device_job(data, me, words, args))
        .flatten()
    {
        Some(job) => Err(crate::agent::refuse(&device_refusal(what, &job, args))),
        None => Ok(without_asked(args)),
    }
}

/// Where `--asked` is, before any `--` (past it, the words are an app's own arguments).
fn asked_at(args: &[String]) -> Option<usize> {
    (args.iter().take_while(|a| *a != "--")).position(|a| a == "--asked")
}

/// `args` without `--asked` and its words, for the command's own parser.
pub(crate) fn without_asked(args: &[String]) -> Vec<String> {
    let at = asked_at(args);
    (args.iter().enumerate())
        .filter(|(i, _)| at.is_none_or(|a| *i != a && *i != a + 1))
        .map(|(_, a)| a.clone())
        .collect()
}

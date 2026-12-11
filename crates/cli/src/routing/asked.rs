//! An agent's own `--model` goes through routing; only a model the user asked for runs as named
//! [D50]. A lead's device driving goes to a worker, unless the user asked the lead [D21, D22].

use super::*;

/// The effective `(agent, model, routed_job, unasked_model)` from `check`.
pub(super) type Checked = (
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

/// Checks an agent's own `--model` and `--agent` against what the user asked for.
pub(super) fn check(
    data: &Path,
    parent: &Spec,
    groups: &[Value],
    all: &[Value],
    flags: &dyn Fn(&str) -> Option<String>,
    own: bool,
    images: bool,
) -> Result<Checked, Value> {
    let (agent, model) = (flags("--agent"), flags("--model"));
    let routed = match &model {
        Some(m) if own => unasked(parent, groups, all, agent.as_deref(), m, images)?,
        _ => None,
    };
    let unasked_model = model.clone().filter(|_| routed.is_some());
    let model = model.filter(|_| routed.is_none());
    let agent = match agent {
        Some(a)
            if own
                && model.is_none()
                && (flags("--job").is_some() || routed.is_some() || images) =>
        {
            self::agent(
                data,
                parent,
                &a,
                flags("--job").as_deref().or(images.then_some(jobs::IMAGES)),
                flags("--asked").as_deref(),
                routed.is_some(),
            )?
        }
        a => a,
    };
    Ok((agent, model, routed, unasked_model))
}

/// The job a worker start's `--model` runs on: none where the user named the model in this
/// session's own messages, so it runs as named; else the first job holding it (on `agent` where
/// named), Images for `images`, in that job's order; refused with the jobs where none holds it.
fn unasked(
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
        None => Err(workers::refuse(&format!(
            "The user didn't ask for {model} in this session and none of their jobs holds it: name a job with --job \"<job>\". Your jobs:\n{}",
            jobs::listed(all)
        ))),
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

/// Normalized lowercase text with collapsed whitespace, for matching `--asked` quotes.
fn plain(t: &str) -> String {
    t.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

/// Whether `text` names `agent` by its id, short label or full label.
fn names_agent(text: &str, agent: &str) -> bool {
    let mut names = vec![agent.to_lowercase()];
    if let Some(a) = adapters::get(agent) {
        names.push(a.short_label().to_lowercase());
        names.push(a.label().to_lowercase());
    }
    names.iter().any(|n| words(text, n))
}

/// `--agent` on a job overrides Settings › Routing, so an agent's own start keeps it only when a
/// sibling worker was refused by another provider, or the user asked for it via `--asked`. When an
/// unasked `--model` was already routed to a job, drop the unasked `--agent` too so the job runs
/// in full Routing order.
pub(super) fn agent(
    data: &Path,
    parent: &Spec,
    agent: &str,
    job: Option<&str>,
    quote: Option<&str>,
    from_model: bool,
) -> Result<Option<String>, Value> {
    let refused = workers::records(data, &parent.id).iter().any(|r| {
        workers::link(data, &r.wid).is_some_and(|l| {
            l.last["how"] == "refused" && l.ran["agent"].as_str().is_some_and(|a| a != agent)
        })
    });
    if refused {
        return Ok(Some(agent.into()));
    }
    let quoted = quote
        .map(|q| plain(q.trim_matches(|c: char| c == '"' || c.is_whitespace())))
        .filter(|q| {
            let n = q.split(' ').filter(|w| !w.is_empty()).count();
            n >= 3 || (n >= 2 && names_agent(q, agent))
        });
    if quoted.is_some_and(|q| user_said(&parent.dir).iter().any(|t| plain(t).contains(&q))) {
        return Ok(Some(agent.into()));
    }
    if from_model {
        return Ok(None);
    }
    let target = job.map_or("the job".into(), |j| format!("{j:?}"));
    let tried = match quote.is_some() {
        true => "Those aren't words the user wrote in this session. ",
        false => "",
    };
    Err(workers::refuse(&format!(
        "{tried}--agent overrides Settings › Routing. Drop --agent so {target} runs in the user's Routing order; only if the user asked for {agent} in this session, add --asked \"<their words, as they wrote them>\"."
    )))
}

/// A lead's computer use, simulator driving or page driving goes to a worker on the job whose line
/// names the first of `words` that one names [D21, D22]: that job, or None when the lead runs it.
/// The lead runs it when the user asked it to: `--asked "<their words>"`, three or more of them as
/// they wrote them in this session (Brigadier can't judge intent; the line says when to use it). The
/// default jobs can't be removed, so `job_for` always has one.
pub(crate) fn device_job(data: &Path, me: &str, words: &[&str], args: &[String]) -> Option<String> {
    let spec = core::load(data, me).ok().filter(|s| !s.naked)?;
    let quote = asked_at(args).and_then(|i| args.get(i + 1));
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

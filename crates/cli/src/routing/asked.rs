//! An agent's own `--model` goes through routing; only a model the user asked for runs as named
//! [D50].

use super::*;
use brigadier_core::adapters::guard::asked::{self as guard, confirmed_questions, user_said};
use brigadier_core::archive::plain;

/// The effective `(agent, model, routed_job, unasked_model, named)` from `check`; `named`: the
/// model or agent is the user's own word, not the lead's.
pub(super) type Checked = (
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    bool,
);

/// Checks an agent's own `--model` and `--agent` against what the user asked for.
pub(super) fn check(
    data: &Path,
    parent: &Spec,
    groups: &[Value],
    all: &[Value],
    flags: &dyn Fn(&str) -> Option<String>,
    (own, images): (bool, bool),
    mine: &str,
) -> Result<Checked, Value> {
    let on = super::on(data);
    // With Routing off, the caller's own agent is what runs anyway.
    let agent = flags("--agent").filter(|a| on || a != mine);
    let model = flags("--model");
    let routed = match &model {
        Some(m) if own && !on => match named(parent, groups, agent.as_deref(), m) {
            true => None,
            false => {
                return Err(workers::refuse(&format!(
                    "The user didn't ask for {m} in this session: leave out --model, and the worker runs on your own."
                )));
            }
        },
        Some(m) if own => unasked(
            parent,
            groups,
            &jobs::said(data, all),
            agent.as_deref(),
            m,
            images,
        )?,
        _ => None,
    };
    let unasked_model = model.clone().filter(|_| routed.is_some());
    let model = model.filter(|_| routed.is_none());
    let (agent, users) = match agent {
        Some(a)
            if own
                && model.is_none()
                && (flags("--job").is_some() || routed.is_some() || images || !on) =>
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
        // The caller's own, dropped above, is still the user's pick where they asked for it.
        None => {
            let users = flags("--agent").is_some_and(|a| {
                let quote = flags("--asked");
                !own || self::agent(data, parent, &a, None, quote.as_deref(), false)
                    .is_ok_and(|(_, users)| users)
            });
            (None, users)
        }
        a => (a, !own),
    };
    let named = model.is_some() || users;
    Ok((agent, model, routed, unasked_model, named))
}

/// Generic tier or qualifier tokens that alone never identify a specific model.
const GENERIC_TOKENS: &[&str] = &[
    "pro",
    "flash",
    "mini",
    "nano",
    "lite",
    "max",
    "ultra",
    "plus",
    "free",
    "fast",
    "turbo",
    "beta",
    "alpha",
    "preview",
    "latest",
    "exp",
    "experimental",
    "chat",
    "code",
    "coder",
    "instruct",
    "thinking",
    "think",
    "reasoning",
    "model",
    "models",
    "big",
    "small",
    "large",
    "medium",
    "high",
    "low",
    "new",
    "old",
    "orchestrator",
];

/// Every agent's own words, its name, its maker and its models' family: "claude" alone names no
/// model, and users often leave it out ("6.3 astra", "opus 5.5").
fn brands() -> Vec<String> {
    (brigadier_core::adapters::all().iter())
        .flat_map(|a| {
            let made = a.accounts().map(|m| [m.vendor, m.family]);
            [a.name()].into_iter().chain(made.into_iter().flatten())
        })
        .map(str::to_lowercase)
        .collect()
}

/// Whether the user named `model` in this session's own messages, or confirmed a question card
/// naming it.
fn named(parent: &Spec, groups: &[Value], agent: Option<&str>, model: &str) -> bool {
    // Exact ids/names, token sets (matching hyphen/space/reordered forms like "gpt-astra-6.3"),
    // and distinctive single-word shorthands ("opus", "astra") that aren't another model's name.
    let brands = brands();
    let mut exact = vec![model.to_lowercase()];
    let mut sets: Vec<Vec<String>> = vec![];
    let mut short: Vec<String> = vec![];
    let other_exact: std::collections::BTreeSet<String> = groups
        .iter()
        .flat_map(|g| g["models"].as_array().into_iter().flatten())
        .filter(|m| m["id"].as_str() != Some(model))
        .flat_map(|m| {
            [m["id"].as_str(), m["name"].as_str()]
                .into_iter()
                .flatten()
                .map(str::to_lowercase)
        })
        .collect();
    let mut add_form = |s: &str| {
        let lower = s.to_lowercase();
        if !exact.contains(&lower) {
            exact.push(lower.clone());
        }
        let body = lower.rsplit_once('/').map_or(lower.as_str(), |(_, r)| r);
        let toks = tokens(body);
        if toks.len() >= 2 {
            sets.push(toks.clone());
            if toks.first().is_some_and(|f| brands.contains(f)) {
                let tail = toks[1..].to_vec();
                if tail.len() >= 2 && tail.iter().any(|t| t.chars().any(char::is_alphabetic)) {
                    sets.push(tail);
                }
            }
        }
    };
    add_form(model);
    for g in groups
        .iter()
        .filter(|g| agent.is_none_or(|a| g["provider"] == a))
    {
        let m = model_of(groups, str_of(g, "provider"), model);
        if let Some(name) = m.and_then(|m| m["name"].as_str()) {
            add_form(name);
            let lower = name.to_lowercase();
            // Existing first-word shorthand ("Opus 5.5" -> "opus") plus distinctive codenames
            // in hyphenated names ("GPT-6.3-Astra" -> "astra"), skipping generic/ambiguous words.
            for tok in tokens(&lower) {
                let is_word = tok.len() >= 3 && tok.chars().all(char::is_alphabetic);
                if is_word
                    && !GENERIC_TOKENS.contains(&tok.as_str())
                    && !brands.contains(&tok)
                    && !other_exact.contains(&tok)
                    && !short.contains(&tok)
                {
                    short.push(tok);
                }
            }
        }
    }
    let matches_model = |t: &str| {
        exact.iter().any(|n| words(t, n))
            || short.iter().any(|n| words(t, n))
            || (!sets.is_empty() && {
                let mt = tokens(t);
                sets.iter().any(|want| token_window(&mt, want))
            })
    };
    user_said(&parent.dir)
        .iter()
        .chain(confirmed_questions(&parent.dir).iter())
        .any(|t| matches_model(t))
}

/// The job a worker start's `--model` runs on: none where the user `named` it, so it runs as named;
/// else the first job holding it (on `agent` where named), Images for `images`, in that job's
/// order; refused with the jobs where none holds it.
fn unasked(
    parent: &Spec,
    groups: &[Value],
    all: &[Value],
    agent: Option<&str>,
    model: &str,
    images: bool,
) -> Result<Option<String>, Value> {
    if named(parent, groups, agent, model) {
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

/// Splits text into lowercase alphanumeric tokens so "gpt-6.3-astra", "gpt-astra-6.3", and
/// "gpt 6.3 astra" share the same token multiset.
fn tokens(s: &str) -> Vec<String> {
    s.split(|c: char| !c.is_alphanumeric())
        .filter(|t| !t.is_empty())
        .map(str::to_lowercase)
        .collect()
}

/// Whether all tokens of `want` (with multiplicity) appear within a tight window of `haystack`,
/// allowing transposed order or minor filler words without matching unrelated parts of a message.
fn token_window(haystack: &[String], want: &[String]) -> bool {
    let span = want.len() + 2;
    if haystack.len() < want.len() || want.is_empty() {
        return false;
    }
    for start in 0..=haystack.len() - want.len() {
        let end = (start + span).min(haystack.len());
        let slice = &haystack[start..end];
        let mut used = vec![false; slice.len()];
        let all = want.iter().all(|w| {
            if let Some(i) = (0..slice.len()).find(|&i| !used[i] && slice[i] == *w) {
                used[i] = true;
                true
            } else {
                false
            }
        });
        if all {
            return true;
        }
    }
    false
}

/// Whether `text` holds `name` as words of its own: "opus" in "use opus.", not in "opuses" or
/// "opus-mini".
fn words(text: &str, name: &str) -> bool {
    let edge = |c: Option<char>| c.is_none_or(|c| !(c.is_alphanumeric() || c == '-' || c == '_'));
    (text.match_indices(name)).any(|(at, _)| {
        edge(text[..at].chars().next_back()) && edge(text[at + name.len()..].chars().next())
    })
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
/// sibling worker was refused by another provider, or the user asked for it via `--asked`, in words
/// that name it while Routing is off, as nothing else says which agent they meant. When an
/// unasked `--model` was already routed to a job, drop the unasked `--agent` too so the job runs
/// in full Routing order. With it, whether the user asked for it.
pub(super) fn agent(
    data: &Path,
    parent: &Spec,
    agent: &str,
    job: Option<&str>,
    quote: Option<&str>,
    from_model: bool,
) -> Result<(Option<String>, bool), Value> {
    let refused = workers::records(data, &parent.id).iter().any(|r| {
        workers::link(data, &r.wid).is_some_and(|l| {
            l.last["how"] == "refused" && l.ran["agent"].as_str().is_some_and(|a| a != agent)
        })
    });
    let on = super::on(data);
    let quoted = quote
        .map(|q| plain(q.trim_matches(|c: char| c == '"' || c.is_whitespace())))
        .filter(|q| {
            let n = q.split(' ').filter(|w| !w.is_empty()).count();
            (on && n >= 3) || (n >= 2 && names_agent(q, agent))
        });
    let users = quoted.is_some_and(|q| user_said(&parent.dir).iter().any(|t| t.contains(&q)));
    if users || refused {
        return Ok((Some(agent.into()), users));
    }
    if from_model {
        return Ok((None, false));
    }
    let tried = match quote.is_some() {
        true if !on => "Those aren't words the user wrote in this session that name it. ",
        true => "Those aren't words the user wrote in this session. ",
        false => "",
    };
    if !on {
        return Err(workers::refuse(&format!(
            "{tried}Drop --agent, and the worker runs on your own; only if the user asked for {agent} in this session, add `--asked \"<two or more words in a row from their message, naming it>\"`."
        )));
    }
    let target = job.map_or("the job".into(), |j| format!("{j:?}"));
    Err(workers::refuse(&format!(
        "{tried}--agent overrides Settings › Routing. Drop --agent so {target} runs in the user's Routing order; only if the user asked for {agent} in this session, add `--asked \"<words in a row from their message: two or more naming it, or any three>\"`."
    )))
}

/// Whether `me` is a chat's lead, not a worker.
pub(crate) fn is_lead(data: &Path, me: &str) -> bool {
    core::load(data, me).is_ok_and(|s| !s.naked)
}

/// What `args`' `--asked` quotes, for the shared check (`guard::asked`).
pub(crate) fn quote(args: &[String]) -> Option<String> {
    asked_at(args).map(|i| args.get(i + 1).cloned().unwrap_or_default())
}

/// Refuses for `why` in session `me`, unless `args`' `--asked` quotes the user.
pub(crate) fn unless(data: &Path, me: &str, args: &[String], why: &str) -> Option<Value> {
    let (quote, dir) = (quote(args), brigadier_core::session_dir(data, me));
    guard::unless(why, quote.as_slice(), guard::FLAG, Some(&dir)).map(|w| crate::agent::refuse(&w))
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

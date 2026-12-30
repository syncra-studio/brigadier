//! The message writer [D1029, D1107]: a PR's empty title and message on Settings' Write with model
//! [D1224], anything else on the session's own agent at its cheapest model; a local model only when
//! the computer is offline.

use brigadier_core::adapters::{self, ModelInfo};
use brigadier_core::fold::Fold;
use brigadier_core::{self as core, Run, Spec, writer};
use brigadier_frames::system;
use serde_json::Value;
use std::fs;
use std::io;
use std::path::Path;

/// Proposed: the user's own messages the writer reads, newest first, and each one's length.
const ASKS: usize = 10;
const ASK_CHARS: usize = 500;

/// Each model an agent's last check listed, in any folder, the first folder's list that has any.
pub(crate) fn models(data: &Path, name: &str) -> Vec<ModelInfo> {
    let path = data.join("agents").join(format!("{name}.json"));
    let all: Value = (fs::read(path).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let lists = all.as_object().into_iter().flat_map(|m| m.values());
    let found = lists
        .filter_map(|c| c["models"].as_array())
        .find(|l| !l.is_empty());
    (found.into_iter().flatten())
        .map(|m| ModelInfo {
            id: m["id"].as_str().unwrap_or("").into(),
            name: m["name"].as_str().unwrap_or("").into(),
            local: m["local"] == true,
            cost: m["cost"].as_f64(),
            default: m["default"] == true,
            efforts: (m["efforts"].as_array().into_iter().flatten())
                .filter_map(|e| e.as_str().map(String::from))
                .collect(),
            ..ModelInfo::default()
        })
        .filter(|m| !m.id.is_empty())
        .collect()
}

/// The agents ready now with their models, in the pickers' order: none off, hidden or barred.
fn ready(data: &Path) -> Vec<Value> {
    let groups = crate::models::run(data, &["models".into()]).unwrap_or_default();
    let all = groups["groups"].as_array().cloned().unwrap_or_default();
    (all.into_iter())
        .filter(|g| {
            g["unavailable"].is_null() && g["models"].as_array().is_some_and(|m| !m.is_empty())
        })
        .collect()
}

/// The saved Write with model, while it's available.
pub(crate) fn chosen(data: &Path) -> Option<writer::Choice> {
    let saved = writer::choice(data).ok()??;
    let mut ready = ready(data).into_iter();
    let group = ready.find(|g| g["provider"] == *saved.backend)?;
    let listed = group["models"]
        .as_array()?
        .iter()
        .any(|m| m["id"] == *saved.model);
    listed.then_some(saved)
}

/// What Write with starts on: the first ready agent's light model, else its default, else its first.
pub(crate) fn first(data: &Path) -> Option<writer::Choice> {
    let group = ready(data).into_iter().next()?;
    let backend = group["provider"].as_str()?.to_string();
    let listed = group["models"].as_array()?;
    let id = |m: &Value| m["id"].as_str().map(String::from);
    let default = (listed.iter().find(|m| m["default"] == true)).or(listed.first());
    let default = default.and_then(id)?;
    let infos: Vec<ModelInfo> = (listed.iter())
        .filter_map(|m| {
            Some(ModelInfo {
                id: id(m)?,
                name: m["name"].as_str().unwrap_or("").into(),
                cost: m["cost"].as_f64(),
                ..ModelInfo::default()
            })
        })
        .collect();
    let light = adapters::get(&backend)?.cheap(Some(&default), &infos);
    Some(writer::Choice {
        model: light.unwrap_or(default),
        backend,
    })
}

/// One write of `prompt` (built from the session's own asks) on `chosen`, else its agent at its
/// cheapest model, else its own model at its lowest effort; offline, on a local model any agent listed [D1029]; none a rule bars [D376].
/// With the model that wrote it; the reason why not, else.
pub(crate) fn written_for(
    data: &Path,
    spec: &Spec,
    f: &Fold,
    active: &fs::File,
    chosen: Option<&writer::Choice>,
    prompt: impl Fn(&[String]) -> String,
) -> Result<(String, Option<String>), String> {
    written_in(data, spec, f, active, chosen, writer::WRITE_SECS, prompt)
}

/// The user's own messages in the session at `dir`, newest first, each cut short.
fn asks(dir: &Path) -> Vec<String> {
    let mut all = vec![];
    let _ = core::read(dir, |item| {
        if item["kind"] == "input"
            && let Some(text) = item["text"].as_str().filter(|t| !t.trim().is_empty())
        {
            all.push(text.split_whitespace().collect::<Vec<_>>().join(" "));
        }
    });
    all.dedup();
    all.into_iter()
        .rev()
        .take(ASKS)
        .map(|t| match t.chars().count() > ASK_CHARS {
            true => t.chars().take(ASK_CHARS).collect::<String>() + "…",
            false => t,
        })
        .collect()
}

/// `written_for`, each run ended after `secs`.
pub(crate) fn written_in(
    data: &Path,
    spec: &Spec,
    f: &Fold,
    active: &fs::File,
    chosen: Option<&writer::Choice>,
    secs: u64,
    prompt: impl Fn(&[String]) -> String,
) -> Result<(String, Option<String>), String> {
    // The accounts this write runs on, checked under the lock `active` holds, which Remove's busy
    // check tries [C40].
    if core::taken(data, &f.accounts) {
        return Err("This account is being removed.".into());
    }
    let prompt = prompt(&asks(&spec.dir));
    // Each candidate a rule bars is skipped for the next: the chosen, the cheap, the session's own,
    // the offline one [D376].
    let ok = |b: &str, m: Option<&str>| crate::routing::launch(data, &spec.cwd, b, m, None);
    let chosen = chosen.filter(|c| ok(&c.backend, Some(&c.model)).is_ok());
    let backend = match chosen {
        Some(choice) => choice.backend.clone(),
        None => match f.backend.as_str() {
            "" => spec.backend.clone(),
            b => b.to_string(),
        },
    };
    let a = adapters::get(&backend).ok_or_else(|| format!("no agent {backend}"))?;
    let account = f.accounts.get(&backend).cloned().unwrap_or_default();
    // Never on a login Providers doesn't show [C36]; a writer has no thread to say it fell back to it.
    if account.is_empty() && core::account::login_off(data, &backend) {
        return Err(format!(
            "{} has no account signed in. Add one in Providers.",
            a.label()
        ));
    }
    if account.is_empty() && !crate::accounts::login_ok(data, a) {
        return Err(format!(
            "this computer's login ({}) is signed out. Sign in to it in Providers.",
            a.label()
        ));
    }
    let mut run = core::as_run(spec, f, &backend, None);
    let mut listed = models(data, &backend);
    let cheap = |listed: &mut Vec<ModelInfo>| loop {
        let m = a.cheap(run.model.as_deref(), listed)?;
        if ok(&backend, Some(&m)).is_ok() {
            break Some(m);
        }
        listed.retain(|x| x.id != m);
    };
    let model = chosen
        .map(|c| c.model.clone())
        .or_else(|| cheap(&mut listed))
        .or_else(|| run.model.clone());
    if let Some(model) = model {
        run.effort =
            (listed.iter().find(|m| m.id == model)).and_then(|m| m.efforts.first().cloned());
        run.model = Some(model);
    }
    // Its effort too: above a cap, it runs at the cap [D376].
    let check = |mut run: Run, agent: &str| {
        run.rules = Some(crate::routing::launch);
        run.ruled(agent)
    };
    let mut run = check(run, &backend)?;
    let ready = |run: &mut Run, a: &dyn adapters::Adapter| {
        run.cid = Some(system::uuid());
        run.dir = writer::home(&spec.dir);
        // It only writes a message: none of the user's skills, servers, plugins or hooks, and no
        // tool, which would only end it (writer.rs) [D771] (proposed).
        run.naked = true;
        run.opts.insert("no_tools".into(), "1".into());
        run.level = a.can().levels.first().map(|l| l.to_string());
        run.grants = vec![];
    };
    ready(&mut run, a);
    let failure = match writer::write(a, &run, &account, &prompt, active, secs) {
        Ok(text) => return Ok((text, run.model.take())),
        Err(failure) => failure,
    };
    if !failure.offline {
        return Err(failure.why);
    }
    for local in adapters::all() {
        let mut local_models = models(data, local.name()).into_iter();
        let Some(model) = local_models.find(|m| m.local && ok(local.name(), Some(&m.id)).is_ok())
        else {
            continue;
        };
        let mut run = core::as_run(spec, f, local.name(), None);
        (run.account, run.model, run.effort) = (None, Some(model.id), None);
        let mut run = check(run, local.name())?;
        ready(&mut run, local);
        return writer::write(local, &run, "", &prompt, active, secs)
            .map(|text| (text, run.model.take()))
            .map_err(|e| e.why);
    }
    Err(failure.why)
}

/// A PR's title and description, by the message writer from what the branch changes [D1029];
/// with `commit`, while Settings › Git gives commits or PRs a style, the commit's own message too.
pub(crate) fn written(
    data: &Path,
    id: &str,
    changes: &str,
    commit: bool,
) -> io::Result<(String, String, Option<String>)> {
    let spec = core::load(data, id)?;
    let mut f = core::fold(&spec.dir, true)?.fold;
    // One gone, off, hidden or barred leaves it to the session's own agent [D1224].
    let mut chosen = chosen(data);
    if let Some(c) = &chosen
        && !f.accounts.contains_key(&c.backend)
    {
        let backend = c.backend.clone();
        let on = crate::accounts::start::writing(
            data,
            core::Spec {
                backend: backend.clone(),
                ..spec.clone()
            },
        );
        match on {
            Ok(on) => f.accounts.extend(on.starts_on.map(|id| (backend, id))),
            // Its Use pick can't take it, as a chat wouldn't start there.
            Err(_) => chosen = None,
        }
    }
    let active = core::writer::writing(&spec.dir)?;
    active.lock_shared()?;
    let (prs, commits) = (core::writer::pr_rules(), core::writer::commit_rules());
    let own = commit && (prs.is_some() || commits.is_some());
    let rule = |r: Option<String>| r.map_or(String::new(), |r| format!(" {r}"));
    let then = match own {
        true => format!(
            " Then a line {COMMIT_LINE}, then the message of the commit that holds these changes.{}",
            rule(commits)
        ),
        false => String::new(),
    };
    let prompt = format!(
        "Write a pull request title on the first line (under 72 characters), then a blank line, \
         then a short description of what changed and why.{}{then} Reply with only that. You have \
         no tools: everything you need is below.\n\n{changes}",
        rule(prs)
    );
    let (reply, _) = written_for(data, &spec, &f, &active, chosen.as_ref(), |_| {
        prompt.clone()
    })
    .map_err(|why| io::Error::other(format!("Couldn't write the title: {why}")))?;
    let (reply, message) = match reply.split_once(COMMIT_LINE) {
        Some((pr, message)) if own && !message.trim().is_empty() => (pr, Some(message.trim())),
        _ => (reply.as_str(), None),
    };
    let (title, body) = reply.trim().split_once('\n').unwrap_or((reply.trim(), ""));
    let message = message.map(String::from);
    Ok((title.trim().to_string(), body.trim().to_string(), message))
}

/// Between a PR's text and its commit's message in a writer's reply.
const COMMIT_LINE: &str = "---commit---";

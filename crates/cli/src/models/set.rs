use super::pick::{chose, fit, has_effort};
use super::{active_agent, group};
use crate::{flag, owner, setup};
use brigadier_core::adapters;
use brigadier_core::{self as core, Spec};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::io;
use std::path::Path;

/// `set <session> --agent B --model M [--effort E] [--fast] --op OP` [D129]: the
/// conversation's own agent takes M, E and the fast tier (where M has one) live [D17];
/// another agent is picked, and the next message goes to it in a new conversation with the
/// hand-off, or right after the running turn ends [D90, D98]; so is another login of its agent
/// (`--account A`, "" the computer's login) [D226]. `--look` writes nothing: it says which
/// servers and connectors that login gains and loses, for the user's yes first [D225]. Checked
/// against B's last check in the session's folder. One note in the log carries it, with the app's
/// op id to reconcile by [D30].
pub(super) fn set(data: &Path, args: &[String]) -> io::Result<Value> {
    let id = args.get(1).map_or("", String::as_str);
    let op = flag(args, "--op").unwrap_or("");
    let refuse = |error: &str, message: &str| {
        Ok(json!({"ok": false, "op": op, "error": error, "message": message}))
    };
    let (Some(b), Some(m)) = (flag(args, "--agent"), flag(args, "--model")) else {
        return Err(io::Error::other(
            "usage: brigadier set <session> --agent B --model M [--effort E] [--fast] [--account A [--look]] --op OP [--same]",
        ));
    };
    let effort = flag(args, "--effort");
    let spec = core::load(data, id)?;
    let f = core::fold(&spec.dir, true)?.fold;
    let current = active_agent(&spec, &f);
    let account = f.accounts.get(current);
    // Another login of the chat's own agent, one it still has [C40]; a model of that agent keeps
    // the login picked for it, till another is picked [D226].
    let own = account.map_or("", String::as_str);
    let kept = (f.picked.as_ref())
        .filter(|p| p.backend == b)
        .and_then(|p| p.account.as_deref());
    let asked = flag(args, "--account");
    let u = crate::usage::load(data);
    let v = crate::accounts::load(data);
    let same_own = |a: &str| {
        a == own || (!core::gone(data, a) && crate::usage::same_login(data, &u, b, a, own))
    };
    let known_acc = |a: &str| {
        !core::gone(data, a)
            && crate::accounts::accounts_of(&v, b)
                .iter()
                .any(|(x, _)| x == a)
    };
    let multi = adapters::get(b).is_some_and(|a| a.accounts().is_some());
    // Same agent: another login picked or kept; another agent: explicit login, kept pick, this
    // session's usable login on that agent, or its Use/routed starting account [D226].
    let (login, target_acc) = if b == current {
        let login = asked.or(kept).filter(|a| !same_own(a)).map(String::from);
        if login.as_deref().is_some_and(|a| !known_acc(a)) {
            return refuse("no_account", "That account isn't signed in any more.");
        }
        let check_id = multi.then(|| login.clone().unwrap_or_else(|| own.to_string()));
        (login, check_id)
    } else if multi {
        if asked.is_some_and(|a| !known_acc(a)) {
            return refuse("no_account", "That account isn't signed in any more.");
        }
        let chosen = match asked
            .map(String::from)
            .or_else(|| kept.filter(|a| known_acc(a)).map(String::from))
            .or_else(|| {
                f.accounts
                    .get(b)
                    .filter(|a| known_acc(a) && crate::usage::usable_in(&u, b, a) != Some(false))
                    .cloned()
            }) {
            Some(id) => id,
            None => {
                let probe = Spec {
                    backend: b.into(),
                    cwd: spec.cwd.clone(),
                    model: Some(m.into()),
                    effort: effort.map(String::from),
                    ..Default::default()
                };
                match crate::accounts::placed(data, probe, "chat") {
                    Ok((placed, _)) => placed.starts_on.unwrap_or_default(),
                    Err(why) => return refuse("no_account", &why),
                }
            }
        };
        (Some(chosen.clone()), Some(chosen))
    } else {
        (None, None)
    };
    // The check the pickers read for this folder (checked.rs) [C27].
    let cwd = Path::new(&spec.cwd);
    let check = if let (Some(agent), Some(id)) = (adapters::get(b), target_acc.as_deref()) {
        let cached = core::checked::kept_on(data, b, Some(id), cwd)
            .is_some_and(|c| c["models"].as_array().is_some_and(|m| !m.is_empty()));
        let picks = BTreeMap::from([(b.to_string(), id.to_string())]);
        setup::agents_for(data, cwd, vec![agent], cached, &picks)?
            .into_iter()
            .next()
            .unwrap_or_default()
    } else {
        if core::checked::kept(data, b, cwd).is_none() {
            setup::run(data, &["agents", b, "--cwd", &spec.cwd].map(String::from))?;
        }
        let check = ["agents", b, "--cached", "--cwd", &spec.cwd].map(String::from);
        setup::run(data, &check)?["agents"][0].clone()
    };
    let g = group(&check, false, "", &[], &[]);
    if !g["unavailable"].is_null() {
        return refuse(
            "not_set_up",
            &format!("{} isn't set up.", g["label"].as_str().unwrap_or(b)),
        );
    }
    // A login asked for that lacks this model (picked, or back to the chat's own): back, the one
    // the chat runs there; else the first the routing rules allow; at its own effort [D226, D376].
    let fallback = || {
        let mut gs = [g.clone()];
        crate::routing::picks(data, &mut gs);
        let allowed = gs[0]["models"].as_array().cloned().unwrap_or_default();
        let back = f.models.get(b).cloned().or(spec.model.clone());
        let back = back.filter(|_| asked.is_some_and(same_own) && login.is_none());
        (back.and_then(|n| allowed.iter().find(|x| x["id"] == n.as_str()).cloned()))
            .or_else(|| allowed.first().cloned())
    };
    let found = (g["models"].as_array().into_iter().flatten()).find(|x| x["id"] == m);
    let (model, effort, same) = match found.cloned() {
        Some(x) => (x, effort, true),
        None => match fallback().filter(|_| asked.is_some()) {
            Some(x) => (x, effort, false),
            None => return refuse("no_model", "That model isn't available here."),
        },
    };
    let model = &model;
    let m = model["id"].as_str().unwrap_or(m);
    // Another login asked for takes the nearest effort its model has there, and drops a Fast it lacks [D226].
    let fitted = asked.and(effort).and_then(|e| fit(model, e));
    let effort = if asked.is_some() {
        fitted.as_deref()
    } else {
        effort
    };
    // No effort: the CLI's own default.
    if effort.is_some_and(|e| !has_effort(model, e)) {
        return refuse("no_effort", "That effort isn't one this model has.");
    }
    let fast = same && args.iter().any(|a| a == "--fast");
    let fast = fast && (asked.is_none() || !model["fast"].is_null());
    if fast && model["fast"].is_null() {
        return refuse("no_fast", "This model has no fast tier.");
    }
    // A look never writes: the chat's own login changes nothing. It names what the pick would
    // run, so the confirm shows that [D225].
    if args.iter().any(|a| a == "--look") {
        let none = json!({"gained": [], "lost": []});
        let c = login
            .as_deref()
            .map_or(none, |a| crate::mcp::connectors::changes(data, id, b, a));
        let choice = json!({"provider": b, "model": m, "effort": effort, "fast": fast});
        return Ok(json!({"ok": true, "op": op, "connections": c, "choice": choice}));
    }
    let latest = core::fold(&spec.dir, true)?.fold;
    // `--same`: a phone's unsigned pick, only of the agent and login the session is on now (remote `set`).
    if active_agent(&spec, &latest) != current
        || latest.accounts.get(current) != account
        || (b != current || asked.is_some_and(|a| !same_own(a)))
            && args.iter().any(|a| a == "--same")
    {
        return refuse(
            "changed",
            "The chat's agent or account changed. Look again.",
        );
    }
    // The thread's line names both sides as the picker does [D76].
    let name = |id: &str| {
        let models = g["models"].as_array().into_iter().flatten();
        models
            .into_iter()
            .find(|x| x["id"] == id)
            .map(|x| x["name"].clone())
    };
    let label = |b: &str| adapters::get(b).map_or_else(|| b.to_string(), |a| a.label().into());
    let now = latest
        .models
        .get(b)
        .cloned()
        .or_else(|| spec.model.clone().filter(|_| *b == spec.backend));
    let mut note = json!({"event": "setup", "op": op, "backend": b, "model": m, "effort": effort,
        "fast": fast, "pick": b != current || login.is_some(), "name": model["name"], "was": now.and_then(|n| name(&n)),
        "from_label": label(current), "to_label": label(b)});
    // Its row names both logins, as a limit's switch does, picked back too [D226]; another agent
    // carries its resolved account so the switch always runs on it, naming the login when asked or
    // when that agent has several signed-in accounts.
    if b == current {
        let back = (latest.picked.as_ref())
            .filter(|p| p.backend == b)
            .and_then(|p| p.account.as_deref())
            .filter(|_| login.is_none());
        let logins = login
            .as_deref()
            .map(|to| (own, to))
            .or(back.map(|from| (from, own)));
        if let (Some((from, to)), Some(a)) = (logins, adapters::get(b)) {
            if login.is_some() {
                note["account"] = to.into();
            }
            note["from_label"] = crate::switching::label(data, &v, a, from).into();
            note["to_label"] = crate::switching::label(data, &v, a, to).into();
        }
    } else if let (Some(to), Some(a)) = (login.as_deref(), adapters::get(b)) {
        note["account"] = to.into();
        let several = crate::accounts::accounts_of(&v, b)
            .iter()
            .filter(|(x, _)| crate::usage::usable_in(&u, b, x) == Some(true))
            .count()
            > 1;
        if asked.is_some() || several {
            note["to_label"] = crate::switching::label(data, &v, a, to).into();
        }
    }
    owner::ensure(data, &spec)?;
    owner::call(data, id, json!({"op": "note", "data": note}))?;
    chose(data, &spec, b, m, effort, fast);
    // A running turn takes it from its next step, where its agent can. Saved either way: what it
    // didn't take goes with the next message, and one it failed to take is said.
    let took = crate::control::held_level(&spec.dir).and_then(|_one| {
        let f = core::fold(&spec.dir, true)?.fold;
        crate::control::live(data, &core::load(data, id)?, &f)
    });
    let missed = took.err().map(|e| {
        format!("The running reply couldn't change model or effort ({e}). Your pick goes with your next message.")
    });
    Ok(json!({"ok": true, "op": op, "missed": missed}))
}

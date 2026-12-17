//! The model picker's data and its one change [D129, D190]: every agent's models from its last
//! check, grouped with its mark and efforts so the list shows at once [D123, D128], and `set`,
//! which records the model and effort the next turn takes, or the agent the next message goes to.

use crate::{flag, owner, setup};
use brigadier_core::adapters::{self, Adapter, s};
use brigadier_core::fold::Fold;
use brigadier_core::{self as core, Spec};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

mod start;
pub(crate) use start::{
    check_first_login, check_start, fits, prepare_start, saved_model, start_account, start_backend,
    start_cwd,
};

/// How long an agent's check stands for `--fresh`: another within it reads that check instead.
const FRESH_FOR: Duration = Duration::from_secs(60);
/// When each agent last checked a folder on a login, by `agent/account@folder`.
static CHECKED: LazyLock<Mutex<HashMap<String, Instant>>> = LazyLock::new(Mutex::default);

/// The folder a session runs in, a project's folder, or `--cwd`; and whether that project holds
/// its turns to Ask.
fn cwd_of(data: &Path, args: &[String]) -> io::Result<(String, bool)> {
    if let Some(id) = flag(args, "--session") {
        core::check_id(id)?;
        let spec = core::load(data, id)?;
        let held = core::projects::held(data, &spec);
        // Its worktree not made yet (its start runs) or freed: its project's folder lists the same.
        let cwd = Path::new(&spec.cwd);
        let own_worktree = cwd.ends_with(Path::new(id).join("worktree"))
            || cwd.ends_with(
                Path::new(id)
                    .join(core::worktrees::WORK_ROOT)
                    .join("worktree"),
            );
        let made = cwd.is_dir() || !own_worktree;
        let project = (spec.project.as_deref()).filter(|_| !made).and_then(|p| {
            let all = core::projects::list(data).ok()?;
            all.into_iter().find(|r| r.id == p).map(|r| r.folder)
        });
        return Ok((project.unwrap_or(spec.cwd), held));
    }
    let project = flag(args, "--project");
    let folder = project
        .and_then(|p| {
            core::projects::list(data)
                .ok()?
                .into_iter()
                .find(|r| r.id == p)
        })
        .map(|r| r.folder);
    let cwd = flag(args, "--cwd").map(String::from).or(folder);
    Ok((cwd.unwrap_or_default(), held(data, project)))
}

/// Whether a project holds its sessions' turns to Ask: marked untrusted [D166, D85]. No project
/// doesn't; records that can't be read do.
pub fn held(data: &Path, project: Option<&str>) -> bool {
    project.is_some_and(|id| core::projects::list(data).map_or(true, |all| held_in(&all, id)))
}

/// The same, from records already read.
pub fn held_in(projects: &[core::projects::Project], id: &str) -> bool {
    projects
        .iter()
        .any(|p| p.id == id && p.trusted != Some(true))
}

/// The level a new session starts on [D187, D201]: Ask while held, else the chosen default where
/// the agent has it, else its most restrictive (Ask on an agent with no auto mode).
pub fn default_level(a: &dyn Adapter, held: bool, chosen: &str) -> Option<&'static str> {
    let levels = a.can().levels;
    let want = if held { "ask" } else { chosen };
    match levels.iter().find(|l| **l == want) {
        None if held => None,
        found => found.or(levels.first()).copied(),
    }
}

/// The agent a session's next message goes to: one the user picked, else its own [D90, D225].
pub fn next_agent<'a>(spec: &'a Spec, f: &'a Fold) -> &'a str {
    match &f.picked {
        Some(p) => &p.backend,
        None if f.backend.is_empty() => &spec.backend,
        None => &f.backend,
    }
}

/// An agent's levels and the one its new session starts on there [D129, D175, D187].
fn levels(name: &Value, held: bool, chosen: &str) -> (Value, Value) {
    match adapters::get(name.as_str().unwrap_or("")) {
        Some(a) => (json!(a.can().levels), json!(default_level(a, held, chosen))),
        None => (json!([]), Value::Null),
    }
}

/// One agent's check as a picker group. Not installed: no CLI found. Not signed in: nothing to
/// pick and no sign-in found (a CLI with free or local models lists them signed out) [D45].
/// A model from a check kept before efforts were reported has none, never guessed [D74]. Models
/// named in `hidden` (`<agent>/<id>`) are left out [D2082], but for older ones named in `older`.
fn group(check: &Value, held: bool, chosen: &str, hidden: &[Value], older: &[Value]) -> Value {
    let unavailable = if check["path"].is_null() && check.get("path").is_some() {
        json!("install")
    } else if check["account_usable"] == false
        || (check["models"].as_array().is_none_or(Vec::is_empty) && check["signed_in"] == false)
    {
        json!("sign-in")
    } else {
        Value::Null
    };
    let hides = |m: &&Value| {
        let id = format!("{}/{}", s(check, &["name"]), s(m, &["id"]));
        hidden.iter().any(|h| *h == id) && !(m["legacy"] == true && older.iter().any(|o| *o == id))
    };
    let listed = || check["models"].as_array().into_iter().flatten();
    let off: Vec<&Value> = listed().filter(hides).map(|m| &m["id"]).collect();
    let models: Vec<Value> = listed()
        .filter(|m| !hides(m))
        .map(|m| {
            json!({"id": m["id"], "name": m.get("name").unwrap_or(&m["id"]), "local": m["local"],
                "efforts": m.get("efforts").cloned().unwrap_or_else(|| json!([])),
                "default_effort": m["default_effort"], "retiring": m["retiring"], "images": m["images"], "draws": m["draws"],
                "fast": m["fast"], "cost": m["cost"], "auto": m["auto"], "legacy": m["legacy"] == true,
                "default": m["default"] == true})
        })
        .collect();
    let (levels, level) = levels(&check["name"], held, chosen);
    json!({"provider": check["name"], "label": check["label"], "short": check["short"], "mark": check["mark"],
        "unavailable": unavailable, "models": models, "hidden": off, "error": check["error"],
        "levels": levels, "level": level, "held": held, "from": check["from"], "account": check["account"]})
}

fn active_agent<'a>(spec: &'a Spec, fold: &'a Fold) -> &'a str {
    if fold.backend.is_empty() {
        &spec.backend
    } else {
        &fold.backend
    }
}

fn account_picks(
    data: &Path,
    args: &[String],
    session: Option<&(Spec, Fold)>,
) -> io::Result<BTreeMap<String, String>> {
    if let Some((spec, fold)) = session {
        let mut picks = BTreeMap::new();
        let backend = active_agent(spec, fold);
        // A login picked for the next turn offers its own models [D226].
        let picked = (fold.picked.as_ref())
            .filter(|p| p.backend == backend)
            .and_then(|p| p.account.clone());
        let id = picked
            .or_else(|| fold.accounts.get(backend).cloned())
            .unwrap_or_default();
        if adapters::get(backend).is_some_and(|a| a.accounts().is_some()) {
            picks.insert(backend.to_string(), id);
        }
        if let Some(p) = fold.picked.as_ref().filter(|p| p.backend != backend)
            && let Some(acc) = p.account.as_deref()
            && adapters::get(&p.backend).is_some_and(|a| a.accounts().is_some())
        {
            picks.insert(p.backend.clone(), acc.to_string());
        }
        return Ok(picks);
    }
    let project = flag(args, "--project")
        .map(|id| core::projects::get(data, id))
        .transpose()?;
    let mut picks = BTreeMap::new();
    if let Some(project) = project
        && let (Some(agent), Some(account)) = (project.default_agent, project.default_account)
        && (!account.is_empty() || !core::account::login_off(data, &agent))
    {
        picks.insert(agent, account);
    }
    if let Some(overrides) = flag(args, "--accounts") {
        picks.extend(serde_json::from_str::<BTreeMap<String, String>>(overrides)?);
    }
    Ok(picks)
}

/// `models [--session ID | --project P | --cwd D] [--agent A] [--fresh] [--all] [--older]`: the groups from each agent's last
/// check in that folder, at once; `--fresh` checks again first, for the page to ask after the first
/// answer. Each carries its levels and the one a new session there starts on. Agents turned off
/// and models hidden are left out, and those a rule bars unless `--all`; `--older` keeps the older
/// ones hidden only for being older (not those the user turned off), for the composer's picker
/// to fold under Older models. `cached`: the list is the last check's, as a `--fresh` within
/// `FRESH_FOR` of each agent's last check there reads it.
pub fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    if args[0] == "set" {
        return set(data, args);
    }
    let session = flag(args, "--session")
        .map(|id| -> io::Result<_> {
            core::check_id(id)?;
            let spec = core::load(data, id)?;
            let fold = core::fold(&spec.dir, true)?.fold;
            Ok((spec, fold))
        })
        .transpose()?;
    let (cwd, held) = cwd_of(data, args)?;
    // A folder that's gone has no agent to check: it says so, never that no model is there.
    if let Some(why) = Some(&cwd)
        .filter(|c| !c.is_empty())
        .and_then(|c| brigadier_frames::procs::gone(c))
    {
        return Err(io::Error::other(why));
    }
    let picks = account_picks(data, args, session.as_ref())?;
    // An agent turned off or a model hidden is left out, but a session keeps those it is on [D2079, D2082].
    let (own, on) = match session {
        Some((spec, f)) => {
            let mut on: Vec<String> = f.models.iter().map(|(b, m)| format!("{b}/{m}")).collect();
            on.extend(
                f.picked
                    .as_ref()
                    .map(|p| format!("{}/{}", p.backend, p.model)),
            );
            on.extend(spec.model.as_ref().map(|m| format!("{}/{m}", spec.backend)));
            let agents = vec![next_agent(&spec, &f).to_string(), f.backend, spec.backend];
            (agents, on)
        }
        None => (vec![], vec![]),
    };
    // Agents turned off aren't checked; `--agent` checks one, for a page to show each as it's done [D201].
    let only = flag(args, "--agent");
    let names: Vec<_> = (setup::available().into_iter())
        .filter(|a| only.is_none_or(|o| o == a.name()))
        .filter(|a| crate::settings::enabled(data, a.name()) || own.iter().any(|b| b == a.name()))
        .collect();
    // No folder (a chat with no project): the home folder's check.
    let folder = match cwd.is_empty() {
        true => adapters::home_path(""),
        false => PathBuf::from(&cwd),
    };
    let at = core::checked::key(&folder);
    let keys: Vec<String> = (names.iter())
        .map(|a| {
            let account = picks.get(a.name()).map_or("", String::as_str);
            format!("{}/{account}@{at}", a.name())
        })
        .collect();
    let checked = |keys: &[String]| {
        let mut last = CHECKED.lock().unwrap_or_else(|e| e.into_inner());
        last.retain(|_, at| at.elapsed() < FRESH_FOR);
        keys.iter().all(|k| last.contains_key(k))
    };
    let fresh = args.iter().any(|a| a == "--fresh") && !checked(&keys);
    let checks = setup::agents_for(data, &folder, names, !fresh, &picks)?;
    if fresh {
        let mut last = CHECKED.lock().unwrap_or_else(|e| e.into_inner());
        last.extend(keys.into_iter().map(|k| (k, Instant::now())));
    }
    let chosen = crate::settings::get(data, "default_level");
    let mut hidden = crate::settings::read(data)["models_off"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    hidden.retain(|h| !on.iter().any(|m| h == m));
    let older = match args.iter().any(|a| a == "--older") {
        true => {
            let saved = crate::settings::read(data);
            let hid = saved["models_hid"].as_array().cloned().unwrap_or_default();
            let seen = saved["older_seen"].as_array().into_iter().flatten();
            seen.filter(|m| !hid.contains(m)).cloned().collect()
        }
        false => vec![],
    };
    let mut groups: Vec<Value> = checks
        .iter()
        .filter(|check| check["enabled"] == true || own.iter().any(|b| check["name"] == *b))
        .map(|check| {
            let mut g = group(check, held, &chosen, &hidden, &older);
            let provider = check["name"].as_str().unwrap_or("");
            g["usage"] = crate::usage::of_agent(data, provider);
            if let Some(id) = picks.get(provider) {
                g["account"] = id.clone().into();
            }
            g
        })
        .collect();
    // The pickers never offer what a rule bars; `--all` is Settings › Routing's own list [D376].
    if !args.iter().any(|a| a == "--all") {
        crate::routing::picks(data, &mut groups);
    }
    Ok(json!({"ok": true, "groups": groups, "cached": !fresh}))
}

fn has_effort(model: &Value, effort: &str) -> bool {
    model["efforts"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|e| e == effort)
}

/// `set <session> --agent B --model M [--effort E] [--fast] --op OP` [D129]: the
/// conversation's own agent takes M, E and the fast tier (where M has one) live [D17];
/// another agent is picked, and the next message goes to it in a new conversation with the
/// hand-off, or right after the running turn ends [D90, D98]; so is another login of its agent
/// (`--account A`, "" the computer's login) [D226]. `--look` writes nothing: it says which
/// servers and connectors that login gains and loses, for the user's yes first [D225]. Checked
/// against B's last check in the session's folder. One note in the log carries it, with the app's
/// op id to reconcile by [D30].
fn set(data: &Path, args: &[String]) -> io::Result<Value> {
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
            Some(x) => (x, None, false),
            None => return refuse("no_model", "That model isn't available here."),
        },
    };
    let model = &model;
    let m = model["id"].as_str().unwrap_or(m);
    // Another login asked for drops an effort or Fast its model lacks there: the CLI's own [D226].
    let effort = effort.filter(|e| asked.is_none() || has_effort(model, e));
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
    // A running turn takes a new effort now; a new model waits for the next [session-design-research
    // D103]. Saved either way: what its agent didn't take goes with the next message.
    let _ = crate::control::held_level(&spec.dir).and_then(|_one| {
        let f = core::fold(&spec.dir, true)?.fold;
        crate::control::live(data, &core::load(data, id)?, &f)
    });
    Ok(json!({"ok": true, "op": op}))
}

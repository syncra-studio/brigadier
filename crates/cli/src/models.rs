//! The model picker's data and its one change [D129, D190]: every agent's models from its last
//! check, grouped with its mark and efforts so the list shows at once [D123, D128], and `set`,
//! which records the model and effort the next turn takes, or the agent the next message goes to.

use crate::{flag, setup};
use brigadier_core::adapters::{self, Adapter};
use brigadier_core::fold::Fold;
use brigadier_core::{self as core, Spec};
use brigadier_frames::system::{self, s};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::io;
use std::path::{Path, PathBuf};

mod pick;
mod set;
mod start;
pub(crate) use pick::{chose, pick};
use pick::{fit, has_effort};
use set::set;
pub(crate) use start::{
    check_first_login, check_start, fits, prepare_start, saved_model, start_account, start_backend,
    start_cwd,
};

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
    let empty = check["models"]
        .as_array()
        .map_or(check["signed_in"] == false, Vec::is_empty);
    let unavailable = if check["path"].is_null() && check.get("path").is_some() {
        json!("install")
    } else if check["account_usable"] == false || (empty && check["signed_in"] != true) {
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
    let adapter = adapters::get(s(check, &["name"]));
    let models: Vec<Value> = listed()
        .filter(|m| !hides(m))
        .map(|m| {
            let access = adapter.map_or("unknown", |a| a.access(check, m).as_str());
            json!({"id": m["id"], "name": m.get("name").unwrap_or(&m["id"]), "local": m["local"],
                "efforts": m.get("efforts").cloned().unwrap_or_else(|| json!([])),
                "default_effort": m["default_effort"], "retiring": m["retiring"], "images": m["images"], "draws": m["draws"],
                "fast": m["fast"], "cost": m["cost"], "auto": m["auto"], "legacy": m["legacy"] == true,
                "default": m["default"] == true, "access": access})
        })
        .collect();
    let (levels, level) = levels(&check["name"], held, chosen);
    json!({"provider": check["name"], "label": check["label"], "short": check["short"], "mark": check["mark"], "unavailable": unavailable, "models": models, "hidden": off, "error": check["error"], "levels": levels, "level": level, "held": held, "from": check["from"], "account": check["account"], "at": check["at"]})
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
/// to fold under Older models. `cached`: no agent checked again (`setup::checked_lately`).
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
        true => system::home_path(""),
        false => PathBuf::from(&cwd),
    };
    let fresh = args.iter().any(|a| a == "--fresh")
        && !setup::checked_lately(data, &folder, &names, &picks);
    let checks = setup::agents_for(data, &folder, names, !fresh, &picks)?;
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

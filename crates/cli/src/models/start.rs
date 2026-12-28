//! Account and model checks for preparing a new session.

use super::{fit, has_effort};
use crate::attach::book::{has_opt, opt};
use crate::setup;
use brigadier_core::adapters;
use brigadier_core::fold::Fold;
use brigadier_core::{self as core, Spec};
use brigadier_frames::system;
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::{env, io};

/// The directory a new session runs in, shared with its catalogue preparation.
pub(crate) fn start_cwd(
    data: &Path,
    args: &[String],
    project: Option<&core::projects::Project>,
) -> String {
    let id = args.get(1).map_or("", String::as_str);
    let worktree = project.is_some() && !has_opt(args, "--local");
    opt(args, "--cwd")
        .map(String::from)
        .or_else(|| {
            has_opt(args, "--scratch").then(|| {
                core::session_dir(data, id)
                    .join("scratch")
                    .display()
                    .to_string()
            })
        })
        .or_else(|| worktree.then(|| core::worktrees::path(data, id).display().to_string()))
        .or_else(|| project.map(|p| p.folder.clone()))
        .unwrap_or_else(|| env::current_dir().unwrap_or_default().display().to_string())
}

fn start_folder(cwd: &str, project: Option<&core::projects::Project>) -> PathBuf {
    match Path::new(cwd).is_dir() {
        true => cwd.into(),
        false => project.map_or_else(|| system::home_path(""), |p| p.folder.clone().into()),
    }
}

/// The check last read on `agent`'s account `id`: its own, else the one made with none picked
/// where that ran on it.
fn on_account(data: &Path, agent: &str, id: &str, cwd: &Path) -> Option<serde_json::Value> {
    core::checked::kept_on(data, agent, Some(id), cwd)
        .or_else(|| core::checked::kept(data, agent, cwd).filter(|c| c["account"] == id))
}

/// Whether account `id` can run `spec`'s model and effort, by its catalogue last read: one never
/// read is taken as able, as Home offered them; none asked, any can [D182].
pub(crate) fn fits(data: &Path, spec: &Spec, id: &str) -> bool {
    if spec.model.is_none() && spec.effort.is_none() {
        return true;
    }
    let c = on_account(data, &spec.backend, id, &start_folder(&spec.cwd, None));
    let Some(models) = (c.as_ref())
        .and_then(|c| c["models"].as_array())
        .filter(|m| !m.is_empty())
    else {
        return true;
    };
    let found = (models.iter())
        .find(|m| match &spec.model {
            Some(x) => m["id"] == *x,
            None => m["default"] == true,
        })
        .or_else(|| (spec.model.as_deref()).and_then(|id| ran_as(models.iter(), id)));
    found.is_some_and(|m| (spec.effort.as_deref()).is_none_or(|e| has_effort(m, e)))
}

/// Warm the session's catalogue before start takes the projects lock.
/// `warmed`: a chat opened ahead, whose record isn't a retry's.
pub(crate) fn prepare_start(data: &Path, args: &[String], warmed: bool) -> io::Result<()> {
    if args
        .get(1)
        .is_some_and(|id| core::session_dir(data, id).join("session.json").exists() && !warmed)
    {
        return Ok(());
    }
    let project = opt(args, "--project")
        .map(|id| core::projects::get(data, id))
        .transpose()?;
    let backend = start_backend(args, project.as_ref());
    let fixed = project.as_ref().and_then(|p| p.default_agent.as_deref()) == Some(backend);
    let account = start_account(data, args, project.as_ref(), backend);
    if has_opt(args, "--account") && opt(args, "--account").is_none() {
        return Err(io::Error::other("--account needs an account ID."));
    }
    if !fixed && account.is_none() && opt(args, "--effort").is_none() {
        return Ok(());
    }
    let cwd = start_folder(&start_cwd(data, args, project.as_ref()), project.as_ref());
    let name = setup::check_name(backend, account);
    if fixed || account.is_some() || core::checked::saved(data, &name, &cwd).is_none() {
        let a = adapters::get(backend)
            .ok_or_else(|| io::Error::other("That agent isn't available."))?;
        let picks = account
            .map(|id| BTreeMap::from([(backend.to_string(), id.to_string())]))
            .unwrap_or_default();
        let ready = setup::checked_lately(data, &cwd, &[a], &picks)
            && core::checked::saved(data, &name, &cwd).is_some_and(|c| {
                (!fixed || c["enabled"] == true)
                    && (account.is_none() || c["account_usable"] == true)
            });
        if !ready {
            setup::agents_for(data, &cwd, vec![a], false, &picks)?;
        }
    }
    Ok(())
}

pub(crate) fn start_backend<'a>(
    args: &'a [String],
    project: Option<&'a core::projects::Project>,
) -> &'a str {
    opt(args, "--backend")
        .or_else(|| project?.default_agent.as_deref())
        .unwrap_or("fake")
}

pub(crate) fn start_account<'a>(
    data: &Path,
    args: &'a [String],
    project: Option<&'a core::projects::Project>,
    provider: &str,
) -> Option<&'a str> {
    // A project's default on a computer's login since removed goes on as a start with none [#1056].
    let default = project.and_then(|p| p.account_for(provider));
    let default = default.filter(|id| !id.is_empty() || !core::account::login_off(data, provider));
    opt(args, "--account").or(default)
}

/// Recheck a prepared chat's chosen login under the first-delivery fence, before any fallback.
pub(crate) fn check_first_login(
    data: &Path,
    spec: &Spec,
    fold: &Fold,
    backend: Option<&str>,
) -> io::Result<()> {
    // Another login picked before the first message is the one it starts on [D226].
    let picked = (fold.picked.as_ref())
        .filter(|p| p.backend == spec.backend)
        .and_then(|p| p.account.as_deref());
    let Some(id) = picked.or(spec.start_account.as_deref()).filter(|_| {
        fold.cids.is_empty()
            && backend.is_none_or(|b| b == spec.backend)
            && fold
                .picked
                .as_ref()
                .is_none_or(|p| p.backend == spec.backend)
    }) else {
        return Ok(());
    };
    let agent = adapters::get(&spec.backend).ok_or_else(|| {
        io::Error::other("Choose an available agent and account to start this chat.")
    })?;
    if agent.accounts().is_some() {
        crate::accounts::for_account(data, agent, id, Path::new(&spec.cwd))?;
    }
    if crate::settings::enabled(data, &spec.backend) {
        Ok(())
    } else {
        Err(io::Error::other(
            "The selected agent or account is unavailable. Choose another before sending.",
        ))
    }
}

/// `--model` and `--effort`, else the project's saved model of its default agent while the agent's
/// catalog still lists it and no rule bars it, with its saved effort (or the nearest the model has).
/// An explicit `--model` that is the saved one keeps its saved effort; explicit flags win.
pub(crate) fn saved_model(
    data: &Path,
    args: &[String],
    project: Option<&core::projects::Project>,
    backend: &str,
    account: Option<&str>,
    cwd: &str,
) -> (Option<String>, Option<String>) {
    let (model, effort) = (opt(args, "--model"), opt(args, "--effort"));
    let given = (model.map(String::from), effort.map(String::from));
    let saved = project
        .filter(|p| p.default_agent.as_deref() == Some(backend))
        .filter(|p| {
            model.is_none_or(|m| p.default_model.as_deref() == Some(m))
                && effort.is_none_or(|_| model.is_none())
        })
        .and_then(|p| Some((p.default_model.clone()?, p.default_effort.clone())));
    let Some((id, saved_effort)) = saved else {
        return given;
    };
    let name = setup::check_name(backend, account);
    let folder = start_folder(cwd, project);
    let check = core::checked::kept(data, &name, &folder).unwrap_or_default();
    let listed = (check["models"].as_array().into_iter().flatten()).find(|m| m["id"] == *id);
    // An inherited model a rule bars since it was saved starts on the allowed default instead.
    let barred = || {
        crate::routing::launch(
            data,
            &folder.display().to_string(),
            backend,
            Some(&id),
            None,
        )
        .is_err()
    };
    let Some(listed) = listed.filter(|_| model.is_some() || !barred()) else {
        return given;
    };
    let effort = given.1.or(saved_effort.and_then(|e| fit(listed, &e)));
    (Some(id), effort)
}

/// Refuse an unsupported effort before making a session, using the selected model or the
/// agent's reported default. A worktree or scratch folder not made yet uses its source folder.
pub(crate) fn check_start(
    data: &Path,
    spec: &Spec,
    project: Option<&core::projects::Project>,
    account: Option<&str>,
) -> io::Result<()> {
    let fixed = project.and_then(|p| p.default_agent.as_deref()) == Some(spec.backend.as_str());
    if !fixed && account.is_none() && spec.effort.is_none() {
        return Ok(());
    }
    let cwd = start_folder(&spec.cwd, project);
    let name = setup::check_name(&spec.backend, account);
    // Unpicked, the catalogue of the account it was placed on, where one was read [D182].
    let check = (account
        .is_none()
        .then_some(spec.starts_on.as_deref().unwrap_or("")))
    .and_then(|id| on_account(data, &spec.backend, id, &cwd))
    .or_else(|| core::checked::kept(data, &name, &cwd))
    .unwrap_or_default();
    if fixed
        && (check["enabled"] != true
            || check["path"].is_null()
            || check["models"].as_array().is_none_or(Vec::is_empty))
    {
        return Err(io::Error::other(
            "The project's default agent is unavailable. Choose another agent or account.",
        ));
    }
    if let Some(id) = account {
        let a = crate::accounts::agent(&spec.backend)?;
        crate::accounts::for_account(data, a, id, &cwd)?;
        if check["account_usable"] != true {
            return Err(io::Error::other(
                "The selected account isn't available. Check its sign-in or choose another account.",
            ));
        }
    }
    if spec.model.is_none() && spec.effort.is_none() {
        return Ok(());
    }
    let models = || check["models"].as_array().into_iter().flatten();
    let model = models()
        .find(|m| match &spec.model {
            Some(id) => m["id"] == *id,
            None => m["default"] == true,
        })
        .or_else(|| spec.model.as_deref().and_then(|id| ran_as(models(), id)))
        .ok_or_else(|| io::Error::other("Choose a model available to this account."))?;
    if spec
        .effort
        .as_deref()
        .is_some_and(|effort| !has_effort(model, effort))
    {
        return Err(io::Error::other("That effort isn't one this model has."));
    }
    Ok(())
}

/// The one listed model a running session's own id for it names ("claude-fable-5-2" is "Fable 5.2"),
/// where its catalogue lists it under a short id ("fable"), so a model inherited from it starts.
fn ran_as<'a>(models: impl Iterator<Item = &'a Value>, id: &str) -> Option<&'a Value> {
    let bare = |s: &str| -> String {
        let s = s.split('[').next().unwrap_or(s);
        s.chars()
            .filter(char::is_ascii_alphanumeric)
            .collect::<String>()
            .to_ascii_lowercase()
    };
    let id = bare(id);
    let mut named = models.filter(|m| {
        let name = bare(m["name"].as_str().unwrap_or(""));
        !name.is_empty() && id.ends_with(&name)
    });
    named.next().filter(|_| named.next().is_none())
}

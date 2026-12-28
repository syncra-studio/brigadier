//! Attach a CLI profile by reference, leaving its login and folder under the user's control.

use super::{agent, change, kept_apart, save};
use brigadier_core::{self as core, adapters::Adapter};
use brigadier_core::{
    Run, Spec,
    account::{PROFILE_UNAVAILABLE, account_slot, external_home},
    adapters,
};
use brigadier_frames::system;
use serde_json::{Value, json};
use std::{fs, io, path::Path};

/// A linked profile whose folder is gone: its check, kept unusable so worker placement doesn't
/// pick it from an older one.
pub(super) fn unavailable(data: &Path, agent: &str, id: &str) -> Option<Value> {
    external_home(data, id).filter(|home| !home.is_dir())?;
    // Kept once an hour, not at every read: each write tells every window to read again [D213].
    if crate::usage::usable_lately(data, agent, id) != Some(false) {
        crate::usage::checked(data, agent, id, &core::adapters::Check::default());
    }
    Some(json!({"installed": true, "profile_unavailable": true, "error": PROFILE_UNAVAILABLE}))
}

pub(super) fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    let [_, _, name, folder] = args else {
        return Err(io::Error::other(
            "usage: brigadier accounts link <agent> <folder>",
        ));
    };
    let a = agent(name)?;
    let accounts = a
        .accounts()
        .ok_or_else(|| io::Error::other("This agent keeps one login only"))?;
    let exe = a
        .exe()
        .ok_or_else(|| io::Error::other(format!("{} is not installed", a.label())))?;
    let home = fs::canonicalize(folder)?;
    fs::create_dir_all(data)?;
    let data_root = fs::canonicalize(data)?;
    let default = fs::canonicalize(adapters::own_home(accounts.home)).ok();
    if !home.is_dir()
        || home.starts_with(&data_root)
        || data_root.starts_with(&home)
        || default.as_ref() == Some(&home)
    {
        return Err(io::Error::other(
            "Choose a separate existing CLI profile folder.",
        ));
    }
    let path = home
        .to_str()
        .ok_or_else(|| io::Error::other("The profile folder must be a UTF-8 path."))?;
    let cwd = system::home_path("");
    let mut run = Run::own_login(&Spec::default());
    run.account = Some((accounts.var.into(), home.clone()));
    let checked = a.check(&run, &exe, &cwd).map_err(io::Error::other)?;
    if checked.signed_in != Some(true) || !kept_apart(a, "external", &checked.how) {
        return Err(io::Error::other(format!(
            "Sign in to {} in this folder from your terminal first.",
            a.label()
        )));
    }

    let (_one, mut v) = change(data)?;
    let entries = v["accounts"].as_array_mut().unwrap();
    if entries
        .iter()
        .filter_map(|entry| entry["id"].as_str())
        .any(|id| external_home(data, id).as_ref() == Some(&home))
    {
        return Err(io::Error::other("This profile folder is already linked."));
    }
    let id = format!("a{}", &system::uuid()[..8]);
    let slot = account_slot(data, &id);
    fs::create_dir_all(slot.parent().unwrap())?;
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut fs::DirBuilder::new(), 0o700).create(&slot)?;
    #[cfg(not(unix))]
    fs::create_dir(&slot)?;
    let name: String = home
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("")
        .chars()
        .take(60)
        .collect();
    entries.push(json!({"id": id, "agent": a.name(), "name": name}));
    if let Err(error) =
        fs::write(slot.join("brigadier-external-home"), path).and_then(|()| save(data, &v))
    {
        let _ = fs::remove_dir_all(&slot);
        return Err(error);
    }
    Ok(json!({"ok": true, "account": id}))
}

/// Before linked profile `id` is unlinked: each chat that ran there keeps where, so its delete
/// still removes its files there [D35]. The chats on it now; None for a managed account, whose
/// chats keep the home its history links lead to, the login's when it was added [D186].
pub(super) fn unlinking(
    data: &Path,
    a: &dyn Adapter,
    id: &str,
    ids: &[String],
) -> io::Result<Option<Vec<String>>> {
    let linked = external_home(data, id);
    let history = || {
        let link = account_slot(data, id).join(a.accounts()?.links.first()?);
        Some(fs::read_link(link).ok()?.parent()?.to_path_buf())
    };
    let Some(home) = linked.clone().or_else(history) else {
        return Ok(None);
    };
    let mut moved = vec![];
    for s in ids {
        let Ok((spec, f)) = core::load(data, s).and_then(|spec| {
            let f = core::fold(&spec.dir, true)?.fold;
            Ok((spec, f))
        }) else {
            continue;
        };
        let (dir, on) = (&spec.dir, f.accounts.get(a.name()).is_some_and(|x| x == id));
        // Only a chat on this agent now, with no other pick waiting, is moved on.
        let backend = if f.backend.is_empty() {
            &spec.backend
        } else {
            &f.backend
        };
        let now = on && backend == a.name() && f.picked.is_none();
        if on || (f.convs.iter()).any(|(b, x, _)| b == a.name() && x == id) {
            fs::write(
                core::account::unlinked_home(dir, id),
                home.to_string_lossy().as_bytes(),
            )?;
        }
        moved.extend(now.then(|| s.clone()));
    }
    Ok(linked.map(|_| moved))
}

/// After the unlink: a chat that was on it starts a new conversation on this computer's login
/// from the hand-off with its next message, as a pick does, since the login lacks its history [D98].
pub(super) fn hand_off(data: &Path, a: &dyn Adapter, chats: &[String]) {
    if chats.is_empty() {
        return;
    }
    // A chat on the CLI's default model is picked onto the login's default.
    let listed = crate::models::run(data, &["models".into()]).unwrap_or_default();
    let groups = listed["groups"].as_array().into_iter().flatten();
    let models = groups
        .filter(|g| g["provider"] == a.name())
        .flat_map(|g| g["models"].as_array());
    let default = (models.flatten())
        .find(|m| m["default"] == true)
        .and_then(|m| m["id"].as_str());
    for s in chats {
        let picked = core::load(data, s).and_then(|spec| {
            let f = core::fold(&spec.dir, true)?.fold;
            // As it runs now: the session's own model, effort and fast tier where none was set since.
            let run = core::as_run(&spec, &f, a.name(), None);
            let Some(model) = run.model.clone().or(default.map(String::from)) else {
                return Err(io::Error::other("no model to start it on"));
            };
            let note = json!({"event": "setup", "backend": a.name(), "model": model,
                "effort": run.effort, "fast": run.fast, "pick": true,
                "name": "this computer's login", "from_label": a.label(), "to_label": a.label()});
            crate::owner::ensure(data, &spec)?;
            crate::owner::call(data, s, json!({"op": "note", "data": note}))
        });
        if let Err(e) = picked {
            eprintln!("brigadier: {s} keeps its conversation after the unlink: {e}");
        }
    }
}

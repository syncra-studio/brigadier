//! The computer's login of an agent with accounts, taken out of Brigadier and added back [#1056].

use super::{STORE, free, load, save};
use brigadier_core::{self as core, adapters::Adapter};
use serde_json::{Value, json};
use std::{io, path::Path};

/// Removes agent `a`'s computer login from Brigadier, never from its CLI, which stays signed in:
/// refused while a chat on it is working, as an added account's Remove [D51]. Its chats go on with
/// an added account, and nothing lists, checks or runs on it till it's added back [#1056].
/// `check`: only how many chats are on it, for the confirm.
pub(super) fn remove(data: &Path, a: &dyn Adapter, check_only: bool) -> io::Result<Value> {
    if a.accounts().is_none() {
        return Err(io::Error::other(format!(
            "{} keeps one login only",
            a.label()
        )));
    }
    // On it, or picked for its next turn [D226]; read before it goes, when a fold still shows it.
    let on = |s: &String| {
        let f = core::fold(&core::session_dir(data, s), true).map(|f| f.fold);
        f.is_ok_and(|f| {
            let b = match f.backend.as_str() {
                "" => core::load(data, s).map(|s| s.backend).unwrap_or_default(),
                b => b.to_string(),
            };
            let picked = f.picked.as_ref().filter(|p| p.backend == a.name());
            (b == a.name() && !f.accounts.contains_key(&b))
                || picked.is_some_and(|p| p.account.as_deref() == Some(""))
        })
    };
    let ids = core::ids(data);
    let using: Vec<&String> = ids.iter().filter(|s| on(s)).collect();
    if check_only {
        return Ok(json!({"ok": true, "chats": using.len()}));
    }
    // Off first: no turn starts on it [D172]. Each that passed its fence before is waited out.
    set(data, a, true)?;
    for s in &ids {
        drop(core::worktrees::lock(&core::session_dir(data, s)));
    }
    let freed = free(data, &ids, using);
    if !freed.as_ref().is_ok_and(Option::is_none) {
        set(data, a, false)?;
    }
    Ok(freed?.unwrap_or_else(|| json!({"ok": true})))
}

/// Removes added account `id` and the computer's login its row merged (`own_login`): the same
/// account, so it leaves Brigadier, the login first, each with its own busy check [#1056].
pub(super) fn with_added(data: &Path, id: &str, check_only: bool) -> io::Result<Value> {
    let a = super::find(data, id)?.0;
    if check_only {
        let chats = |v: Value| v["chats"].as_u64().unwrap_or(0);
        let on = chats(remove(data, a, true)?) + chats(super::remove(data, id, true)?);
        return Ok(json!({"ok": true, "chats": on}));
    }
    let login = remove(data, a, false)?;
    if login["ok"] != true {
        return Ok(login);
    }
    let added = super::remove(data, id, false)?;
    if added["ok"] != true {
        set(data, a, false)?;
    }
    Ok(added)
}

/// Takes agent `a`'s computer login out of Brigadier (`off`) or adds it back (`accounts add A
/// --login`) [#1056].
pub(super) fn set(data: &Path, a: &dyn Adapter, off: bool) -> io::Result<Value> {
    let _one = STORE.lock().unwrap();
    let mut v = load(data);
    match off {
        true => v["logins_off"][a.name()] = brigadier_frames::log::now_ms().into(),
        false => {
            v["logins_off"].as_object_mut().unwrap().remove(a.name());
        }
    }
    save(data, &v)?;
    Ok(json!({"ok": true}))
}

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
    if check_only {
        let chats = (core::ids(data).iter())
            .filter(|s| on(data, s, a.name(), "", None))
            .count();
        return Ok(json!({"ok": true, "chats": chats}));
    }
    // Off first: no turn starts on it [D172]. Each that passed its fence before is waited out, so
    // a fold shows it; one made meanwhile is read after.
    set(data, a, true)?;
    let to = core::account::stand_in(data, a.name());
    let ids = core::ids(data);
    for s in &ids {
        drop(core::worktrees::lock(&core::session_dir(data, s)));
    }
    let using: Vec<&String> = (ids.iter())
        .filter(|s| on(data, s, a.name(), "", to.as_deref()))
        .collect();
    let freed = free(data, &ids, using);
    if !freed.as_ref().is_ok_and(Option::is_none) {
        set(data, a, false)?;
    }
    Ok(freed?.unwrap_or_else(|| json!({"ok": true})))
}

/// Whether chat `s` is on agent `b`'s account `id` ("" the computer's login, which a chat with no
/// account of its own for `b` is on), or has it picked for its next turn [D226]. With the login
/// off, a fold has moved its chats onto `to`: one with no conversation of its own there is still
/// on the login.
fn on(data: &Path, s: &str, b: &str, id: &str, to: Option<&str>) -> bool {
    let f = core::fold(&core::session_dir(data, s), true).map(|f| f.fold);
    f.is_ok_and(|f| {
        let backend = match f.backend.as_str() {
            "" => core::load(data, s).map(|s| s.backend).unwrap_or_default(),
            x => x.to_string(),
        };
        let moved = |x: &str| Some(x) == to && !f.convs.iter().any(|c| c.0 == b && c.1 == x);
        let mine = |x: Option<&String>| match id {
            "" => x.is_none_or(|x| x.is_empty() || moved(x)),
            id => x.is_some_and(|x| x == id),
        };
        let picked = f.picked.as_ref().filter(|p| p.backend == b);
        (backend == b && mine(f.accounts.get(b)))
            || picked.is_some_and(|p| mine(p.account.as_ref().or(f.accounts.get(b))))
    })
}

/// Removes added account `id` and the computer's login its row merged (`own_login`): the same
/// account, so it leaves Brigadier, the login first, each with its own busy check [#1056].
pub(super) fn with_added(data: &Path, id: &str, check_only: bool) -> io::Result<Value> {
    let a = super::find(data, id)?.0;
    if check_only {
        // A chat on both, on one and picked for the other, counts once.
        let both = |s: &String| on(data, s, a.name(), "", None) || on(data, s, a.name(), id, None);
        let chats = core::ids(data).iter().filter(|s| both(s)).count();
        return Ok(json!({"ok": true, "chats": chats}));
    }
    let login = remove(data, a, false)?;
    if login["ok"] != true {
        return Ok(login);
    }
    let added = super::remove(data, id, false);
    if !added.as_ref().is_ok_and(|v| v["ok"] == true) {
        set(data, a, false)?;
    }
    added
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

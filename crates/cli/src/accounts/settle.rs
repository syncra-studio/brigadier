//! An added account settled once its sign-in closed, whichever screen closed it [D218, D221].

use super::{STORE, accounts_of, check, load, remove, save};
use crate::usage;
use brigadier_core::account::external_home;
use brigadier_core::adapters::{self, Adapter};
use serde_json::{Value, json};
use std::{io, path::Path};

/// An added account once its sign-in closed: removed, as Remove would, if its check says signed out
/// and it never signed in, so a cancelled or abandoned add leaves no row behind; or if it signed in
/// as a signed-in account added before it (same email and org), with the note saying so [D218,
/// D221]. A removal refused or failed is the caller's error.
pub(crate) fn settle(data: &Path, a: &dyn Adapter, id: &str) -> io::Result<Option<&'static str>> {
    if external_home(data, id).is_some() {
        return Ok(None);
    }
    // Only an add made since `new` was kept can be abandoned: an older account's signed-out check may
    // have wiped who it was, so it's kept.
    let new = (load(data)["accounts"].as_array().into_iter().flatten())
        .any(|e| e["id"] == id && e["new"] == true);
    let known = !new || usage::load(data)[usage::key(a.name(), id)]["ever"] == true;
    let home = adapters::home_path("").display().to_string();
    let c = check(a, data, id, &home);
    let take = |note| match remove(data, id, false)? {
        v if v["ok"] == true => Ok(note),
        v => Err(io::Error::other(
            v["message"]
                .as_str()
                .unwrap_or("It couldn't be removed.")
                .to_string(),
        )),
    };
    if c["signed_in"] != true {
        // Only a check that says signed out: one that failed or timed out may hide a good login.
        return match !known && c["signed_in"] == false {
            true => take(None),
            false => Ok(None),
        };
    }
    let who = |c: &Value| (c["email"].as_str().map(str::to_lowercase), c["org"].clone());
    let me = who(&c);
    let list = load(data);
    let before: Vec<String> = (accounts_of(&list, a.name()).into_iter().map(|(x, _)| x))
        .take_while(|x| x != id)
        .filter(|x| external_home(data, x).is_none())
        .collect();
    // Check prior accounts (including the default CLI login "") in parallel so duplicates are caught
    // cleanly without creating a shadow folder or stalling sequentially.
    let matched: Option<String> = if me.0.is_some() && !before.is_empty() {
        std::thread::scope(|s| {
            let jobs: Vec<_> = before
                .iter()
                .map(|x| {
                    let (home, me) = (&home, &me);
                    s.spawn(move || {
                        let t = check(a, data, x, home);
                        (t["signed_in"] == true && who(&t) == *me).then(|| x.clone())
                    })
                })
                .collect();
            jobs.into_iter().find_map(|j| j.join().ok().flatten())
        })
    } else {
        None
    };
    let Some(twin) = matched else {
        return Ok(None);
    };
    let note = if twin.is_empty() {
        "That account is already connected via your default CLI login."
    } else {
        "That account is already added."
    };
    take(Some(note))?;
    noted(data, a.name(), note)?;
    Ok(Some(note))
}

/// Keeps a settle's word for an agent's accounts, shown for 10 min by every screen [D221].
pub(crate) fn noted(data: &Path, agent: &str, text: &str) -> io::Result<()> {
    let _one = STORE.lock().unwrap();
    let mut v = load(data);
    v["notes"][agent] = json!({"text": text, "at": brigadier_frames::log::now_ms()});
    save(data, &v)
}

//! An added account settled once its sign-in closed, whichever screen closed it [D218, D221].

use super::{STORE, accounts_of, check, load, remove_with, save};
use crate::usage;
use brigadier_core::account::external_home;
use brigadier_core::adapters::{self, Adapter};
use serde_json::{Value, json};
use std::{io, path::Path};

/// An added account once its sign-in closed: removed immediately if cancelled before ever signing in,
/// removed if its check says signed out and it never signed in, or removed as a duplicate if it
/// signed in as a signed-in account added before it (same email and org) [D218, D221].
pub(crate) fn settle(
    data: &Path,
    a: &dyn Adapter,
    id: &str,
    cancelled: bool,
) -> io::Result<Option<&'static str>> {
    if external_home(data, id).is_some() {
        return Ok(None);
    }
    let u = usage::load(data);
    let new = (load(data)["accounts"].as_array().into_iter().flatten())
        .any(|e| e["id"] == id && e["new"] == true);
    let known = !new || u[usage::key(a.name(), id)]["ever"] == true;
    let take = |note, skip_check| match remove_with(data, id, false, skip_check)? {
        v if v["ok"] == true => Ok(note),
        v => Err(io::Error::other(
            v["message"]
                .as_str()
                .unwrap_or("It couldn't be removed.")
                .to_string(),
        )),
    };
    // User explicitly cancelled an abandoned new account: skip CLI probes and clean up in <20ms.
    if cancelled && !known {
        return take(None, true);
    }
    let home = adapters::home_path("").display().to_string();
    let c = check(a, data, id, &home);
    if c["signed_in"] != true {
        return match !known && c["signed_in"] == false {
            true => take(None, true),
            false => Ok(None),
        };
    }
    let who = |c: &Value| (c["email"].as_str().map(str::to_lowercase), c["org"].clone());
    let me = who(&c);
    let list = load(data);
    let u = usage::load(data);
    // Only live-probe prior accounts whose cached identity matches `me` (or is unknown) so adding a
    // genuinely distinct account never pays a full CLI probe for every existing account.
    let candidates: Vec<String> = (accounts_of(&list, a.name()).into_iter().map(|(x, _)| x))
        .take_while(|x| x != id)
        .filter(|x| external_home(data, x).is_none())
        .filter(|x| {
            let e = &u[usage::key(a.name(), x)];
            let cached_email = e["email"].as_str().map(str::to_lowercase);
            let cached_org = e.get("org").unwrap_or(&e["check"]["org"]);
            x.is_empty()
                || cached_email.is_none()
                || (cached_email == me.0 && *cached_org == me.1)
        })
        .collect();
    let matched: Option<String> = if me.0.is_some() && !candidates.is_empty() {
        std::thread::scope(|s| {
            let jobs: Vec<_> = candidates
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
    take(Some(note), false)?;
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

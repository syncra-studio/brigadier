//! The GitHub account and browser profile a project's sessions use: its own pick, else its
//! space's, else the default. Read where they're used, never copied, so a project follows its space.

use super::{Project, locked, saved_records, write};
use crate::host::{accounts::known, is_for, login_for_host};
use crate::spaces::{self, Saved, Space};
use serde_json::{Value, json};
use std::path::Path;
use std::{fs, io};

/// Where an effective pick was made; `Default`: nowhere, the app's own.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum From {
    Project,
    Space,
    Default,
}

fn space<'a>(spaces: &'a Saved, p: &Project) -> Option<&'a Space> {
    let id = spaces.of_project(&p.id);
    spaces.spaces.iter().find(|s| s.id == id)
}

/// The account `p` uses with no pick of its own: its space's, unless that is for another server
/// than `p`'s, else the one found by itself.
fn followed_account<'a>(data: &Path, p: &'a Project, spaces: &'a Saved) -> Option<(&'a str, From)> {
    let of_space = space(spaces, p).and_then(|s| s.github_account.as_deref());
    (of_space.filter(|pick| is_for(&known(data, p), pick)))
        .map(|pick| (pick, From::Space))
        .or_else(|| Some((p.github_found.as_deref()?, From::Default)))
}

/// `p`'s effective GitHub account; None: none found yet.
pub fn account(data: &Path, p: &Project) -> io::Result<Option<(String, From)>> {
    if let Some(own) = &p.github_account {
        return Ok(Some((own.clone(), From::Project)));
    }
    let spaces = spaces::read(data)?;
    Ok(followed_account(data, p, &spaces).map(|(pick, from)| (pick.into(), from)))
}

/// `p`'s effective browser profile, of those `live`; None: the default one.
pub fn browser_profile(p: &Project, spaces: &Saved, live: impl Fn(&str) -> bool) -> Option<String> {
    let own = p.browser_profile.as_deref().filter(|id| live(id));
    own.or_else(|| followed_profile(p, spaces, &live))
        .map(String::from)
}

fn followed_profile<'a>(
    p: &Project,
    spaces: &'a Saved,
    live: impl Fn(&str) -> bool,
) -> Option<&'a str> {
    (space(spaces, p)?.browser_profile.as_deref()).filter(|id| live(id))
}

/// What `p` gets with no pick of its own, for its settings: each a value and whether it is the
/// space's or the default; null for an account not found yet.
pub fn follows(data: &Path, p: &Project, spaces: &Saved, profiles: Option<&Profiles>) -> Value {
    let said = |(value, from): (&str, From)| json!({"value": value, "space": from == From::Space});
    let browser = profiles.map(|all| {
        let of_space = followed_profile(p, spaces, |id| all.live(id));
        said(of_space.map_or((&all.default, From::Default), |id| (id, From::Space)))
    });
    json!({"github": followed_account(data, p, spaces).map(said), "browser": browser})
}

/// The browser's profiles as the CLI's registry keeps them: those not being deleted, and the default.
pub struct Profiles {
    live: Vec<String>,
    default: String,
}

impl Profiles {
    pub fn read(data: &Path) -> io::Result<Self> {
        let places: Value = match fs::read(data.join("browser/browser-profiles.json")) {
            Ok(bytes) => serde_json::from_slice(&bytes)?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                json!({"profiles": [{"id": "default"}], "defaultId": "default"})
            }
            Err(e) => return Err(e),
        };
        let all = places["profiles"].as_array().into_iter().flatten();
        let live = all.filter(|p| p["deleting"] != true);
        Ok(Self {
            live: live
                .filter_map(|p| p["id"].as_str().map(String::from))
                .collect(),
            default: (places["defaultId"].as_str())
                .ok_or_else(|| io::Error::other("Invalid profile registry"))?
                .into(),
        })
    }

    fn live(&self, id: &str) -> bool {
        self.live.iter().any(|p| p == id)
    }
}

/// Clears a deleted browser profile from the projects and spaces that picked it.
pub fn drop_profile(data: &Path, id: &str) -> io::Result<()> {
    let clear = |pick: &mut Option<String>| pick.take_if(|p| p == id).is_some();
    {
        let (_lock, mut list) = locked(data)?;
        let cleared = (list.iter_mut()).filter_map(|p| clear(&mut p.browser_profile).then_some(()));
        if cleared.count() > 0 {
            write(data, &list)?;
        }
    }
    spaces::change(data, |s| {
        for space in s.spaces.iter_mut().chain(s.inbox.as_mut()) {
            clear(&mut space.browser_profile);
        }
        Ok(())
    })?;
    Ok(())
}

/// Marks `projects.json` once `split` has run on it.
const SPLIT: &str = "own_picks";

/// Once: an older build saved what it copied (the default profile, the space's picks) or found by
/// itself (the GitHub login) as if the user picked it. Those go, so the project follows; any other
/// stays its own pick. A file that can't be read stops it unmarked, for the next start.
pub fn split(data: &Path) -> io::Result<()> {
    let (_lock, mut list) = locked(data)?;
    let path = data.join("projects.json");
    if saved_records(&path)?[SPLIT] == true {
        return Ok(());
    }
    let (spaces, profiles) = (spaces::read(data)?, Profiles::read(data)?);
    for p in &mut list {
        let space = space(&spaces, p);
        let of_space = space.and_then(|s| s.browser_profile.as_deref());
        p.browser_profile.take_if(|id| {
            !profiles.live(id) || *id == profiles.default || Some(id.as_str()) == of_space
        });
        let same = |a: &str, b: &str| a.eq_ignore_ascii_case(b);
        let facts = known(data, p);
        let server = facts["of"][0].as_str().and_then(|key| key.split_once('/'));
        let host = server.map_or("", |(host, _)| host);
        // One picker saves `github:<host>:<login>`, the other the login alone.
        let login = |pick: &str| {
            let login = login_for_host(pick, "github", host).unwrap_or(pick);
            login.to_ascii_lowercase()
        };
        let of_space = space.and_then(|s| s.github_account.as_deref());
        match of_space.filter(|pick| is_for(&facts, pick)) {
            Some(pick) => drop((p.github_account).take_if(|own| login(own) == login(pick))),
            None => {
                // As the look for it picks: the first that can see it, none unsure before it.
                let first = (facts["logins"].as_array().into_iter().flatten())
                    .find(|l| l["sees"] != false)
                    .filter(|l| l["sees"] == true)
                    .and_then(|l| l["login"].as_str());
                let found = |own: &mut String| first.is_some_and(|login| same(own, login));
                if let Some(login) = p.github_account.take_if(found) {
                    p.github_found = Some(login);
                }
            }
        }
    }
    let mut records = saved_records(&path)?;
    records["projects"] = serde_json::to_value(&list)?;
    records[SPLIT] = true.into();
    crate::write_atomic(&path, &serde_json::to_vec_pretty(&records)?)
}

//! `host <id> watch [on|off|status] [--on <event,…>] [--pr <ref>]`: whether a session is woken when
//! one of its PRs needs it, off until asked for [D1027], kept as `pr-watch.json` in its folder for
//! the app's watch to read; and `host <id> update-branch <ref> [--head <sha>]`.

use super::super::{arg, flag};
use brigadier_core::{self as core, host};
use serde_json::{Value, json};
use std::io;
use std::path::Path;

const FILE: &str = "pr-watch.json";
const LOOKED: &str = "pr-watch-looked.json";
const EVENTS: [&str; 4] = ["conflicts", "checks_failed", "behind", "review_requested"];

/// These two verbs; None for any other.
pub(super) fn run(data: &Path, id: &str, args: &[String]) -> io::Result<Option<Value>> {
    match arg(args, 2)? {
        "watch" => watch(data, id, args).map(Some),
        "update-branch" => {
            let (at, n) = super::named(args)?;
            host::named(data, id, &at)?.update_branch(&at, n, flag(args, "--head"))?;
            Ok(Some(json!({"ok": true})))
        }
        _ => Ok(None),
    }
}

fn watch(data: &Path, id: &str, args: &[String]) -> io::Result<Value> {
    // A claimed repo's PRs are its chat's, and only a session can be woken.
    let id = id.split_once('@').map_or(id, |(sid, _)| sid);
    core::load(data, id)?;
    let dir = core::session_dir(data, id);
    let path = dir.join(FILE);
    let word = args.get(3).map_or("status", String::as_str);
    let _lock = (word != "status")
        .then(|| core::projects::lock(&dir, "pr-watch.lock"))
        .transpose()?;
    let was: Value = match std::fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes)?,
        Err(e) if e.kind() == io::ErrorKind::NotFound => Value::Null,
        Err(e) => return Err(e),
    };
    if word == "status" {
        return Ok(json!({"ok": true, "prWatch": was}));
    }
    let pr = (flag(args, "--pr"))
        .map(|pr| match host::qualified(pr) {
            Some((at, n)) => Ok(format!("{at}#{n}")),
            None => Err(io::Error::other("A PR is named host/owner/name#n.")),
        })
        .transpose()?;
    let on = match flag(args, "--on") {
        Some(list) => {
            let events: Vec<&str> = list.split(',').collect();
            if let Some(odd) = events.iter().find(|e| !EVENTS.contains(e)) {
                let all = EVENTS.join(", ");
                return Err(io::Error::other(format!("{odd:?} isn't one of {all}.")));
            }
            json!(events)
        }
        None if was["on"].is_array() => was["on"].clone(),
        None => json!(EVENTS),
    };
    let watching = was["enabled"] == true;
    // None named: every PR the session lists.
    let mut prs: Vec<String> = (was["prs"].as_array().into_iter().flatten())
        .filter_map(|p| p.as_str().map(String::from))
        .collect();
    let next = match (word, pr) {
        ("on", None) => json!({"enabled": true, "on": on, "prs": []}),
        ("on", Some(pr)) => {
            // From watching them all, this narrows to the one named.
            if !prs.contains(&pr) {
                prs.push(pr);
            }
            json!({"enabled": true, "on": on, "prs": prs})
        }
        ("off", None) => json!({"enabled": false, "on": on, "prs": []}),
        ("off", Some(_)) if watching && prs.is_empty() => {
            return Err(io::Error::other(
                "Every PR of this session is watched. Turn it off, or on with --pr for those to keep.",
            ));
        }
        ("off", Some(pr)) => {
            prs.retain(|p| *p != pr);
            json!({"enabled": watching && !prs.is_empty(), "on": on, "prs": prs})
        }
        _ => return Err(io::Error::other(super::super::USAGE)),
    };
    core::write_atomic(&path, next.to_string().as_bytes())?;
    if next["enabled"] != true {
        let _ = std::fs::remove_file(dir.join(LOOKED));
    }
    Ok(json!({"ok": true, "prWatch": next}))
}

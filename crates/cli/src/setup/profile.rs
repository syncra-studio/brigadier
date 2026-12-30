//! What onboarding keeps, in `profile.json` [D45].

use super::{agents, available};
use crate::flag;
use brigadier_core::{self as core, projects, writer};
use brigadier_frames::system;
use serde_json::{Value, json};
use std::{fs, io, path::Path};

/// Current intro version stored as `intro_version` in `profile.json` (matched by `app/main/intro.ts`).
/// Profiles below this — including legacy `intro_seen: true` profiles with no version — play the intro once.
pub const INTRO_VERSION: u64 = 2;

fn read_profile(data: &Path) -> io::Result<Value> {
    match fs::read(data.join("profile.json")) {
        Ok(bytes) => Ok(Value::Object(serde_json::from_slice(&bytes)?)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(json!({})),
        Err(e) => Err(e),
    }
}

fn fill_writer(data: &Path, p: &mut Value) -> bool {
    if p["git_writer"].is_null()
        && let Some(first) = crate::commit::first(data)
    {
        p["git_writer"] = json!(first);
        return true;
    }
    false
}

/// Whether an agent's CLI is already here, decided once, as the first thing onboarding keeps and so before it
/// installs any: a restart part way never moves a newcomer to the longer setup. A fresh profile's first read
/// leaves it, as looking reads the login shell, which would hold up the first window; one from before this,
/// left part way, is decided as it's read.
fn fill_developer(args: &[String], p: &mut Value) -> bool {
    let started = args.len() > 1 || p["name"].as_str().is_some_and(|n| !n.is_empty());
    if p["onboarded"] == true || p["developer"].is_boolean() || !started {
        return false;
    }
    p["developer"] = available().iter().any(|a| a.exe().is_some()).into();
    true
}

/// The home catalogue has just been checked; save its first writer if one is still missing.
pub(super) fn checked(data: &Path) -> io::Result<Value> {
    if let Ok(p) = read_profile(data)
        && !p["git_writer"].is_null()
    {
        return Ok(p["git_writer"].clone());
    }
    let _one = projects::lock(data, "profile.lock")?;
    let mut p = read_profile(data)?;
    if fill_writer(data, &mut p) {
        core::write_atomic(&data.join("profile.json"), p.to_string().as_bytes())?;
    }
    Ok(p["git_writer"].clone())
}

/// `profile [--name N] [--intro] [--done] [--tour] [--replay]`: what onboarding keeps, in `profile.json`; `--tour` marks the
/// tour offered or taken, so it never comes back on its own [D3109]. `--replay` unsees the intro alone,
/// so the next window plays it again and Continue lands in the app. Projects are records of their own
/// (`projects`); an explicit write drops the plain paths they moved from. A missing writer is filled
/// from ready agents, and `--git-writer null` chooses that first model again when one is known.
pub(super) fn profile(data: &Path, args: &[String]) -> io::Result<Value> {
    // The plain paths move to the records before a write here drops them.
    projects::list(data)?;
    let _one = projects::lock(data, "profile.lock")?;
    let mut p = read_profile(data)?;
    if let Some(name) = flag(args, "--name") {
        p["name"] = name.trim().chars().take(80).collect::<String>().into();
    }
    // Not the name's own word: a name of `--tour` is a name.
    let has =
        |f: &str| (0..args.len()).any(|i| args[i] == f && (i == 0 || args[i - 1] != "--name"));
    if has("--git-writer") {
        let value = flag(args, "--git-writer").ok_or_else(|| io::Error::other(crate::USAGE))?;
        p["git_writer"] = json!(writer::parse_choice(serde_json::from_str(value)?)?);
    }
    if has("--intro") {
        p["intro_version"] = INTRO_VERSION.into();
        p.as_object_mut().unwrap().remove("intro_seen");
    }
    for (field, flag) in [("onboarded", "--done"), ("tour_seen", "--tour")] {
        if has(flag) {
            p[field] = true.into();
        }
    }
    if has("--replay") {
        p["intro_version"] = 0.into();
    }
    let filled = fill_writer(data, &mut p) | fill_developer(args, &mut p);
    if args.len() > 1 {
        p.as_object_mut().unwrap().remove("projects");
    }
    if args.len() > 1 || filled {
        core::write_atomic(&data.join("profile.json"), p.to_string().as_bytes())?;
    }
    p.as_object_mut().unwrap().remove("projects");
    p.as_object_mut().unwrap().remove("intro_seen");
    p["name"] = p["name"].as_str().unwrap_or("").into();
    p["intro_version"] = p["intro_version"].as_u64().unwrap_or(0).into();
    p["intro_current"] = INTRO_VERSION.into();
    for field in ["onboarded", "tour_seen"] {
        p[field] = (p[field] == true).into();
    }
    p["ok"] = true.into();
    if args.len() == 1 {
        p["agents"] = agents(data, &system::home_path(""), available(), true)?.into();
    }
    Ok(p)
}

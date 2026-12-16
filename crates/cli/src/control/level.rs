//! The session's permission level: the user's pick, and Brigadier's own change for a night.

use super::new_cid;
use crate::owner;
use brigadier_core::{self as core, Spec, adapters};
use serde_json::{Value, json};
use std::fs::{File, OpenOptions};
use std::io;
use std::path::Path;

/// Held while its level changes, so the user's pick and a night's own never cross.
pub(crate) fn held_level(dir: &Path) -> io::Result<File> {
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join("level.lock"))?;
    lock.lock()?;
    Ok(lock)
}

/// The session's permission level: a running turn takes it at once [D166], else its next turn start [D129, D170].
pub fn level(data: &Path, args: &[String]) -> io::Result<Value> {
    let id = crate::arg(args, 1)?;
    let mut spec = core::load(data, id)?;
    let op = crate::flag(args, "--op");
    if let Some(want) = args.get(2).filter(|w| !w.starts_with("--")) {
        // Held to Ask, it can't be raised: the project's trust is the way [D166, D187].
        if want != "ask" && crate::models::held(data, spec.project.as_deref()) {
            return Err(io::Error::other(
                "This folder isn't trusted, so chats here ask first. Change it in the project's settings.",
            ));
        }
        let _one = held_level(&spec.dir)?;
        spec = core::load(data, id)?;
        spec.level = Some(want.clone());
        // The owner's pick: a worker given one keeps it when its lead's level changes [D91].
        spec.level_op = Some(op.unwrap_or("owner").into());
        at_level(data, &spec)?;
        crate::overnight::picked(&spec.dir)?;
        follow(data, id, want);
    }
    Ok(json!({"ok": true, "level": spec.level, "op": op}))
}

/// A lead's new level reaches its workers, theirs too, but not one whose level the owner set: live
/// if wider, a stricter one stopping its running step once [D91, D17, D70]. One that can't take it keeps its own.
fn follow(data: &Path, lead: &str, want: &str) {
    for r in crate::workers::records(data, lead) {
        let held = want != "ask" && crate::models::held(data, r.project.as_deref());
        // Under its family's lock: one not made yet is made on the new level, never on the old.
        let made = crate::workers::family_lock(data, &r.root).map(|_family| {
            let made = core::load(data, &r.wid).is_ok();
            let now = crate::workers::record(data, lead, &r.wid);
            if let Some(mut now) = now.filter(|n| !made && n.state == "starting" && !held) {
                now.level = Some(want.into());
                let _ = crate::workers::save(data, lead, &now);
            }
            made
        });
        let Ok(_one) = core::load(data, &r.wid).and_then(|s| held_level(&s.dir)) else {
            continue;
        };
        if made.is_ok_and(|m| !m) {
            continue;
        }
        let Ok(mut spec) = core::load(data, &r.wid) else {
            continue;
        };
        if spec.level_op.as_deref().is_some_and(|o| o != "lead") || held {
            continue;
        }
        if spec.level.as_deref() != Some(want) {
            spec.level = Some(want.into());
            spec.level_op = Some("lead".into());
            if at_level(data, &spec).is_err() {
                continue;
            }
        }
        follow(data, &r.wid, want);
    }
}

/// The same for Brigadier's own change: a night's Full access, then the level it took over.
/// Its caller holds `held_level`.
pub(crate) fn relevel(data: &Path, id: &str, level: Option<String>) -> io::Result<()> {
    let spec = core::load(data, id)?;
    at_level(data, &Spec { level, ..spec })
}

fn at_level(data: &Path, spec: &Spec) -> io::Result<()> {
    let f = core::fold(&spec.dir, true)?;
    // Checked against the agent the next message goes to [D225].
    if let Some(a) = adapters::get(crate::models::next_agent(spec, &f.fold)) {
        core::level(spec, a, false).map_err(io::Error::other)?;
    }
    // A running turn takes it now, before it's saved, so no cut races it [D166].
    live(data, spec, &f.fold)?;
    core::create(data, spec)?;
    Ok(())
}

/// A running turn's child takes the session's level, model and effort now, its turn going on;
/// a stricter level is left to stop its step [D17, D166, D70].
pub(crate) fn live(data: &Path, spec: &Spec, f: &core::fold::Fold) -> io::Result<()> {
    let id = spec.id.as_str();
    let ping = (!f.turn.is_none()).then(|| owner::call(data, id, json!({"op": "ping"})));
    if let Some(Ok(ping)) = ping.filter(|p| p.as_ref().is_ok_and(|p| p["child"].is_number())) {
        let child = Some(ping["spawn"].as_u64().unwrap_or(0));
        let call = |req| owner::call(data, id, req);
        let spec = crate::routing::told(data, spec);
        core::relevel(&spec, f, child, &call, &new_cid()).map_err(|e| {
            io::Error::other(
                e["why"]
                    .as_str()
                    .or(e["error"].as_str())
                    .unwrap_or("refused")
                    .to_string(),
            )
        })?;
    }
    Ok(())
}

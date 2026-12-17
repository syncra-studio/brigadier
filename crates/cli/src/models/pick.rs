//! `pick [--project P] --agent A --model M [--effort E] [--fast]`: the model and effort a new chat there
//! starts on, kept in Rust's one store (`core::picks`), which both apps read from the daemon's list.
//! What a user's own chat starts on or changes to is kept the same way; workers, reviewers, note
//! chats and schedules keep nothing.

use crate::flag;
use brigadier_core::picks::{self, Pick};
use brigadier_core::{self as core, Spec, adapters};
use serde_json::{Value, json};
use std::io;
use std::path::Path;

pub(super) fn has_effort(model: &Value, effort: &str) -> bool {
    model["efforts"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|e| e == effort)
}

/// The effort of `model`'s nearest `want`; None where it has none to pick.
pub(super) fn fit(model: &Value, want: &str) -> Option<String> {
    let efforts: Vec<String> = (model["efforts"].as_array().into_iter().flatten())
        .filter_map(|e| e.as_str().map(String::from))
        .collect();
    adapters::map_effort(&efforts, want).map(String::from)
}

pub fn pick(data: &Path, args: &[String]) -> io::Result<Value> {
    let (Some(agent), Some(model)) = (flag(args, "--agent"), flag(args, "--model")) else {
        return Err(io::Error::other(
            "usage: brigadier pick [--project P] --agent A --model M [--effort E] [--fast]",
        ));
    };
    if adapters::get(agent).is_none() {
        return Err(io::Error::other(format!("unknown agent {agent}")));
    }
    let project = flag(args, "--project");
    if let Some(id) = project {
        core::projects::get(data, id)?;
    }
    let effort = flag(args, "--effort").map(String::from);
    let fast = args.iter().any(|a| a == "--fast");
    keep(
        data,
        project,
        Pick {
            provider: agent.into(),
            model: model.into(),
            effort,
            fast,
        },
    )?;
    Ok(json!({"ok": true}))
}

fn keep(data: &Path, project: Option<&str>, pick: Pick) -> io::Result<()> {
    picks::save(data, project, pick)?;
    // The daemon's list sends it at once.
    crate::queue::wake::now();
    Ok(())
}

/// What a user's own chat starts on or changes to is where the next new chat there starts: never
/// a worker's, a reviewer's or a helper's, a note's chat or a schedule's run.
pub(crate) fn chose(
    data: &Path,
    spec: &Spec,
    provider: &str,
    model: &str,
    effort: Option<&str>,
    fast: bool,
) {
    let helper = spec.naked || spec.dir.join("worker.json").exists();
    if helper
        || ["note", "schedule"]
            .iter()
            .any(|k| spec.opts.contains_key(*k))
    {
        return;
    }
    let (provider, model, effort) = (provider.into(), model.into(), effort.map(String::from));
    let pick = Pick {
        provider,
        model,
        effort,
        fast,
    };
    let _ = keep(data, spec.project.as_deref(), pick);
}

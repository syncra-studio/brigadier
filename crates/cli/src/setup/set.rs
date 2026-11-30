//! `projects set`: a project's settings from the flags given, each left as it is when absent.

use crate::flag;
use brigadier_core::{self as core, projects};
use serde_json::{Value, json};
use std::io;
use std::path::Path;

pub fn set(data: &Path, id: &str, args: &[String]) -> io::Result<Value> {
    let trusted = flag(args, "--trusted")
        .map(|value| match value {
            "true" => Ok(Some(true)),
            "false" => Ok(Some(false)),
            "none" => Ok(None),
            _ => Err(io::Error::other("--trusted must be true, false or none")),
        })
        .transpose()?;
    // `--include` is one path a line; empty copies none [D178].
    let include = flag(args, "--include").map(|v| v.lines().map(String::from).collect());
    let browser = flag(args, "--browser-profile");
    let held = browser
        .filter(|id| !id.is_empty())
        .map(|id| crate::browser::hold_profile(data, id))
        .transpose()?;
    let change = projects::Change {
        branch_prefix: flag(args, "--branch-prefix").map(String::from),
        name: flag(args, "--name").map(String::from),
        folder: flag(args, "--folder").map(String::from),
        trusted,
        setup: flag(args, "--setup").map(String::from),
        background: flag(args, "--background").map(String::from),
        setup_minutes: flag(args, "--setup-minutes")
            .map(|v| {
                v.parse()
                    .map_err(|_| io::Error::other("--setup-minutes must be a number of minutes"))
            })
            .transpose()?,
        include,
        // Empty: the first account that can see it, found again [D631].
        github_account: flag(args, "--github-account")
            .map(|v| Some(v.to_string()).filter(|v| !v.is_empty())),
        // Empty: the default one, saved [D769].
        browser_profile: browser.map(|id| Some(id.to_string()).filter(|id| !id.is_empty())),
        pinned: None,
        // `""|tag:N|emoji:E|image:PATH`: an image is copied in.
        icon: flag(args, "--icon").map(String::from),
    };
    let project = projects::set(data, id, change)?;
    drop(held);
    // The answer stays saved when a CLI's own entry can't be written [D166].
    let failed = core::trust::sync(data, &project.id, None);
    Ok(json!({"ok": true, "project": project, "trust_errors": failed}))
}

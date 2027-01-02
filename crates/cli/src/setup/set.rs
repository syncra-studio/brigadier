//! `projects set`: a project's settings from the flags given, each left as it is when absent.

use crate::{flag, has};
use brigadier_core::{self as core, projects};
use serde_json::{Value, json};
use std::io;
use std::path::Path;

pub fn set(data: &Path, id: &str, args: &[String]) -> io::Result<Value> {
    let default_agent = flag(args, "--default-agent")
        .map(serde_json::from_str::<Option<(String, Option<String>)>>)
        .transpose()?;
    if let Some(Some((provider, account))) = &default_agent {
        let a = core::adapters::get(provider)
            .ok_or_else(|| io::Error::other("Choose a supported agent."))?;
        if let Some(account) = account {
            crate::accounts::for_account(
                data,
                a,
                account,
                &brigadier_frames::system::home_path(""),
            )?;
        } else if a.accounts().is_some() {
            return Err(io::Error::other("Choose an account for this agent."));
        }
    }
    let trusted = flag(args, "--trusted")
        .map(|value| match value {
            "true" => Ok(Some(true)),
            "false" => Ok(Some(false)),
            _ => Err(io::Error::other("--trusted must be true or false")),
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
        branch_prefix: if has(args, "--inherit-branch-prefix") {
            Some(None)
        } else {
            flag(args, "--branch-prefix").map(|v| Some(v.to_string()))
        },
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
        // Empty: no pick, so its space's, else the first account that can see it [D631].
        github_account: flag(args, "--github-account")
            .map(|v| Some(v.to_string()).filter(|v| !v.is_empty())),
        default_agent,
        // `["model", "effort"|null]`, or null: the default agent's model new chats here start on.
        default_model: flag(args, "--default-model")
            .map(serde_json::from_str::<Option<(String, Option<String>)>>)
            .transpose()?,
        // `worktree|local|existing:PATH`: where a new chat here works.
        work_in: flag(args, "--work-in").map(|v| match v.split_once(':') {
            Some((place, path)) => (place.to_string(), Some(path.to_string())),
            None => (v.to_string(), None),
        }),
        // Empty: no pick, so its space's, else the default one [D769].
        browser_profile: browser.map(|id| Some(id.to_string()).filter(|id| !id.is_empty())),
        pinned: None,
        out_of_sidebar: None,
        // `""|tag:N|emoji:E|image:PATH`: an image is copied in.
        icon: flag(args, "--icon").map(String::from),
        disallow: flag(args, "--disallow").map(String::from),
    };
    let project = projects::set(data, id, change)?;
    drop(held);
    // The answer stays saved when a CLI's own entry can't be written [D166].
    let failed = core::trust::sync(data, &project.id, None);
    Ok(json!({"ok": true, "project": project, "trust_errors": failed}))
}

/// `projects sidebar <id> [--off]`: one of the sidebar's spaces, or with --off taken out; nothing
/// is deleted.
pub fn sidebar(data: &Path, id: &str, args: &[String]) -> io::Result<Value> {
    let change = projects::Change {
        out_of_sidebar: Some(args.iter().any(|a| a == "--off")),
        ..Default::default()
    };
    let project = projects::set(data, id, change)?;
    Ok(json!({"ok": true, "project": project}))
}

//! Remembering and restarting plain preview servers (`brigadier preview <name> -- <cmd>`) that a
//! designer or builder started for a frame's local page. Only commands Brigadier itself started as
//! a preview for that session are ever remembered or run.

use super::live;
use crate::sessions::servers;
use brigadier_core as core;
use brigadier_core::board::Server;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

fn to_server(data: &Path, owner: &str, s: crate::preview::Served) -> Option<Server> {
    if s.session == owner && s.name == live::SERVER {
        return None;
    }
    let cwd = s
        .cwd
        .or_else(|| {
            core::load(data, &s.session)
                .ok()
                .map(|sp| PathBuf::from(sp.cwd))
        })
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default();
    Some(Server {
        session: s.session,
        name: s.name,
        command: s.command,
        cwd,
    })
}

/// Finds the live preview of `me` or its lead `owner` serving `url`'s port.
pub(super) fn remember(data: &Path, owner: &str, me: &str, url: &str) -> Option<Server> {
    to_server(data, owner, crate::preview::serving(data, me, owner, url)?)
}

/// Fallback for older boards without `Frame::server`: matches a preview record still on disk.
pub(super) fn from_record(data: &Path, owner: &str, who: &str, url: &str) -> Option<Server> {
    to_server(
        data,
        owner,
        crate::preview::recorded(data, who, owner, url)?,
    )
}

/// Whether `s` names a preview belonging to `owner` or one of its workers, with a valid name and
/// non-empty command.
pub(super) fn valid(data: &Path, owner: &str, s: &Server) -> bool {
    if core::check_id(&s.session).is_err() {
        return false;
    }
    let belongs = s.session == owner
        || crate::workers::link(data, &s.session).is_some_and(|l| l.parent == owner);
    belongs && crate::preview::valid_name(&s.name) && !s.command.trim().is_empty()
}

/// Starts a remembered plain preview server and returns the origin (`scheme://host[:port]`) where
/// it answers.
pub(super) fn start(data: &Path, owner: &str, frame: &str, s: &Server) -> Result<String, String> {
    if !valid(data, owner, s) {
        return Err("Brigadier can't start this page's server again.".into());
    }
    let home = core::session_dir(data, &s.session);
    if !home.join("session.json").exists() {
        return Err("The session this page ran from is gone.".into());
    }
    let cwd = if s.cwd.is_empty() {
        core::load(data, &s.session)
            .ok()
            .map(|sp| PathBuf::from(sp.cwd))
    } else {
        Some(PathBuf::from(&s.cwd))
    };
    let Some(cwd) = cwd.filter(|d| d.is_dir()) else {
        return Err("The folder this page ran from is gone.".into());
    };
    core::worktree_setup::copied(&cwd, Duration::from_secs(120));
    // It ends with its session, as any preview does: stopping it sooner would delete its data.
    up_preview(&home, frame, &s.name, &s.command, &cwd)
}

fn alt_name(frame: &str) -> String {
    let clean: String = frame
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        .take(33)
        .collect();
    if clean.is_empty() {
        "mockup-page".into()
    } else {
        format!("mockup-{clean}")
    }
}

fn run_preview(
    dir: &Path,
    name: &str,
    command: &str,
    login: &str,
    cwd: &Path,
) -> Result<Value, String> {
    let args = [name.to_string(), "--".into(), command.to_string()];
    crate::preview::hold_in(dir, &args, Some(login), Some(cwd)).map_err(|e| {
        eprintln!("brigadierd: the board's server: {e}");
        "This page's server didn't start.".into()
    })
}

fn up_preview(
    dir: &Path,
    frame: &str,
    name: &str,
    command: &str,
    cwd: &Path,
) -> Result<String, String> {
    let login = core::adapters::setup::login().path;
    let mut used = name.to_string();
    let mut reply = run_preview(dir, &used, command, &login, cwd)?;
    // Don't hijack or stop an unrelated live preview that happens to share this name.
    if reply["state"]
        .as_str()
        .is_some_and(|st| st.starts_with("already running"))
        && reply["command"].as_str() != Some(command)
    {
        used = alt_name(frame);
        reply = run_preview(dir, &used, command, &login, cwd)?;
    }
    let until = Instant::now() + Duration::from_secs(60);
    let mut url = reply["url"].as_str().map(String::from);
    while url.is_none() && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(300));
        let Ok(v) = crate::preview::hold_on(dir, &[used.clone()], None) else {
            break;
        };
        if v["state"] == "not running" {
            return Err("This page's server exited before it answered.".into());
        }
        url = v["url"].as_str().map(String::from);
    }
    let url = url.ok_or("This page's server didn't answer.")?;
    Ok(servers::origin(&url).replacen("://0.0.0.0", "://localhost", 1))
}

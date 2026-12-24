//! Remembering and restarting plain preview servers (`brigadier preview <name> -- <cmd>`) that a
//! designer or builder started for a frame's local page. Only commands Brigadier itself started as
//! a preview for that session are ever remembered or run.

use super::cmd;
use crate::sessions::servers;
use brigadier_core as core;
use brigadier_core::board::{self, Board, Server};
use brigadier_frames::log::now_ms;
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// When Play last had a session's page server up (`wake`).
static WOKEN: Mutex<BTreeMap<String, Instant>> = Mutex::new(BTreeMap::new());
/// How long a server stays up after that.
pub(crate) const AWAKE: Duration = Duration::from_secs(60 * 60);

fn to_server(data: &Path, s: crate::preview::Served) -> Server {
    let cwd = s
        .cwd
        .or_else(|| {
            core::load(data, &s.session)
                .ok()
                .map(|sp| PathBuf::from(sp.cwd))
        })
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default();
    Server {
        session: s.session,
        name: s.name,
        command: s.command,
        cwd,
    }
}

/// Finds the live preview of `me` or its lead `owner` serving `url`'s port.
pub(super) fn remember(data: &Path, owner: &str, me: &str, url: &str) -> Option<Server> {
    Some(to_server(
        data,
        crate::preview::serving(data, me, owner, url)?,
    ))
}

/// Fallback for older boards without `Frame::server`: matches a preview record still on disk.
pub(super) fn from_record(data: &Path, owner: &str, who: &str, url: &str) -> Option<Server> {
    Some(to_server(
        data,
        crate::preview::recorded(data, who, owner, url)?,
    ))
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
    let url = answered(dir, &used, &reply)
        .map_err(|e| format!("This page's server didn't start: {e}."))?;
    Ok(servers::origin(&url).replacen("://0.0.0.0", "://localhost", 1))
}

/// The address of session `dir`'s preview `name`, started with `reply`, once it answers.
pub(super) fn answered(dir: &Path, name: &str, reply: &Value) -> Result<String, String> {
    let until = Instant::now() + Duration::from_secs(60);
    let mut url = reply["url"].as_str().map(String::from);
    while url.is_none() && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(300));
        let Ok(v) = crate::preview::hold_on(dir, &[name.into()], None) else {
            break;
        };
        if v["state"] == "not running" {
            return Err("its server exited before answering".into());
        }
        url = v["url"].as_str().map(String::from);
    }
    url.ok_or_else(|| "it didn't answer within a minute".into())
}

/// Whether Play had session `id`'s page server up lately: its board done, it still isn't ended.
pub(crate) fn woken(id: &str) -> bool {
    let woken = WOKEN.lock().unwrap_or_else(|e| e.into_inner());
    woken.get(id).is_some_and(|at| at.elapsed() < AWAKE)
}

fn mark_woken(id: &str) {
    WOKEN
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(id.into(), Instant::now());
}

/// Moves every frame on `was` to `base` (when the port changed) and advances `at` so live views
/// reload; gives those of older boards the server they're on.
fn moved(dir: &Path, was: &str, base: &str, save: &Server) -> Result<(), String> {
    let at = now_ms();
    board::update(dir, |b| {
        b.each(|b: &mut Board| {
            for f in (b.frames.iter_mut()).filter(|f| servers::origin(&f.url) == was) {
                if base != was {
                    f.url = format!("{base}{}", &f.url[was.len()..]);
                }
                f.server.get_or_insert_with(|| save.clone());
                f.at = at.max(f.at + 1);
            }
        });
        Ok(())
    })?;
    Ok(())
}

/// Why an agent below full access has to start its page's server itself.
const ASLEEP: &str = "This page's server isn't running: start it again with `brigadier preview`.";

/// Whether `wake` starts a server that no longer answers.
#[derive(Clone, Copy, PartialEq)]
pub(super) enum Start {
    /// Only sees whether it answers.
    Never,
    /// For an agent, only with full access: an agent can write that command, and here it would run
    /// past that agent's level.
    WithFull,
    /// The user asked.
    Always,
}

/// A frame's page live again: its server started where it no longer answers, by the command it was
/// started with, and every frame on the old address moved to the new. One start of a server at a
/// time (`preview::hold_in`): a second call finds the first's. Err: why its page can't be had.
pub(super) fn wake(data: &Path, owner: &str, frame: &str, start_it: Start) -> Result<(), String> {
    let dir = core::session_dir(data, owner);
    let b = board::read_on(&dir, |b| b.has(frame)).ok_or(cmd::NONE)?;
    let f = b.frame(frame).ok_or("That frame is gone.")?;
    // A build of an app with no local address shows as its picture.
    if f.url.is_empty() && f.kind == "built" && f.shot.is_some() {
        return Ok(());
    }
    if f.url.is_empty() {
        return Err("This frame has no live page yet.".into());
    }
    // The board's own copy: no server to start.
    if f.url.starts_with("mockup://") {
        return Ok(());
    }
    let role = if f.kind == "built" {
        "builder"
    } else {
        "designer"
    };
    let on: &str = b.on(frame, role).map_or(owner, |a| &a.id);
    let kept = f.server.clone().filter(|s| valid(data, owner, s));
    // First, so what ends a finished worker's servers and frees its folder leaves them.
    mark_woken(on);
    if let Some(s) = &kept {
        mark_woken(&s.session);
    }
    let was = servers::origin(&f.url);
    if servers::answers(was) {
        return Ok(());
    }
    if start_it == Start::Never {
        return Err(ASLEEP.into());
    }
    // Older boards have no `server`: a preview's record still on disk for that port is as good.
    let Some(s) = kept.or_else(|| from_record(data, owner, on, &f.url)) else {
        return Err(
            "Brigadier didn't start this page's server, so it can't start it again.".into(),
        );
    };
    if start_it == Start::WithFull
        && !core::load(data, &s.session).is_ok_and(|s| s.level.as_deref() == Some("full"))
    {
        return Err(ASLEEP.into());
    }
    mark_woken(&s.session);
    let base = start(data, owner, frame, &s)?;
    moved(&dir, was, &base, &s)
}

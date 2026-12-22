//! The lead's board: start it, another round of directions, and a direction more or less.

use super::cmd::Args;
use super::{designers, kept, live};
use brigadier_core::board::{self, Board, Frame};
use brigadier_core::{self as core};
use brigadier_frames::log::now_ms;
use std::path::Path;
use std::time::{Duration, Instant};

const NAME_MAX: usize = 60;

/// A direction's name and why, from "<name>|<why>".
fn direction(raw: &str) -> Result<(String, Option<String>), String> {
    let (name, why) = raw
        .split_once('|')
        .map_or((raw.trim(), ""), |(n, w)| (n.trim(), w.trim()));
    if name.is_empty() || name.chars().count() > NAME_MAX {
        return Err(format!(
            "Invalid direction {raw:?}. Use \"<name>|<why>\", the name 60 characters or fewer."
        ));
    }
    Ok((name.into(), (!why.is_empty()).then(|| why.into())))
}

/// Every `--direction`: a round's.
fn directions(a: &Args) -> Result<Vec<(String, Option<String>)>, String> {
    a.all("--direction").into_iter().map(direction).collect()
}

/// `--level`, when given.
fn level(a: &Args) -> Result<Option<u8>, String> {
    let parsed = |l: &str| l.trim().parse::<u8>().ok().filter(|l| *l <= 2);
    (a.value("--level"))
        .map(|l| parsed(l).ok_or_else(|| "--level is 0, 1 or 2.".into()))
        .transpose()
}

/// Whether `name` is a feature's title, in any case, or its number.
fn called(b: &Board, name: &str) -> bool {
    b.title.to_lowercase() == name.to_lowercase() || name.parse() == Ok(b.id)
}

/// The number of `--feature`'s feature; None without it.
pub(super) fn feature(b: &Board, a: &Args) -> Result<Option<u32>, String> {
    let Some(name) = a.value("--feature").map(str::trim) else {
        return Ok(None);
    };
    let found = b.all().find(|b| called(b, name)).ok_or_else(|| {
        let titles: Vec<String> = b.all().map(|b| format!("\"{}\"", b.title)).collect();
        format!(
            "No feature \"{name}\". This chat has {}.",
            titles.join(", ")
        )
    })?;
    Ok(Some(found.id))
}

/// Puts `--feature`'s feature on top, which makes it the one worked on: as it is without it.
/// Directions are drawn in any phase; a build under way goes on.
fn open(b: &mut Board, a: &Args) -> Result<(), String> {
    if let Some(id) = feature(b, a)? {
        b.bring(|b| b.id == id);
    }
    if b.phase == "designed" {
        b.phase = "designing".into();
    }
    Ok(())
}

/// The lead's `stop`: every feature's agents, or `--feature`'s alone.
pub(super) fn halt(data: &Path, owner: &str, a: &Args) -> Result<String, String> {
    let b = board::read(&core::session_dir(data, owner)).ok_or(super::cmd::NONE)?;
    let ask = match feature(&b, a)? {
        Some(id) => serde_json::json!({"feature": id}),
        None => serde_json::json!({"all": true}),
    };
    super::ask::run(data, owner, "stop", &ask).map_err(|e| e.to_string())?;
    Ok("Stopped the board's agents.".into())
}

/// Reuses an unclaimed pending frame (from `ideas`) in place, if one is waiting on `b`; never one
/// in `taken`, already given to another direction of this round.
fn claim_pending(
    b: &mut Board,
    taken: &[String],
    name: &str,
    why: Option<String>,
    level: Option<u8>,
    brief: Option<String>,
    at: u64,
) -> Option<String> {
    let id = b
        .frames
        .iter()
        .find(|f| {
            f.kind == "direction"
                && f.state == "drawing"
                && f.url.is_empty()
                && b.on(&f.id, "designer").is_none()
                && !taken.contains(&f.id)
        })
        .map(|f| f.id.clone())?;
    if let Some(f) = b.frame_mut(&id) {
        (f.name, f.why, f.at) = (name.into(), why, at);
        if let Some(l) = level {
            f.level = l;
        }
        if brief.is_some() {
            f.brief = brief;
        }
    }
    Some(id)
}

/// Closes any open `mockups` tab targeting `feature_id` (or legacy targetless tab when `all_empty`).
fn close_feature_tabs(data: &Path, owner: &str, ids: &[u32], all_empty: bool) {
    if ids.is_empty() && !all_empty {
        return;
    }
    let targets: Vec<String> = ids.iter().map(u32::to_string).collect();
    let open = crate::tabs::run(data, &["tabs".into(), owner.into()]).unwrap_or_default();
    for t in (open["tabs"].as_array().into_iter().flatten()).filter(|t| t["kind"] == "mockups") {
        let matches = match t["target"].as_str() {
            Some(target) => targets.iter().any(|id| id == target),
            None => all_empty,
        };
        if matches && let Some(tid) = t["id"].as_str() {
            let _ = crate::tabs::run(data, &["tabs", owner, "close", tid].map(String::from));
        }
    }
    let _ = crate::pins::drop_where(data, |pin| {
        matches!(pin, crate::pins::Pin::Tab { owner: o, tab_kind, target, .. }
        if o == owner && tab_kind == "mockups" && match target.as_deref() {
            Some(t) => targets.iter().any(|id| id == t),
            None => all_empty,
        })
    });
}

/// Starts each new frame's designer: a line on each, for the lead.
fn begin(data: &Path, owner: &str, frames: &[String]) -> Result<String, String> {
    let dir = core::session_dir(data, owner);
    let mut lines = Vec::new();
    for fid in frames {
        let b = board::read_on(&dir, |b| b.has(fid)).ok_or(super::cmd::NONE)?;
        let name = b.frame(fid).map_or("", |f| &f.name);
        match designers::start(data, owner, &b, fid, None) {
            Ok(wid) => lines.push(format!("- {fid} · {name}: designer {wid}")),
            Err(e) => {
                designers::unstarted(data, owner, fid, &e);
                lines.push(format!("- {fid} · {name}: its designer didn't start: {e}"));
            }
        }
    }
    Ok(lines.join("\n"))
}

/// The lead's `round ["<brief>"] --direction "<name>|<why>"…`: new directions under the rounds
/// before, which stay as they are.
pub(super) fn round(
    data: &Path,
    owner: &str,
    brief: Option<&str>,
    a: &Args,
) -> Result<String, String> {
    let brief = brief.map(str::trim).filter(|b| !b.is_empty());
    let (directions, level) = (directions(a)?, level(a)?);
    if directions.is_empty() {
        return Err("Name at least one direction: `brigadier mockup round [\"<brief>\"] --direction \"<name>|<why>\"… [--level 0|1|2] [--feature \"<title>\"]`.".into());
    }
    let (b, (next, frames)) = board::update(&core::session_dir(data, owner), |b| {
        open(b, a)?;
        let (next, at) = (b.round() + 1, now_ms());
        b.level = level.unwrap_or(b.level);
        let mut frames = Vec::new();
        for (name, why) in directions {
            let id = if let Some(claimed) = claim_pending(
                b,
                &frames,
                &name,
                why.clone(),
                level,
                brief.map(String::from),
                at,
            ) {
                claimed
            } else {
                let id = b.add_in(next, &name, why, at);
                if let Some(f) = b.frame_mut(&id) {
                    f.brief = brief.map(String::from);
                }
                id
            };
            frames.push(id);
        }
        Ok((next, frames))
    })?;
    live::open(data, owner, &frames);
    Ok(format!(
        "Round {next} of \"{}\" is being drawn under the earlier ones, which stay as they are:\n{}\nEnd your turn.",
        b.title,
        begin(data, owner, &frames)?
    ))
}

/// The lead's `add "<name>|<why>" ["<brief>"]`: one more direction in the newest round, with its
/// own designer. The brief and `--level` are that frame's alone.
pub(super) fn add(
    data: &Path,
    owner: &str,
    raw: Option<&str>,
    brief: Option<&str>,
    a: &Args,
) -> Result<String, String> {
    let (name, why) = direction(raw.ok_or(
        "Name it: `brigadier mockup add \"<name>|<why>\" [\"<brief>\"] [--level 0|1|2] [--feature \"<title>\"]`.",
    )?)?;
    let brief = brief.map(str::trim).filter(|b| !b.is_empty());
    let level = level(a)?;
    let dir = core::session_dir(data, owner);
    let (b, frame) = board::update(&dir, |b| {
        open(b, a)?;
        let at = now_ms();
        if let Some(id) = claim_pending(
            b,
            &[],
            &name,
            why.clone(),
            level,
            brief.map(String::from),
            at,
        ) {
            return Ok(id);
        }
        let id = b.add_direction(&name, why, at);
        if let Some(f) = b.frame_mut(&id) {
            f.level = level.unwrap_or(f.level);
            f.brief = brief.map(String::from).or(f.brief.take());
        }
        Ok(id)
    })?;
    live::open(data, owner, std::slice::from_ref(&frame));
    if let Err(e) = designers::start(data, owner, &b, &frame, None) {
        designers::unstarted(data, owner, &frame, &e);
        return Err(format!("{frame} · {name}: its designer didn't start: {e}"));
    }
    Ok(format!(
        "{frame} · {name} is being drawn for \"{}\".",
        b.title
    ))
}

/// The lead's `drop <frame>…` or `drop stopped`: those directions, or every one of the feature's
/// stopped or failed, leave the board with their agents, comments and pages. All of them, or none.
/// A feature left with none leaves too, unless it's the only one.
pub(super) fn drop_frames(
    data: &Path,
    owner: &str,
    named: &[&str],
    a: &Args,
) -> Result<String, String> {
    if named.is_empty() {
        return Err("Name the frames: `brigadier mockup drop <frame> [<frame>…]`, or `brigadier mockup drop stopped` for every direction stopped or failed.".into());
    }
    let dir = core::session_dir(data, owner);
    let (_, (dropped, gone, empty_features, all_empty)) = board::update(&dir, |b| {
        let picked: Vec<&String> = b.all().filter_map(|b| b.picked.as_ref()).collect();
        let open = |f: &Frame| f.kind == "direction" && !picked.contains(&&f.id);
        let dropped: Vec<Frame> = if named == ["stopped"] {
            let id = feature(b, a)?.unwrap_or(b.id);
            (b.all().filter(|b| b.id == id).flat_map(|b| &b.frames))
                .filter(|f| open(f) && matches!(f.state.as_str(), "stopped" | "failed"))
                .cloned()
                .collect()
        } else {
            let ids = (named.iter())
                .map(|n| super::cmd::frame_id(b, n))
                .collect::<Result<Vec<_>, _>>()?;
            (b.all().flat_map(|b| &b.frames))
                .filter(|f| ids.contains(&f.id))
                .cloned()
                .collect()
        };
        if dropped.is_empty() {
            return Err("No direction is stopped or failed: nothing was dropped.".into());
        }
        if let Some(f) = dropped.iter().find(|f| !open(f)) {
            return Err(format!(
                "Only a direction that isn't picked is dropped, and {} · {} isn't one: nothing was dropped.",
                f.id, f.name
            ));
        }
        let on = |frame: &str| dropped.iter().any(|f| f.id == frame);
        let mut gone = Vec::new();
        let mut empty_features = Vec::new();
        b.each(|b| {
            let ids: Vec<String> = (b.frames.iter())
                .filter(|f| on(&f.id))
                .map(|f| f.id.clone())
                .collect();
            if ids.is_empty() {
                return;
            }
            gone.extend((b.agents.iter().filter(|a| on(&a.frame))).map(|a| a.id.clone()));
            for id in &ids {
                b.remove_frame(id);
            }
            super::designed(b);
            if b.frames.is_empty() && b.id > 0 {
                empty_features.push(b.id);
            }
        });
        if b.frames.is_empty() {
            b.bring(|b| !b.frames.is_empty());
        }
        b.more.retain(|b| !b.frames.is_empty());
        let all_empty = b.frames.is_empty();
        Ok((dropped, gone, empty_features, all_empty))
    })?;
    stopped(data, owner, &gone);
    kept::forget(&dir, &dropped);
    close_feature_tabs(data, owner, &empty_features, all_empty);
    let names: Vec<String> = (dropped.iter())
        .map(|f| format!("{} · {}", f.id, f.name))
        .collect();
    Ok(format!("Dropped {} from the board.", names.join(", ")))
}

/// Stops the board's agents `live` and waits till their turns have ended: new frames may take their
/// frames' ids, and so their folders.
fn stopped(data: &Path, owner: &str, live: &[String]) {
    super::stop::stop(data, owner, live, Vec::new());
    let until = Instant::now() + Duration::from_secs(20);
    while live.iter().any(|w| super::stop::stopping(w)) && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(50));
    }
}

pub(super) fn start(
    data: &Path,
    owner: &str,
    brief: Option<&str>,
    a: &Args,
) -> Result<String, String> {
    let brief = brief.map(str::trim).filter(|b| !b.is_empty()).ok_or("Pass the brief: `brigadier mockup start \"<brief>\" --title \"<screen>\" --direction \"<name>|<why>\"…`.")?;
    let title = a
        .value("--title")
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .ok_or("Pass --title \"<screen>\": what the board is for.")?;
    if title.chars().count() > NAME_MAX {
        return Err("--title is 60 characters or fewer.".into());
    }
    let level = level(a)?.unwrap_or(0);
    let mut directions = directions(a)?;
    if directions.is_empty() {
        directions.push((title.into(), None));
    }
    let dir = core::session_dir(data, owner);
    let old = board::read(&dir);
    let same = |b: &&Board| called(b, title);
    let replaced = match &old {
        // `--feature`'s, else the one of this title, else the one worked on.
        Some(b) if a.has("--replace") => {
            let id = feature(b, a)?.or_else(|| b.all().find(same).map(|b| b.id));
            b.all().find(|b| b.id == id.unwrap_or(b.id))
        }
        Some(b) if b.all().any(|b| same(&b)) => {
            return Err(format!(
                "\"{title}\" is on the Mockups board already: draw on it. `brigadier mockup round --feature \"{title}\" --direction \"<name>|<why>\"…` draws new directions and keeps every frame, `brigadier mockup add \"<name>|<why>\"` one more, and `brigadier mockup tell <frame> \"<words>\"` changes one that's there. A different screen or request starts under its own title. `--replace` is only for when the user explicitly asked to discard this feature's directions and start over."
            ));
        }
        _ => None,
    };
    if let Some(b) = replaced {
        let live: Vec<String> = (b.agents.iter())
            .filter(|a| matches!(a.state.as_str(), "working" | "waiting"))
            .map(|a| a.id.clone())
            .collect();
        stopped(data, owner, &live);
    }
    let at = now_ms();
    let mut frames = Vec::new();
    let b = board::start(&dir, |old| {
        let mut b = super::ask::new_board(owner, title, brief, level, at);
        if let Some(mut old) = old {
            b.id = old.all().map(|b| b.id).max().unwrap_or(0) + 1;
            b.more = std::mem::take(&mut old.more);
            b.more.insert(0, old);
            b.more.retain(|b| Some(b.id) != replaced.map(|r| r.id));
        }
        frames = (directions.into_iter())
            .map(|(name, why)| b.add_direction(&name, why, at))
            .collect();
        Ok(b)
    })?;
    if let Some(r) = replaced {
        kept::forget(&dir, &r.frames);
        if r.id > 0 && r.id != b.id {
            close_feature_tabs(data, owner, &[r.id], false);
        }
    }
    // First area opens in front; additional areas open behind.
    let tab = format!("t-{}", crate::control::new_cid());
    let target = b.id.to_string();
    let mut tab_args: Vec<String> = ["tabs", owner, "open", &tab, "mockups", &target]
        .map(String::from)
        .into();
    if !b.more.is_empty() {
        tab_args.push("--behind".into());
    }
    let _ = crate::tabs::run(data, &tab_args);
    super::card(data, owner, b.id);
    crate::queue::wake::now();
    live::open(data, owner, &frames);
    let beside = match b.more.len() {
        0 => "",
        _ => ", in a new tab behind the current one",
    };
    Ok(format!(
        "Started \"{title}\" in its Mockups tab{beside}:\n{}\nYou'll hear a one-line notice when each drawing is ready or fails — end your turn without waiting or polling.",
        begin(data, owner, &frames)?
    ))
}

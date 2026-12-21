//! The lead's board: start it, another round of directions, and a direction more or less.

use super::cmd::Args;
use super::{designers, live};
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

/// Directions are drawn till the review is finished; a build or review under way goes on.
fn open(b: &mut Board) -> Result<(), String> {
    match b.phase.as_str() {
        "shipped" => return Err("The review is finished: the board is closed.".into()),
        "designed" => b.phase = "designing".into(),
        _ => {}
    }
    Ok(())
}

/// Starts each new frame's designer: a line on each, for the lead.
fn begin(data: &Path, owner: &str, frames: &[String]) -> Result<String, String> {
    let dir = core::session_dir(data, owner);
    let mut lines = Vec::new();
    for fid in frames {
        let b = board::read(&dir).ok_or(super::cmd::NONE)?;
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
        return Err("Name at least one direction: `brigadier mockup round [\"<brief>\"] --direction \"<name>|<why>\"… [--level 0|1|2]`.".into());
    }
    let (_, (next, frames)) = board::update(&core::session_dir(data, owner), |b| {
        open(b)?;
        let (next, at) = (b.round() + 1, now_ms());
        b.level = level.unwrap_or(b.level);
        let mut frames = Vec::new();
        for (name, why) in directions {
            let id = b.add_in(next, &name, why, at);
            if let Some(f) = b.frame_mut(&id) {
                f.brief = brief.map(String::from);
            }
            frames.push(id);
        }
        Ok((next, frames))
    })?;
    live::open(data, owner);
    Ok(format!(
        "Round {next} is being drawn under the earlier ones, which stay as they are:\n{}\nEnd your turn.",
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
        "Name it: `brigadier mockup add \"<name>|<why>\" [\"<brief>\"] [--level 0|1|2]`.",
    )?)?;
    let brief = brief.map(str::trim).filter(|b| !b.is_empty());
    let level = level(a)?;
    let dir = core::session_dir(data, owner);
    let (b, frame) = board::update(&dir, |b| {
        open(b)?;
        let id = b.add_direction(&name, why, now_ms());
        if let Some(f) = b.frame_mut(&id) {
            f.level = level.unwrap_or(f.level);
            f.brief = brief.map(String::from).or(f.brief.take());
        }
        Ok(id)
    })?;
    live::open(data, owner);
    if let Err(e) = designers::start(data, owner, &b, &frame, None) {
        designers::unstarted(data, owner, &frame, &e);
        return Err(format!("{frame} · {name}: its designer didn't start: {e}"));
    }
    Ok(format!("{frame} · {name} is being drawn on the board."))
}

/// The lead's `drop <frame>…` or `drop stopped`: those directions, or every one stopped or failed,
/// leave the board with their agents, comments and pages. All of them, or none.
pub(super) fn drop_frames(data: &Path, owner: &str, named: &[&str]) -> Result<String, String> {
    if named.is_empty() {
        return Err("Name the frames: `brigadier mockup drop <frame> [<frame>…]`, or `brigadier mockup drop stopped` for every direction stopped or failed.".into());
    }
    let dir = core::session_dir(data, owner);
    let (_, (dropped, gone)) = board::update(&dir, |b| {
        let open = |f: &Frame| f.kind == "direction" && b.picked.as_ref() != Some(&f.id);
        let dropped: Vec<Frame> = if named == ["stopped"] {
            (b.frames.iter())
                .filter(|f| open(f) && matches!(f.state.as_str(), "stopped" | "failed"))
                .cloned()
                .collect()
        } else {
            let ids = (named.iter())
                .map(|n| super::cmd::frame_id(b, n))
                .collect::<Result<Vec<_>, _>>()?;
            (b.frames.iter())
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
        let gone: Vec<String> = (b.agents.iter())
            .filter(|a| on(&a.frame))
            .map(|a| a.id.clone())
            .collect();
        b.frames.retain(|f| !on(&f.id));
        b.agents.retain(|a| !on(&a.frame));
        b.pins.retain(|p| !on(&p.frame));
        super::designed(b);
        Ok((dropped, gone))
    })?;
    stopped(data, owner, &gone);
    for f in &dropped {
        super::kept::forget(&dir, Some(&f.id));
        // A new direction may take its id, and so its folder: it starts with none of its files.
        let page = f.path.as_deref().and_then(|p| Path::new(p).parent());
        if let Some(page) = page.filter(|p| p.ends_with(&f.id)) {
            let _ = std::fs::remove_dir_all(page);
        }
    }
    let names: Vec<String> = (dropped.iter())
        .map(|f| format!("{} · {}", f.id, f.name))
        .collect();
    Ok(format!("Dropped {} from the board.", names.join(", ")))
}

/// Stops the board's agents `live` and waits till their turns have ended: new frames may take their
/// frames' ids, and so their folders.
fn stopped(data: &Path, owner: &str, live: &[String]) {
    super::talk::stop(data, owner, live, Vec::new());
    let until = Instant::now() + Duration::from_secs(20);
    while live.iter().any(|w| super::talk::stopping(w)) && Instant::now() < until {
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
    if let Some(existing) = board::read(&dir).filter(|b| b.phase != "shipped") {
        if !a.has("--replace") {
            let n = existing.frames.len();
            return Err(format!(
                "This chat already has a Mockups board, with {n} frame{}: draw on it. `brigadier mockup round --direction \"<name>|<why>\"…` draws new directions and keeps every frame, `brigadier mockup add \"<name>|<why>\"` one more, and `brigadier mockup tell <frame> \"<words>\"` changes one that's there. `--replace` is only for when the user explicitly asked to discard the whole board and start over.",
                if n == 1 { "" } else { "s" }
            ));
        }
        let live: Vec<String> = (existing.agents.iter())
            .filter(|a| matches!(a.state.as_str(), "working" | "waiting"))
            .map(|a| a.id.clone())
            .collect();
        stopped(data, owner, &live);
    }
    let at = now_ms();
    let mut b = super::ask::new_board(owner, title, brief, level, at);
    let frames: Vec<String> = (directions.into_iter())
        .map(|(name, why)| b.add_direction(&name, why, at))
        .collect();
    super::kept::forget(&dir, None);
    board::start(&dir, &b)?;
    // Behind the chat, from the first second.
    let tab = format!("t-{}", crate::control::new_cid());
    let _ = crate::tabs::run(
        data,
        &["tabs", owner, "open", &tab, "mockups", "--behind"].map(String::from),
    );
    super::card(data, owner, "live");
    live::open(data, owner);
    Ok(format!(
        "Started the Mockups board \"{title}\" in its own Mockups tab, which the user sees open:\n{}\nThe designers are the board's, not your workers: you aren't woken for what they say. To see a page on the board, `brigadier mockup look <frame>`; never `brigadier browser` or `brigadier show`, which open tabs in front of the user. The user talks to you on the board too: `brigadier help mockup` says what to do with each ask. When the user picks a direction to build, you get the build as their message. If they change their mind to another, `brigadier mockup build <frame>` and start the builder it names; never build it yourself. End your turn.",
        begin(data, owner, &frames)?
    ))
}

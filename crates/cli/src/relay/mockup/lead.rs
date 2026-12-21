//! The lead's board: start it, another round of directions, and a direction more or less.

use super::cmd::Args;
use super::{designers, live};
use brigadier_core::board::{self, Board};
use brigadier_core::{self as core};
use brigadier_frames::log::now_ms;
use std::path::Path;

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

/// Every `--direction`, at most 4: a round's.
fn directions(a: &Args) -> Result<Vec<(String, Option<String>)>, String> {
    let all = a.all("--direction");
    if all.len() > 4 {
        return Err("At most 4 directions.".into());
    }
    all.into_iter().map(direction).collect()
}

/// `--level`, when given.
fn level(a: &Args) -> Result<Option<u8>, String> {
    let parsed = |l: &str| l.trim().parse::<u8>().ok().filter(|l| *l <= 2);
    (a.value("--level"))
        .map(|l| parsed(l).ok_or_else(|| "--level is 0, 1 or 2.".into()))
        .transpose()
}

/// Directions are drawn till one is picked.
fn unpicked(b: &Board) -> Result<(), String> {
    if !matches!(b.phase.as_str(), "designing" | "designed") {
        return Err("A direction is already picked on this board.".into());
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

/// The lead's `round ["<brief>"] --direction "<name>|<why>"…`: new directions in a row under the
/// rounds before, which stay as they are.
pub(super) fn round(
    data: &Path,
    owner: &str,
    brief: Option<&str>,
    a: &Args,
) -> Result<String, String> {
    let brief = brief.map(str::trim).filter(|b| !b.is_empty());
    let (directions, level) = (directions(a)?, level(a)?);
    if directions.is_empty() {
        return Err("Name 1 to 4 directions: `brigadier mockup round [\"<brief>\"] --direction \"<name>|<why>\"… [--level 0|1|2]`.".into());
    }
    let (_, (next, frames)) = board::update(&core::session_dir(data, owner), |b| {
        unpicked(b)?;
        let (next, at) = (b.round() + 1, now_ms());
        b.level = level.unwrap_or(b.level);
        b.phase = "designing".into();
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
        "Round {next} is being drawn in a row under the earlier ones, which stay as they are:\n{}\nEnd your turn.",
        begin(data, owner, &frames)?
    ))
}

/// The lead's `add "<name>|<why>"`: one more direction, beside the newest round's, with its own
/// designer. `--level` is that frame's alone.
pub(super) fn add(data: &Path, owner: &str, raw: Option<&str>, a: &Args) -> Result<String, String> {
    let (name, why) =
        direction(raw.ok_or("Name it: `brigadier mockup add \"<name>|<why>\" [--level 0|1|2]`.")?)?;
    let level = level(a)?;
    let dir = core::session_dir(data, owner);
    let (b, frame) = board::update(&dir, |b| {
        unpicked(b)?;
        let round = b.round();
        let dirs = (b.frames.iter()).filter(|f| f.kind == "direction" && f.round.max(1) == round);
        if dirs.count() >= 4 {
            return Err(
                "This round has 4 directions already: draw a new one under it, `brigadier mockup round --direction \"<name>|<why>\"`, or drop one first, `brigadier mockup drop <frame>`.".into(),
            );
        }
        b.phase = "designing".into();
        let id = b.add_direction(&name, why, now_ms());
        if let (Some(level), Some(f)) = (level, b.frame_mut(&id)) {
            f.level = level;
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

/// The lead's `drop <frame>`: the direction, its designer and its comments leave the board.
pub(super) fn drop_frame(data: &Path, owner: &str, frame: Option<&str>) -> Result<String, String> {
    let frame = frame.ok_or("Name the frame: `brigadier mockup drop <frame>`.")?;
    let dir = core::session_dir(data, owner);
    let (_, (name, gone)) = board::update(&dir, |b| {
        let f = (b.frame(frame)).ok_or("No such frame: `brigadier mockup list` has them.")?;
        if f.kind != "direction" || b.picked.as_deref() == Some(frame) {
            return Err("Only a direction that isn't picked is dropped.".into());
        }
        let name = f.name.clone();
        let gone: Vec<String> = (b.agents.iter())
            .filter(|a| a.frame == frame)
            .map(|a| a.id.clone())
            .collect();
        b.frames.retain(|f| f.id != frame);
        b.agents.retain(|a| a.frame != frame);
        b.pins.retain(|p| p.frame != frame);
        super::designed(b);
        Ok((name, gone))
    })?;
    super::talk::stop(data, owner, &gone, Vec::new());
    super::kept::forget(&dir, Some(frame));
    Ok(format!("Dropped {frame} · {name} from the board."))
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
    if board::read(&dir).is_some_and(|b| {
        b.agents
            .iter()
            .any(|a| matches!(a.state.as_str(), "working" | "waiting"))
            && b.phase != "shipped"
    }) {
        return Err("A Mockups board is running in this chat. For more directions on it, `brigadier mockup round`. For another screen, `brigadier mockup stop`, then start again.".into());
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

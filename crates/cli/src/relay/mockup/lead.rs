//! The lead's board: start it, and a direction more or less.

use super::cmd::Args;
use super::{designers, live};
use brigadier_core::board;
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

/// The lead's `add "<name>|<why>"`: one more direction, beside the others, with its own designer.
pub(super) fn add(data: &Path, owner: &str, raw: Option<&str>) -> Result<String, String> {
    let (name, why) = direction(raw.ok_or("Name it: `brigadier mockup add \"<name>|<why>\"`.")?)?;
    let dir = core::session_dir(data, owner);
    let (b, frame) = board::update(&dir, |b| {
        if !matches!(b.phase.as_str(), "designing" | "designed") {
            return Err("A direction is already picked on this board.".into());
        }
        let round = b.round();
        let dirs = (b.frames.iter()).filter(|f| f.kind == "direction" && f.round.max(1) == round);
        if dirs.count() >= 4 {
            return Err(
                "At most 4 directions: drop one first, `brigadier mockup drop <frame>`.".into(),
            );
        }
        b.phase = "designing".into();
        Ok(b.add_direction(&name, why, now_ms()))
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
    let level = match a.value("--level") {
        None => 0,
        Some(l) => l
            .trim()
            .parse::<u8>()
            .ok()
            .filter(|l| *l <= 2)
            .ok_or("--level is 0, 1 or 2.")?,
    };
    let mut directions: Vec<(String, Option<String>)> = Vec::new();
    for raw in a.all("--direction") {
        directions.push(direction(raw)?);
    }
    if directions.is_empty() {
        directions.push((title.into(), None));
    }
    if directions.len() > 4 {
        return Err("At most 4 directions.".into());
    }
    let dir = core::session_dir(data, owner);
    if board::read(&dir).is_some_and(|b| {
        b.agents
            .iter()
            .any(|a| matches!(a.state.as_str(), "working" | "idle" | "waiting"))
            && b.phase != "shipped"
    }) {
        return Err("A Mockups board is running in this chat: `brigadier mockup stop` stops its agents, then start again.".into());
    }
    let at = now_ms();
    let mut b = super::ask::new_board(owner, title, brief, level, at);
    let frames: Vec<String> = (directions.iter())
        .map(|(name, why)| b.add_direction(name, why.clone(), at))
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
    let mut lines = Vec::new();
    for (fid, (name, _)) in frames.iter().zip(&directions) {
        b = board::read(&dir).unwrap_or(b);
        match designers::start(data, owner, &b, fid, None) {
            Ok(wid) => lines.push(format!("- {fid} · {name}: designer {wid}")),
            Err(e) => {
                designers::unstarted(data, owner, fid, &e);
                lines.push(format!("- {fid} · {name}: its designer didn't start: {e}"));
            }
        }
    }
    Ok(format!(
        "Started the Mockups board \"{title}\" in its own Mockups tab, which the user sees open:\n{}\nThe designers are the board's, not your workers: you aren't woken for what they say. To see a page on the board, `brigadier mockup look <frame>`; never `brigadier browser` or `brigadier show`, which open tabs in front of the user. The user talks to you on the board too: `brigadier help mockup` says what to do with each ask. When the user picks a direction to build, you get the build as their message. If they change their mind to another, `brigadier mockup build <frame>` and start the builder it names; never build it yourself. End your turn.",
        lines.join("\n")
    ))
}

//! The board's designers: one worker per direction, started by Rust for the lead, flagged `board`
//! so they're the board's, not the lead's team: no rows in its chat, results that never wake it.

use super::words;
use crate::workers;
use brigadier_core::board::{self, Board, Part};
use brigadier_core::{self as core};
use brigadier_frames::log::now_ms;
use std::path::Path;

/// Starts the designer of direction `frame`, and puts it on the board. Err: why it didn't start.
pub(super) fn start(data: &Path, owner: &str, b: &Board, frame: &str) -> Result<String, String> {
    let f = b.frame(frame).ok_or("That frame is gone.")?;
    // With the board's own server it draws in the lead's tree: no worktree, no server to wait on.
    let shared = super::live::shared(data, owner);
    let folder =
        (shared.as_ref()).map(|s| super::live::folder(s, frame).to_string_lossy().into_owned());
    let brief = words::designer(
        &b.title,
        &b.brief,
        (&f.name, f.why.as_deref()),
        f.level,
        frame,
        folder.as_deref(),
        (f.w, f.h),
    );
    let title = format!("Design {}", f.name);
    let flags = |k: &str| match k {
        "--title" => Some(title.clone()),
        // A design needs a strong model: the Write code job.
        "--job" => Some("Write code".into()),
        "board" => Some("designer".into()),
        "here" => folder.as_ref().map(|_| "1".into()),
        _ => None,
    };
    let reply = workers::ours(data, owner, &brief, &flags);
    let Some(wid) = reply["id"].as_str().filter(|_| reply["ok"] == true) else {
        return Err(reply["error"]
            .as_str()
            .unwrap_or("no reason given")
            .to_string());
    };
    let model = reply["model"]
        .as_str()
        .or(reply["agent"].as_str())
        .unwrap_or("")
        .to_string();
    let dir = core::session_dir(data, owner);
    let name = f.name.clone();
    board::update(&dir, |b| {
        b.add_agent(wid, "designer", frame, &name, &model);
        Ok(())
    })?;
    Ok(wid.to_string())
}

/// A direction drawn again from its brief by a new designer, its last one gone.
pub(super) fn retry(data: &Path, owner: &str, b: &Board, frame: &str) {
    if let Err(e) = start(data, owner, b, frame) {
        let dir = core::session_dir(data, owner);
        let _ = board::update(&dir, |b| {
            if let Some(f) = b.frame_mut(frame) {
                (f.state, f.step) = ("failed".into(), Some(format!("Didn't start: {e}")));
            }
            Ok(())
        });
    }
}

/// A board agent's turn ended: its state and line, its frame's if it never drew, and its last
/// words into the board's chat.
pub(crate) fn ended(data: &Path, parent: &str, wid: &str, how: &str, last: Option<&str>) {
    let dir = core::session_dir(data, parent);
    if board::read(&dir).is_none_or(|b| b.agent(wid).is_none()) {
        return;
    }
    let _ = board::update(&dir, |b| {
        let Some(a) = b.agent_mut(wid) else {
            return Ok(());
        };
        let (state, line) = match how {
            "finished" => ("idle", None),
            "stopped" => ("stopped", Some("Stopped")),
            _ => ("failed", Some("Failed")),
        };
        if a.state != "stopped" {
            a.state = state.into();
        }
        if let Some(line) = line {
            a.line = line.into();
        }
        let (role, frame) = (a.role.clone(), a.frame.clone());
        if role == "designer"
            && let Some(f) = b.frame_mut(&frame).filter(|f| f.state == "drawing")
        {
            f.state = if how == "stopped" {
                "stopped"
            } else if how != "finished" || f.url.is_empty() {
                "failed"
            } else {
                "ready"
            }
            .into();
            f.step = None;
        }
        let said = last.map(str::trim).filter(|l| !l.is_empty());
        if let Some(said) = said {
            let mut said = said.to_string();
            if said.len() > 600 {
                said.truncate(said.floor_char_boundary(600));
                said += "…";
            }
            b.say(wid, vec![Part::Words(said)], now_ms());
        }
        if role == "reviewer" && b.phase == "reviewing" {
            super::build::reviewed(b);
        }
        super::designed(b);
        Ok(())
    });
}

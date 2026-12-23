//! What the board says to its agents, and how: the user's words steered into the turn that runs, as
//! the user's own message to that worker, off the caller's thread.

use crate::workers;
use brigadier_core::board::{self, Board, Frame};
use brigadier_core::{self as core};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// How a designer ends every change.
const CHECKED: &str = "Then run `brigadier mockup done` to check and save it.";

/// Whether an agent can still hear: working, between turns or held at its limit.
pub(super) fn live(state: &str) -> bool {
    matches!(state, "working" | "idle" | "waiting")
}

/// The live agent drawing or building frame `frame`.
pub(super) fn live_on(b: &Board, frame: &str) -> Option<String> {
    (b.agents.iter().rev())
        .find(|a| a.frame == frame && live(&a.state))
        .map(|a| a.id.clone())
}

/// The live designers.
pub(super) fn designers(b: &Board) -> Vec<String> {
    (b.agents.iter())
        .filter(|a| a.role == "designer" && live(&a.state))
        .map(|a| a.id.clone())
        .collect()
}

/// Direction `frame` drawn again for a change: its frame drawing from now, till `done`, which wants
/// it looked at again, or its designer's turn ends. False: not a direction.
pub(super) fn redraw(b: &mut Board, frame: &str) -> bool {
    let Some(f) = (b.frame_mut(frame)).filter(|f| f.kind == "direction") else {
        return false;
    };
    if f.state != "drawing" {
        (f.state, f.step) = ("drawing".into(), None);
    }
    f.looked_at = None;
    // A build under way goes on.
    if b.phase == "designed" {
        b.phase = "designing".into();
    }
    true
}

/// Whether a change to `frame` now draws a new version of it, which the thread shows where it was
/// asked; one already being drawn takes the change in.
pub(super) fn renews(b: &Board, frame: &str) -> bool {
    b.frame(frame)
        .is_some_and(|f| f.kind == "direction" && f.good && f.state != "drawing")
}

/// The lead's `tell <frame|drawing|latest|all> "<words>"`: to that frame's live agent, to those of
/// the feature's directions being drawn now or of its newest round, or to its every live designer.
/// A direction whose designer is gone gets a new one with it, but for `drawing` and `all`.
pub(super) fn tell(
    data: &Path,
    owner: &str,
    to: &str,
    words: &str,
    a: &super::cmd::Args,
) -> Result<String, String> {
    let dir = core::session_dir(data, owner);
    let words =
        format!("From the lead, for the user: {words}\n(Update your page for this now. {CHECKED})");
    let change = |b: &mut Board, to: &str| {
        let directions = |on: &dyn Fn(&Frame) -> bool| -> Vec<String> {
            (b.frames.iter())
                .filter(|f| f.kind == "direction" && on(f))
                .map(|f| f.id.clone())
                .collect()
        };
        let frames = match to {
            "all" => (designers(b).iter())
                .filter_map(|id| Some(b.agent(id)?.frame.clone()))
                .collect(),
            "drawing" => directions(&|f| f.state == "drawing"),
            "latest" => {
                directions(&|f| f.round.max(1) == b.round() && b.picked.as_ref() != Some(&f.id))
            }
            named => vec![named.to_string()],
        };
        if to == "drawing" && frames.is_empty() {
            return Err(format!(
                "No direction of \"{}\" is being drawn now. `brigadier mockup tell latest \"<words>\"` changes the newest round, `brigadier mockup tell <frame> \"<words>\"` one frame, `--feature \"<title>\"` names another feature, and `brigadier mockup round` draws new directions.",
                b.title
            ));
        }
        let (mut ids, mut names) = (Vec::new(), Vec::new());
        let (mut fresh, mut held) = (Vec::new(), Vec::new());
        let mut renewed = None;
        for frame in frames {
            let name = b.frame(&frame).map_or(frame.clone(), |f| f.name.clone());
            let renews = renews(b, &frame);
            match live_on(b, &frame).filter(|a| a != owner) {
                Some(id) => {
                    // One held at its limit takes nothing till the user answers its card.
                    let Some(a) = b.agent_mut(&id).filter(|a| a.state != "waiting") else {
                        held.push(name);
                        continue;
                    };
                    let line = if a.role == "builder" {
                        "Building"
                    } else {
                        "Drawing"
                    };
                    (a.state, a.line) = ("working".into(), line.into());
                    redraw(b, &frame);
                    ids.push(id);
                }
                // Its designer is gone: a new one starts on its page with the change.
                None if to != "drawing" && redraw(b, &frame) => fresh.push(frame),
                None => continue,
            }
            if renews {
                renewed = Some(b.id);
            }
            names.push(name);
        }
        if !names.is_empty() {
            return Ok((ids, names, fresh, held, renewed));
        }
        Err(if !held.is_empty() {
            "Held at its usage limit: it waits till the user answers its card.".into()
        } else if to == "drawing" {
            "The designers of the directions being drawn are still starting: tell them again in a moment.".into()
        } else {
            format!(
                "Nobody live on {to}: `brigadier mockup list` has the frames and who is on them."
            )
        })
    };
    let (_, (ids, names, fresh, held, renewed)) = board::update(&dir, |b| {
        if matches!(to, "all" | "drawing" | "latest") {
            let id = super::lead::feature(b, a)?.unwrap_or(b.id);
            return b.with(|b| b.id == id, |b| change(b, to));
        }
        let id = super::cmd::frame_id(b, to)?;
        b.with(|b| b.has(&id), |b| change(b, &id))
    })?;
    if let Some(feature) = renewed {
        super::card(data, owner, feature);
    }
    steer_as(data, Some(owner), &ids, &words, None);
    for frame in &fresh {
        super::designers::again(data, owner, frame, &words);
    }
    let held = match held.is_empty() {
        true => String::new(),
        false => format!(" Not told, held at a usage limit: {}.", held.join(", ")),
    };
    Ok(format!(
        "Told {}. They change their page now, and the board shows it.{held}",
        names.join(", ")
    ))
}

/// What an agent on a `state` frame, stopped or failed, reads when the user has it go on.
pub(super) fn go_on(role: &str, state: &str) -> String {
    let what = match role {
        "designer" => {
            "Your page is as you left it: finish drawing it, then run `brigadier mockup done`."
        }
        _ => {
            "Bring the real screen in line with the design, as your brief says, then `brigadier mockup built <its local address or picture file>`."
        }
    };
    let why = match state {
        "ready" => "The design changed since you built it",
        "failed" => "Your turn ended before the build was done",
        _ => "The user stopped you",
    };
    format!("{why}, and now the user asks you to go on. {what}")
}

/// Steers `words` into each of `to`, as the user's own message: into the turn that runs, else a turn.
pub(super) fn steer(data: &Path, to: &[String], words: &str) {
    steer_as(data, None, to, words, None);
}

/// The same, each under its own id of the message `cid` it came from. One on `owner`'s board that
/// can't be reached has failed there, and what it was drawing or building with it.
pub(super) fn steer_as(
    data: &Path,
    owner: Option<&str>,
    to: &[String],
    words: &str,
    cid: Option<&str>,
) {
    for wid in to {
        let (data, wid, words) = (data.to_path_buf(), wid.clone(), words.to_string());
        let owner = owner.map(String::from);
        let cid = cid.map(|c| under(c, &wid));
        std::thread::spawn(move || {
            let builds = workers::link(&data, &wid).is_some_and(|l| l.asked["board"] == "builder");
            let word = match builds.then(|| workers::board_word(&data, &wid)).transpose() {
                Ok(word) => word,
                Err(e) => {
                    eprintln!("brigadierd: board message to {wid}: {e}");
                    return owner.iter().for_each(|o| unheard(&data, o, &wid));
                }
            };
            let mut args: Vec<String> = ["send", &wid, &words, "--steer"].map(String::from).into();
            args.extend(
                word.clone()
                    .or(cid)
                    .into_iter()
                    .flat_map(|c| ["--cid".into(), c]),
            );
            // Taken, or in its log or queue: it hears it. Else it was refused or never got in.
            let heard = |v: Value| {
                let r = v["result"].as_str();
                let ok = v["ok"] == true
                    || matches!(r, Some("delivered" | "logged" | "sent" | "queued"));
                ok.then_some(()).ok_or_else(|| v.to_string())
            };
            let sent = crate::send::message(&data, &args, false);
            if let Err(e) = sent.map_err(|e| e.to_string()).and_then(heard) {
                eprintln!("brigadierd: board message to {wid}: {e}");
                if let Some(Err(e)) = word.map(|w| workers::board_unsent(&data, &wid, &w)) {
                    eprintln!("brigadierd: board message to {wid}: {e}");
                }
                if let Some(owner) = owner {
                    unheard(&data, &owner, &wid);
                }
            }
        });
    }
}

/// Agent `wid` couldn't be reached.
fn unheard(data: &Path, owner: &str, wid: &str) {
    let failed = board::update_on(
        &core::session_dir(data, owner),
        |b| b.agent(wid).is_some(),
        |b| {
            let a = (b.agent_mut(wid))
                .filter(|a| a.state != "waiting")
                .ok_or("")?;
            (a.state, a.line) = ("failed".into(), "Couldn't be reached".into());
            let frame = a.frame.clone();
            if let Some(f) = b.frame_mut(&frame).filter(|f| f.state == "drawing") {
                (f.state, f.step) = (
                    "failed".into(),
                    Some("Its agent couldn't be reached".into()),
                );
            }
            super::designed(b);
            Ok(())
        },
    );
    if let Err(e) = failed.map_err(|e| e.to_string()) {
        eprintln!("brigadierd: board agent {wid} in {owner}: {e}");
    }
}

/// The picture the board has of frame `f`: its file.
pub(super) fn shot(dir: &Path, f: &Frame) -> Option<PathBuf> {
    let att = f.shot.as_deref()?.split('?').next()?.rsplit('/').next()?;
    let name = format!("{}.png", att.strip_prefix("board-")?);
    Some(dir.join("attachments").join(att).join(name)).filter(|p| p.is_file())
}

/// What a designer started again on a drawn page reads after its brief: the change its last one
/// never made.
pub(super) fn redo(change: &str) -> String {
    format!(
        "\n\nYour page is already drawn: keep it, make this change in it, then run `brigadier mockup done`. The change:\n{change}"
    )
}

/// Agent `wid`'s own id of the message `cid`.
fn under(cid: &str, wid: &str) -> String {
    format!("{cid}-{wid}")
}

/// The owner's message to its own session, as if typed: a comment on the board.
/// The thread shows only `said`, the user's click in a line; the lead reads `brief` after it.
pub(super) fn lead(data: &Path, session: &str, said: &str, brief: &str) {
    let parts = json!({"parts": [said], "attachmentIds": [], "brief": brief}).to_string();
    let (data, session, said) = (data.to_path_buf(), session.to_string(), said.to_string());
    std::thread::spawn(move || {
        let args = ["send", &session, &said, "--parts", &parts].map(String::from);
        if let Err(e) = crate::send::message(&data, &args, false) {
            eprintln!("brigadierd: board message to {session}: {e}");
        }
    });
}

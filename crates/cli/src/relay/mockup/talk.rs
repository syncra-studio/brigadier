//! What the board says to its agents, and how: the user's words steered into the turn that runs, as
//! the user's own message to that worker, off the caller's thread.

use crate::workers;
use brigadier_core::board::{self, Board, Frame};
use brigadier_core::{self as core};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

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

/// What a builder of a `state` frame reads when the user has it go on.
pub(super) fn go_on(state: &str) -> String {
    let why = match state {
        "ready" => "The design changed since you built it",
        "failed" => "Your turn ended before the build was done",
        _ => "The user stopped you",
    };
    format!(
        "{why}, and now the user asks you to go on. Bring the real screen in line with the design, as your brief says, then `brigadier mockup built <its local address or picture file>`."
    )
}

/// Steers `words` into each of `to`, as the user's own message: into the turn that runs, else a turn;
/// each under its own id of the message `cid` it came from. One on `owner`'s board that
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

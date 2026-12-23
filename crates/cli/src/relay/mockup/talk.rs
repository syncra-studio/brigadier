//! What the board says to its agents, and how: the user's words steered into the turn that runs, as
//! the user's own message to that worker, off the caller's thread.

use brigadier_core::board::{self, Board, Frame, Pin};
use brigadier_core::{self as core};
use serde_json::{Value, json};
use std::path::Path;

/// How a designer ends every change.
const CHECKED: &str = "Then run `brigadier mockup done` to check and save it.";

/// Whether an agent can still hear: working, between turns or held at its limit.
fn live(state: &str) -> bool {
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
            "Finish the build from where it stopped, as your brief says, then `brigadier mockup built <its address>`."
        }
    };
    let why = match state {
        "failed" => "Your turn ended before the build was done",
        _ => "The user stopped you",
    };
    format!("{why}, and now the user asks you to go on. {what}")
}

pub(super) fn comment(pin: &Pin) -> String {
    let on = pin.el.as_ref().map_or(String::new(), |e| {
        format!(" on {} `{}`", e.name, e.selector)
    });
    format!(
        "The user pinned comment {} on your frame {} at {},{}{on}: {}\nChange your page for it, then `brigadier mockup resolve {} \"<what you changed>\"`. {CHECKED}",
        pin.n,
        pin.frame,
        pin.x.round(),
        pin.y.round(),
        pin.text,
        pin.n
    )
}

pub(super) fn retry() -> String {
    "The user asked for your page again from the start. Redraw it, then run `brigadier mockup done`."
        .into()
}

/// Steers `words` into each of `to`, as the user's own message: into the turn that runs, else a turn.
pub(super) fn steer(data: &Path, to: &[String], words: &str) {
    steer_as(data, None, to, words, None);
}

/// The same, each under its own id of the message `cid` it came from. A designer on `owner`'s
/// board that can't be reached is replaced by a new one with `words`, never left silent.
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
            let mut args: Vec<String> = ["send", &wid, &words, "--steer"].map(String::from).into();
            args.extend(cid.into_iter().flat_map(|c| ["--cid".into(), c]));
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
                if let Some(owner) = owner {
                    super::designers::unheard(&data, &owner, &wid, &words);
                }
            } else if let Some(owner) = owner {
                // Its page's server, let go with a built board, back up: the user sees the change.
                let on = |b: &Board| b.agent(&wid).is_some();
                let b = board::read_on(&core::session_dir(&data, &owner), on);
                if let Some(a) = b.as_ref().and_then(|b| b.agent(&wid)) {
                    let _ = super::live::wake(&data, &owner, &a.frame, false);
                }
            }
        });
    }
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

/// The owner's message to its own session, as if typed: the board's Build or More ideas.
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

/// A `Build` click's message to the lead under `cid`, so `Stop building` (or a switch) can take
/// back that exact untouched waiting row — including if it stopped while this send was in flight.
pub(super) fn lead_build(data: &Path, session: &str, said: &str, brief: &str, cid: &str) {
    let parts = json!({"parts": [said], "attachmentIds": [], "brief": brief}).to_string();
    let (data, session, said, cid) = (
        data.to_path_buf(),
        session.to_string(),
        said.to_string(),
        cid.to_string(),
    );
    std::thread::spawn(move || {
        let active = |d: &Path, s: &str, c: &str| {
            board::read(&core::session_dir(d, s))
                .is_some_and(|b| b.all().any(|b| b.build_cid.as_deref() == Some(c)))
        };
        if !active(&data, &session, &cid) {
            return;
        }
        let args = ["send", &session, &said, "--cid", &cid, "--parts", &parts].map(String::from);
        match crate::send::message(&data, &args, false) {
            Ok(v) if v["result"] == "queued" && !active(&data, &session, &cid) => {
                super::build::unqueue(&data, &session, &cid);
            }
            Ok(_) => {}
            Err(e) => eprintln!("brigadierd: board message to {session}: {e}"),
        }
    });
}

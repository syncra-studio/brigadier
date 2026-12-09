//! A new direction's rounds [owner, 2026-12-07]: a note on the whole of a direction round asks for
//! new directions unlike the rejected ones, and Use on one goes on to the rest of the flow in it,
//! drawn as the next round, which alone is wired in.

use super::tab::none;
use super::{save, settle_cards};
use crate::workers;
use brigadier_core::mockup::{self as record, Kind, Mockup, Round, Step};
use serde_json::{Value, json};
use std::io;
use std::path::Path;

/// None of round `r`'s directions fit: round `next` draws as many new ones, unlike those drawn, and
/// the ones still drawing stop.
pub(super) fn none_fit(r: &Round, next: usize) -> String {
    let count = r.variants.iter().filter(|v| !v.dismissed).count();
    let gone: Vec<String> = (r.variants.iter())
        .filter(|v| v.drawn())
        .map(|v| match v.name.is_empty() {
            true => v.letter.clone(),
            false => format!("{} \"{}\"", v.letter, v.name),
        })
        .collect();
    let stop = match count > gone.len() {
        true => format!("; stop drawing the rest of round {}", r.n),
        false => String::new(),
    };
    format!(
        "None of these directions fit{stop}. Draw round {next} as {count} new directions, one key screen each, unlike the ones rejected ({}) and unlike each other, from the user's words above; don't change the rejected ones. Report each with --round {next}.",
        gone.join(", ")
    )
}

/// A note `all` on the whole of direction round `round`, the newest (a stale tab's note on an older
/// one stops nothing), with one of its directions in view and on no one variant: none of them fit,
/// and a new round starts now, even while the rest draw.
pub(super) fn rejects(m: &Mockup, round: usize, all: &str) -> bool {
    let Some(r) = m.rounds.last().filter(|r| r.n == round) else {
        return false;
    };
    r.step == Some(Step::Direction) && !all.is_empty() && r.variants.iter().any(|v| v.drawn())
}

/// Rejected, round `r`'s directions still drawing stop, as the tab's ✕ stops one: dropped, with no
/// check to come, as a round no longer the newest isn't settled again.
pub(super) fn stop_rest(r: &mut Round) {
    for v in r.variants.iter_mut().filter(|v| !v.drawn()) {
        (v.dismissed, v.pending, v.state) = (true, false, record::State::Dropped);
    }
}

/// A direction of round `round` the user already went on from: its flow round is the one to use.
pub(super) fn went_on(m: &Mockup, round: usize) -> Option<Value> {
    let f = (m.rounds.iter().rev()).find(|r| {
        r.step == Some(Step::Flow) && r.from.as_ref().is_some_and(|f| f.round == round)
    })?;
    let message = format!(
        "Round {round} already went on to round {}, its flow: use that.",
        f.n
    );
    Some(json!({"ok": false, "error": "advanced", "message": message}))
}

/// The newest flow drawn from direction `letter` of round `round`, its round, letter and name: the
/// chat's `--use B` with no round, after going with B, means that flow.
pub(super) fn flow_of(m: &Mockup, round: usize, letter: &str) -> Option<(usize, String, String)> {
    let f = (m.rounds.iter().rev()).find(|r| {
        r.step == Some(Step::Flow)
            && (r.from.as_ref()).is_some_and(|f| f.round == round && f.letter == letter)
    })?;
    let v = f.variants.iter().find(|v| v.drawn() && !v.dismissed)?;
    Some((f.n, v.letter.clone(), v.name.clone()))
}

/// Round `next`'s slots after `was`'s newest: new takes on one direction are directions again;
/// else it stays at its step, a flow round as many slots as the flow had, and the direction it
/// went with, so its redraw takes Use as it did.
pub(super) fn next(was: &Mockup, next: usize, from: Option<record::From>) -> Round {
    let last = &was.rounds[was.rounds.len() - 1];
    let step = match from {
        Some(_) if was.kind == Kind::Direction => Some(Step::Direction),
        _ => last.step,
    };
    let from = match step {
        Some(Step::Flow) => from.or_else(|| last.from.clone()),
        _ => from,
    };
    let count = match step {
        Some(Step::Flow) => last.variants.len(),
        _ => was.count,
    };
    was.slots(next, from, count, step)
}

/// What Use wires in: from the app, the pick's fixture code as it is; a new direction's flow, a
/// free page, built in the app's own code and matching it closely.
pub(super) fn keep(m: &Mockup, letter: &str) -> String {
    match m.kind {
        Kind::App => format!(
            "{letter}'s fixture code into the app's real screen as it is, without redrawing it"
        ),
        // A new direction's flow is a free page: built in the app's own code, matching it closely.
        Kind::Direction => format!(
            "the flow {letter} shows into the app's real screens, built in the app's own code and matching its page closely; the project's smallest-change rule applies to this wiring"
        ),
    }
}

/// Use on a new direction's round: the user goes with that direction, and its worker draws the rest
/// of the flow in it as the next round, one page; nothing is wired in till that round's Use.
/// `with`: the notes that go with it. WRITING held.
pub(super) fn flow(
    data: &Path,
    wid: &str,
    mut m: Mockup,
    round: usize,
    letter: &str,
    name: &str,
    with: &str,
) -> io::Result<Value> {
    let no =
        |error: &str, message: &str| Ok(json!({"ok": false, "error": error, "message": message}));
    if super::stopped(data, wid) {
        return no(
            "stopped",
            "This mockup's worker was stopped. Ask it again to draw the flow.",
        );
    }
    let link = workers::link(data, wid).ok_or_else(none)?;
    let next = m.rounds.len() + 1;
    // The round's directions still drawing stop, as a rejection stops them.
    let unfinished = m.rounds[round - 1]
        .variants
        .iter()
        .any(|v| !v.drawn() && !v.dismissed);
    let stop = match unfinished {
        true => format!(" Stop drawing the rest of round {round}."),
        false => String::new(),
    };
    let text = format!(
        "The user goes with direction {letter} ({name}) from round {round}.{stop} Draw round {next}: the rest of the flow in that direction, every step of it with the app's real words, steps and rules and fake data, as one page showing the steps in order (each at the device's size for a native app), and report it with `brigadier mockup --round {next} --variant A --name \"<its name>\" --why \"<one line>\" --file <its path>`. Nothing is wired in yet: the user picks it with Build once it's in.{with}"
    );
    let rounds = m.rounds.len();
    let mut new = m.slots(
        next,
        Some(record::From {
            round,
            letter: letter.into(),
        }),
        1,
        Some(Step::Flow),
    );
    new.variants[0].name = format!("{name} · flow");
    let was = m.clone();
    stop_rest(&mut m.rounds[round - 1]);
    m.rounds.push(new);
    (m.draft, m.doing) = (None, None);
    save(data, &mut m)?;
    let reply = crate::run(data, &["send", wid, &text, "--steer"].map(String::from))
        .unwrap_or_else(|e| json!({"ok": false, "error": e.to_string()}));
    if reply["ok"] != true && reply["result"] != "logged" {
        let mut was = was;
        save(data, &mut was)?;
        let why = reply["message"]
            .as_str()
            .or(reply["error"].as_str())
            .unwrap_or("");
        return no("failed", &format!("Couldn't send the pick: {why}"));
    }
    settle_cards(&mut m, rounds, &format!("Use {letter}"));
    save(data, &mut m)?;
    let said = format!("Round {next} draws the rest of the flow in {letter}'s direction.");
    let text = format!(
        "[mockup] The user went with direction {letter} of the mockup {}: its mockup worker draws the rest of the flow in it as round {next}, in its tab, and nothing is built yet. Don't build it or message the worker: end your turn with one line saying so.",
        m.title
    );
    crate::control::tell(data, &link.parent, &crate::control::new_cid(), &text, true);
    Ok(json!({"ok": true, "round": next, "flow": true, "message": said}))
}

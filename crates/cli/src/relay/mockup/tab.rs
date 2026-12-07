//! A mockup tab's ops [D2055, D2070]: the mockup as the tab draws it, the unsent notes Rust keeps
//! so they survive closing the tab, and Send, which steers the notes into the worker's turn as one
//! message and starts the next round [D300]; a worker the user stopped takes none [D96]. And Use,
//! which has the worker wire the pick in and merge it [D2059, D2068, D97].

use super::{LETTERS, WRITING, save, settle_cards, state};
use crate::{owner, workers};
use brigadier_core::mockup::{Mockup, Pick, Status, Step};
use brigadier_core::{self as core};
use serde_json::{Value, json};
use std::io;
use std::path::Path;

/// `mockup <wid> [draft '<notes>' | send '<notes>' | use <letter> '<notes>' | seen <session> <news> | hold | page …]`, the notes as the tab keeps them:
/// `{"pins": [{variant, x, y, text}], "all": "<a note for all variants>", "round": <the round shown, 1-based>,
/// "cid": "<a send's id, the same on its retries>"}`.
pub(crate) fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    let wid = args.get(1).map_or("", String::as_str);
    let notes = |at: usize| super::subtab::notes(args.get(at));
    // One drawn by a variant's worker of the tab-group build has no rounds to show or change.
    if super::older(data, wid) {
        return Ok(json!({"ok": false, "error": "old",
            "message": "This mockup is from an older build of Brigadier. Its code is on its workers' branches."}));
    }
    match args.get(2).map(String::as_str) {
        None => Ok(serde_json::to_value(state(data, wid).ok_or_else(none)?)?),
        Some("draft") => {
            let _one = WRITING.lock().unwrap();
            let mut m = state(data, wid).ok_or_else(none)?;
            let mut draft = notes(3)?;
            if let Some(pins) = draft["pins"].as_array_mut() {
                super::subtab::crops(data, wid, pins);
            }
            m.draft = Some(draft).filter(|d| !d.is_null());
            save(data, &mut m)?;
            Ok(json!({"ok": true}))
        }
        Some("send") => send(data, wid, &notes(3)?),
        Some("hold" | "page") => super::subtab::phone(data, wid, args),
        Some("use") => pick(
            data,
            wid,
            args.get(3).map_or("", String::as_str),
            &notes(4)?,
        ),
        Some("again" | "frame" | "recheck") => super::check::op(data, wid, args),
        Some("seen" | "dismiss" | "saw" | "end") => super::subtab::op(data, wid, args),
        Some(other) => Err(io::Error::other(format!("unknown mockup op {other}"))),
    }
}

/// Mockup worker `wid` was deleted: its tab in its lead's strip goes, and the cards it left up in
/// its lead's chat stop asking, unless the lead goes too.
pub(crate) fn deleted(data: &Path, lead: &str, wid: &str) {
    let dir = core::session_dir(data, lead);
    // Its tab goes from the lead and each session that reused it; not from one that goes too: its
    // lock would make its folder again.
    let all = std::fs::read_dir(data.join("sessions"))
        .into_iter()
        .flatten();
    for s in all.flatten().map(|e| e.path()) {
        let on = std::fs::read_to_string(s.join("tabs.json"))
            .is_ok_and(|t| t.contains(&format!("\"target\":\"{wid}\"")));
        let id = s.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if on
            && s.join("session.json").exists()
            && !s.join(workers::CLOSING).exists()
            && let Err(e) = crate::tabs::gone(data, id, "mockup", wid)
        {
            eprintln!("brigadierd: the mockup's tab in {id}: {e}");
        }
    }
    // Its record stays the lead's, its pictures with it: it draws nothing more, and its news counts
    // as seen, as no tab can show it now. Apart, as the caller holds the family lock, which a Yes
    // holding WRITING waits on.
    let (to, w, keep) = (data.to_path_buf(), wid.to_string(), dir.clone());
    std::thread::spawn(move || {
        let _one = WRITING.lock().unwrap();
        let Some(mut m) = core::mockup::of_worker(&keep, &w) else {
            return;
        };
        m.status = Status::Stopped {
            why: "Its worker was deleted.".into(),
        };
        m.all_seen();
        if core::mockup::write(&keep, &m).is_ok() {
            m.sessions
                .iter()
                .for_each(|s| super::kept::marks(&to, &s.id));
        }
    });
    let mine = format!("{}{wid}-", super::PICK);
    let Ok(f) = core::fold(&dir, true) else {
        return;
    };
    let mut cards = (f.fold.mockups.cards.iter().map(|c| &c.0)).filter(|c| c.starts_with(&mine));
    if cards.clone().next().is_none()
        || dir.join(workers::CLOSING).exists()
        || !core::load(data, lead).is_ok_and(|s| owner::ensure(data, &s).is_ok())
    {
        return;
    }
    let _ = cards.try_for_each(|c| super::settle(data, lead, c, "Deleted"));
}

/// Mockup worker `wid` was stopped: its rounds' cards in its lead's chat stop asking, so they
/// hold up no later decision; its tab still offers Use, which then goes to the lead. The newest
/// round's card comes back once its worker is asked again [flow 38].
pub(crate) fn halted(data: &Path, wid: &str) {
    // A picked one's cards already say what was used.
    {
        let _one = WRITING.lock().unwrap();
        if let Some(mut m) = state(data, wid).filter(|m| m.pick.is_none()) {
            super::ended(data, wid);
            let rounds = m.rounds.len();
            settle_cards(&mut m, rounds, "Stopped");
            if let Some(r) = m.rounds.last_mut().filter(|r| r.asked.is_some()) {
                r.asked = Some(false);
            }
            let _ = save(data, &mut m);
        }
    }
    super::pass(data, wid);
}

const ENDED: &str = "This mockup was ended: nothing more goes to it.";

pub(super) fn none() -> io::Error {
    io::Error::other("No mockup here.")
}

/// The notes as the one message they go as, the old app's by variant: each numbered as its pin, at
/// its point, then the typed note: for all variants, or for `only` the one in view. None with no notes.
pub(super) fn message(
    m: &Mockup,
    round: usize,
    pins: &[Value],
    all: &str,
    only: Option<&str>,
) -> Option<String> {
    if pins.is_empty() && all.is_empty() {
        return None;
    }
    let name = |l: &str| (m.rounds[round - 1].variant(l)).map_or(String::new(), |v| v.name.clone());
    let mut blocks = vec![format!(
        "Notes on the mockup (round {round}), numbered as the pins on each variant:"
    )];
    for l in LETTERS {
        let own: Vec<String> = (pins.iter().enumerate())
            .filter(|(_, p)| p["variant"] == l)
            .map(|(i, p)| super::subtab::pin(i + 1, p))
            .collect();
        if !own.is_empty() {
            blocks.push(format!("Variant {l} ({}):\n{}", name(l), own.join("\n")));
        }
    }
    if !all.is_empty() {
        blocks.push(match only {
            Some(l) => format!("Variant {l} ({}), as a whole:\n{all}", name(l)),
            None => format!("For all variants:\n{all}"),
        });
    }
    Some(blocks.join("\n\n"))
}

/// The tab's words for what started a round: "New colours for A", "Surprise me".
fn asked(how: &str, from: &str) -> String {
    match how {
        "style" => format!("New style for {from}"),
        "colours" => format!("New colours for {from}"),
        "surprise" => "Surprise me".into(),
        _ => "None of these".into(),
    }
}

/// The variant a typed note is for, when the tab had that one alone in view.
pub(super) fn only(notes: &Value) -> Option<&str> {
    notes["only"].as_str().filter(|l| LETTERS.contains(l))
}

/// A send's or a Use's notes: the pinned ones, their crops kept as files, and the typed one.
pub(super) fn parts<'a>(data: &Path, wid: &str, notes: &'a Value) -> (Vec<Value>, &'a str) {
    let mut pins = notes["pins"].as_array().cloned().unwrap_or_default();
    super::subtab::crops(data, wid, &mut pins);
    (pins, notes["all"].as_str().unwrap_or("").trim())
}

/// The round the notes are on, 1-based: the one the tab showed, else the newest.
fn on_round(m: &Mockup, notes: &Value) -> usize {
    let rounds = m.rounds.len().max(1);
    notes["round"]
        .as_u64()
        .map_or(rounds, |r| (r as usize).clamp(1, rounds))
}

/// Send: the notes go to the worker as the user's one message, steered into a turn that runs
/// [D300]; the round they're on keeps them, read-only, and the next starts [D2070], or, while a
/// newer round still draws, they fold into it. A send that fails leaves the mockup as it was, the
/// notes still the tab's to retry.
pub(super) fn send(data: &Path, wid: &str, notes: &Value) -> io::Result<Value> {
    let _one = WRITING.lock().unwrap();
    send_held(data, wid, notes)
}

/// Send, WRITING held.
pub(super) fn send_held(data: &Path, wid: &str, notes: &Value) -> io::Result<Value> {
    let no =
        |error: &str, message: &str| Ok(json!({"ok": false, "error": error, "message": message}));
    let was = state(data, wid).ok_or_else(none)?;
    // Ended, its worker may have finished, not stopped: nothing more goes to it either way.
    if was.status == Status::Ended {
        return no("ended", ENDED);
    }
    if super::stopped(data, wid) {
        return no(
            "stopped",
            "This mockup's worker was stopped. Notes can't be sent.",
        );
    }
    // A retry keeps its id: a send its worker took, whose reply was lost, counts as sent, not twice.
    let cid = notes["cid"].as_str();
    let took = || {
        cid.is_some_and(|c| {
            core::fold(&core::session_dir(data, wid), true)
                .is_ok_and(|f| f.fold.cids.contains_key(c))
        })
    };
    if took() {
        return Ok(json!({"ok": true, "round": was.rounds.len().max(1)}));
    }
    if was.pick.is_some() {
        return super::subtab::fixes(data, wid, was, notes, cid);
    }
    // Ask for one: a variant the round lacks after its worker's turn ended, drawn into that round.
    // It goes alone: the unsent notes stay the user's draft.
    let draw = notes["draw"].as_str().filter(|l| LETTERS.contains(l));
    let (pins, all) = if draw.is_some() {
        (Vec::new(), "")
    } else {
        parts(data, wid, notes)
    };
    let round = on_round(&was, notes);
    // New directions: the next round's variants are all new takes on this one, the others dropped.
    let from = notes["from"].as_str().filter(|l| LETTERS.contains(l));
    // The tab's asks for a new direction [new flow]: a new style or new colours for one, or for the
    // round a surprise or none of these.
    let how =
        (notes["how"].as_str()).filter(|h| ["style", "colours", "surprise", "none"].contains(h));
    if how.is_some_and(|h| ["style", "colours"].contains(&h)) && from.is_none() {
        return no("invalid", "Say which variant it's for.");
    }
    let only = only(notes);
    let head = message(&was, round, &pins, all, only);
    if head.is_none() && from.is_none() && draw.is_none() && how.is_none() {
        return no("empty", "There are no notes to send.");
    }
    let last = was.rounds.len().max(1);
    let has = |l: &str| was.rounds[last - 1].variant(l).is_some_and(|v| v.drawn());
    if let Some(l) = draw.filter(|l| has(l)) {
        return no("drawn", &format!("{l} is in now."));
    }
    // As the tab shows it: a round all in is drawn, though its worker's turn goes on.
    let drawing = ((draw.is_some() || super::working(data, wid)) && !was.all_in())
        || !was.rounds[last - 1].variants.iter().any(|v| v.drawn());
    let one = pins.is_empty() && only.is_none() && from.is_none() && draw.is_none();
    // A whole-round note on a direction round, or the tab's None of these: none of them fit.
    let none_fit = how == Some("none")
        || how.is_none() && one && super::flow::rejects(&was.rounds[last - 1], all);
    // The tab's asks always start a new round.
    let next = if drawing && !none_fit && how.is_none() {
        last
    } else {
        last + 1
    };
    let n = was.count;
    let ask = match from {
        _ if none_fit => super::flow::none_fit(&was.rounds[last - 1], next),
        Some(l) if how == Some("style") => format!(
            "New style for {l}: draw round {next} as {n} new directions, each {l}'s layout and content in a style of its own: other type, shapes, spacing and feel, its colours free to follow. Report each with --round {next}."
        ),
        Some(l) if how == Some("colours") => format!(
            "New colours for {l}: draw round {next} as {n} new directions, each {l} exactly, its layout, type and shapes kept, in a colour palette of its own. Report each with --round {next}."
        ),
        _ if how == Some("surprise") => format!(
            "Surprise me: draw round {next} as {n} new directions, each bold and unlike every one so far, from the same brief. Report each with --round {next}."
        ),
        Some(l) => format!(
            "New directions from {l}: drop the other variants and draw round {next} as new takes on {l}, each variant its own idea of where {l} could go next, reported with --round {next}."
        ),
        None if let Some(l) = draw => format!(
            "Draw {l}, which round {next} still lacks, and report it with --round {next} --variant {l} and its screenshot."
        ),
        None if drawing => format!(
            "Fold these into round {next}, the one you draw now, and report each variant again with --round {next}."
        ),
        None => {
            // A round made by notes draws the variants still in the bar; a dismissed one isn't redrawn.
            let kept: Vec<&str> = (was.rounds[last - 1].variants.iter())
                .filter(|v| !v.dismissed)
                .map(|v| v.letter.as_str())
                .collect();
            format!(
                "Draw round {next}: change {} as asked, and report each again with --round {next}.",
                kept.join(" and ")
            )
        }
    };
    // The user's own words and references the lead passed with it, verbatim.
    let list =
        |k: &str| serde_json::from_value::<Vec<String>>(notes[k].clone()).unwrap_or_default();
    let (theirs, refs) = (list("theirs"), list("refs"));
    let text = [head, Some(ask)]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join("\n\n")
        + &super::theirs(&theirs, &refs);
    let mut m = was.clone();
    m.refs
        .extend(refs.into_iter().filter(|r| !was.refs.contains(r)));
    let on = &mut m.rounds[round - 1];
    on.sent.extend(pins.iter().cloned());
    on.all = [on.all.as_str(), all]
        .into_iter()
        .filter(|a| !a.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n");
    if none_fit {
        super::flow::stop_rest(&mut m.rounds[last - 1]);
    }
    if next > last {
        // New directions are drawn from the variant they start from.
        let from = from.map(|l| core::mockup::From {
            round,
            letter: l.into(),
        });
        let by_notes = from.is_none() && how.is_none();
        let mut new = super::flow::next(&was, next, from);
        new.ask = how.map(|h| asked(h, notes["from"].as_str().unwrap_or("")));
        if by_notes {
            let gone = |l: &str| was.rounds[last - 1].variant(l).is_some_and(|v| v.dismissed);
            (new.variants.iter_mut()).for_each(|v| v.dismissed = gone(&v.letter));
        }
        m.rounds.push(new);
    }
    // A chat's note (`keep`) leaves the tab's unsent notes its draft.
    if draw.is_none() && notes["keep"] != true {
        m.draft = None;
    }
    m.doing = None;
    save(data, &mut m)?;
    let mut call: Vec<String> = ["send", wid, &text, "--steer"].map(String::from).into();
    call.extend(
        cid.map(|c| ["--cid".into(), c.into()])
            .into_iter()
            .flatten(),
    );
    let reply =
        crate::run(data, &call).unwrap_or_else(|e| json!({"ok": false, "error": e.to_string()}));
    // A reply lost after the worker logged it went all the same [D54].
    if reply["ok"] != true && reply["result"] != "logged" {
        let mut was = was;
        save(data, &mut was)?;
        let why = reply["message"]
            .as_str()
            .or(reply["error"].as_str())
            .unwrap_or("");
        let error = if reply["result"] == "refused" {
            "refused"
        } else {
            "failed"
        };
        return no(error, &format!("Couldn't send the notes: {why}"));
    }
    // The card answered in words shows them, as a question card's typed answer does.
    let how = (notes["said"].as_str().map(String::from))
        .unwrap_or_else(|| from.map_or("Left notes".into(), |l| format!("More like {l}")));
    settle_cards(&mut m, last, &how);
    // The lead's chat records it: "You → mockup · 3 notes on A and B · round 2 drawing".
    if workers::link(data, wid).is_some() {
        let drawn = was.count;
        let on: Vec<&str> = (LETTERS.into_iter().enumerate())
            // New directions read as a note on the variant they start from; a typed note is on
            // the one in view, else on every variant.
            .filter(|(i, l)| {
                pins.iter().any(|p| p["variant"] == *l)
                    || from == Some(*l)
                    || (!all.is_empty() && only.map_or(*i < drawn, |o| o == *l))
            })
            .map(|(_, l)| l)
            .collect();
        let count = pins.len() + usize::from(!all.is_empty()) + usize::from(from.is_some());
        let note = json!({"event": "mockup", "phase": "notes", "id": wid, "count": count, "on": on, "round": next});
        m.unsent.push(note);
    }
    save(data, &mut m)?;
    Ok(json!({"ok": true, "round": next}))
}

/// Use: the pick goes to the worker as one message, after any turn it's in: keep that variant's
/// code and wire it into the real screen, no redraw, delete the others', report the real screen
/// and merge [D2059, D2068, D97]; that turn's end reports to the parent as any task's [D560]. Unsent
/// notes go with it, cleared once it's taken. A worker the user stopped can't: the pick goes to
/// the lead, with the branch its code is on [D560].
pub(super) fn pick(data: &Path, wid: &str, letter: &str, notes: &Value) -> io::Result<Value> {
    let _one = WRITING.lock().unwrap();
    pick_held(data, wid, letter, notes)
}

/// Use, WRITING held.
pub(super) fn pick_held(data: &Path, wid: &str, letter: &str, notes: &Value) -> io::Result<Value> {
    let no =
        |error: &str, message: &str| Ok(json!({"ok": false, "error": error, "message": message}));
    let mut m = state(data, wid).ok_or_else(none)?;
    if let Some(p) = &m.pick {
        return no("picked", &format!("{} is already picked.", p.letter));
    }
    if m.status == Status::Ended {
        return no("ended", ENDED);
    }
    // The round shown, else the newest that drew it.
    let rounds = m.rounds.len();
    let shown = notes["round"].is_u64().then(|| on_round(&m, notes));
    let found = (m.rounds.iter().enumerate().rev())
        .filter(|(i, _)| shown.is_none_or(|s| s == i + 1))
        .find_map(|(i, r)| {
            let v = r.variant(letter).filter(|v| v.drawn())?;
            Some((i + 1, v.name.clone()))
        });
    let Some((round, name)) = found else {
        return no("missing", &format!("There's no variant {letter} to use."));
    };
    let direction = m.rounds[round - 1].step == Some(Step::Direction);
    if let Some(went) = super::flow::went_on(&m, round).filter(|_| direction) {
        return Ok(went);
    }
    let (mut pins, all) = parts(data, wid, notes);
    let (mut all, mut on) = (all.to_string(), round);
    // Not from the tab, which sends its own: the notes saved in it go too, on the round they're on.
    if notes["pins"].is_null() {
        let draft = m.draft.clone().unwrap_or_default();
        let (saved, for_all) = parts(data, wid, &draft);
        if !saved.is_empty() || !for_all.is_empty() {
            (pins, on) = (saved, on_round(&m, &draft));
            all = format!("{for_all}\n\n{all}").trim().to_string();
        }
    }
    let with =
        message(&m, on, &pins, &all, only(notes)).map_or(String::new(), |t| format!("\n\n{t}"));
    if direction {
        return super::flow::flow(data, wid, m, round, letter, &name, &with);
    }
    let mut link = workers::link(data, wid).ok_or_else(none)?;
    let dir = core::session_dir(data, wid);
    let branch = core::worktrees::branch(&dir)?;
    let picked = format!("The user picked {letter} ({name}) from round {round} of the mockup");
    let keep = super::flow::keep(&m, letter);
    let (to, text) = if super::stopped(data, wid) {
        let title = &m.title;
        let from = branch
            .as_deref()
            .map_or(String::new(), |b| format!(", from its branch {b}"));
        (
            link.parent.clone(),
            format!(
                "{picked} {title} that worker {wid} drew. The user stopped that worker, so it's yours to build: wire {keep}{from}, and leave the other variants' fixture code out.{with}"
            ),
        )
    } else {
        let into = core::load(data, &link.parent)?.cwd;
        // A folder project's worker has no branch of its own to merge, as at its start.
        let base = core::worktrees::base(&dir);
        let merge =
            (branch.as_deref().zip(base.as_deref())).map(|(b, base)| (into.as_str(), b, base));
        // With no project, the pick lands in the family's folder now, as a branch merges now [D560, C70].
        let into = (core::load(data, wid)?.project.is_none())
            .then(|| workers::brief::edits(data, &link.root))
            .flatten();
        let folder = into.as_ref().map(|(d, of)| (d.as_str(), of.as_str()));
        let merge = workers::brief::land_line(merge, !link.review.is_null(), folder);
        let (page, real) = super::subtab::built_lines(&m, round, letter);
        (
            wid.to_string(),
            format!(
                "{picked}. Wire {keep}, and delete the other variants' fixture code; keep {letter}'s own {page}, uncommitted, after the build too: the user comes back to it to point and send notes. {real} {merge}{with}"
            ),
        )
    };
    // The worker's turn for it reports back when it ends, as a brief's does [D560].
    let cid = crate::control::new_cid();
    let was = link.report.clone();
    if to == wid {
        link.report.push(cid.clone());
        workers::write_json(&dir.join("worker.json"), &link)?;
    }
    let reply = crate::run(data, &["send", &to, &text, "--cid", &cid].map(String::from))
        .unwrap_or_else(|e| json!({"ok": false, "error": e.to_string()}));
    if reply["ok"] != true && reply["result"] != "logged" {
        if to == wid {
            link.report = was;
            workers::write_json(&dir.join("worker.json"), &link)?;
        }
        let why = reply["message"]
            .as_str()
            .or(reply["error"].as_str())
            .unwrap_or("");
        return no("failed", &format!("Couldn't send the pick: {why}"));
    }
    let at = brigadier_frames::log::now_ms();
    m.pick = Some(Pick {
        round,
        letter: letter.into(),
        at,
        built: false,
    });
    (m.draft, m.doing) = (None, None);
    // The others go, their code with them; their pictures stay to look back at [flow 31].
    (m.rounds[round - 1].variants.iter_mut()).for_each(|v| v.dismissed |= v.letter != letter);
    settle_cards(&mut m, rounds, &format!("Use {letter}"));
    save(data, &mut m)?;
    if to == wid {
        let note = json!({"event": "mockup", "phase": "picked", "id": wid, "letter": letter});
        let _ = owner::call(data, &link.parent, json!({"op": "note", "data": note}));
        let text = format!(
            "[mockup] The user picked {letter} of the mockup {}: its mockup worker builds it into the app now, and its result comes to you. Don't build it or message the worker: end your turn with one line saying {letter} is being built into the app.",
            m.title
        );
        crate::control::tell(data, &link.parent, &crate::control::new_cid(), &text, true);
    }
    let message = (to != wid)
        .then(|| format!("{letter} went to the lead to build, as its worker was stopped."));
    Ok(json!({"ok": true, "message": message}))
}

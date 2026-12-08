//! Which of a session's mockups a command means: the one `--of` names, else the only one it can be.

use super::{state, tab};
use crate::workers;
use brigadier_core as core;
use brigadier_core::mockup::{Mockup, Round};
use serde_json::{Value, json};
use std::collections::HashSet;
use std::path::Path;

/// The mockup of session `id` a command means: worker `of`'s, else its only one; to pick from, also
/// one it reuses, and else its only one waiting for a pick. Never a guess between several: they're
/// listed instead.
pub(super) fn one(
    data: &Path,
    id: &str,
    of: Option<String>,
    to_pick: bool,
) -> Result<String, String> {
    core::check_id(id).map_err(|e| e.to_string())?;
    let mut wids: Vec<String> = (workers::records(data, id).into_iter())
        .map(|r| r.wid)
        .collect();
    if to_pick && let Ok(f) = core::fold(&core::session_dir(data, id), true) {
        wids.extend(f.fold.mockups.opened);
        let mut seen = HashSet::new();
        wids.retain(|w| seen.insert(w.clone()));
    }
    let all: Vec<(String, Mockup)> = (wids.into_iter())
        .filter_map(|w| state(data, &w).map(|m| (w, m)))
        .collect();
    let listed = |of: &[(String, Mockup)]| {
        (of.iter())
            .map(|(w, m)| format!("{w} \"{}\"", m.title))
            .collect::<Vec<_>>()
            .join(", ")
    };
    if let Some(of) = of {
        return match all.iter().find(|(w, _)| *w == of.trim()) {
            Some((w, _)) => Ok(w.clone()),
            None if all.is_empty() => Err(format!("{of} is no mockup worker of {id}.")),
            None => Err(format!(
                "{of} is no mockup worker of {id}. Its mockups: {}.",
                listed(&all)
            )),
        };
    }
    let open: Vec<_> = (all.iter().filter(|(_, m)| to_pick && m.pick.is_none()))
        .cloned()
        .collect();
    match if open.is_empty() { &all } else { &open }.as_slice() {
        [] => Err(format!("Session {id} has no mockup.")),
        [(w, _)] => Ok(w.clone()),
        several => Err(format!(
            "More than one mockup: name it with --of <worker>: {}.",
            listed(several)
        )),
    }
}

/// `--use A [--of <worker>]`: the user named their pick in the lead's chat; it goes as the tab's
/// Use, so the tab follows.
pub(super) fn use_(
    data: &Path,
    me: &str,
    letter: &str,
    value: &dyn Fn(&str) -> Option<String>,
) -> Result<Value, String> {
    let wid = one(data, me, value("--of"), true)?;
    let notes = json!({"all": value("--note").unwrap_or_default()});
    let r = tab::pick(data, &wid, letter, &notes).map_err(|e| e.to_string())?;
    let title = state(data, &wid).map(|m| m.title).filter(|t| !t.is_empty());
    let name = format!("{} ({wid})", title.as_deref().unwrap_or("The mockup"));
    let said = r["message"].as_str().unwrap_or("");
    if r["ok"] != true {
        return Err(format!("{name}: {said}"));
    }
    // A reused mockup's worker builds for, and reports to, the session that drew it.
    let other = (workers::link(data, &wid).map(|l| l.parent)).filter(|p| p != me);
    let text = match (said, other) {
        // A direction picked: its worker draws the whole flow in it first, wherever it reports.
        _ if r["flow"] == true => format!(
            "{name}: the user goes with direction {letter}. Its mockup worker draws the rest of the flow in it as round {}, in its tab; nothing is built until the user picks that with Build.",
            r["round"]
        ),
        ("", Some(s)) => format!(
            "{letter} went to mockup worker {name} to build into session {s}'s branch; its tab shows it, and its result goes to that session."
        ),
        ("", None) => format!(
            "{letter} went to mockup worker {name} to build; its tab shows it, and its result comes to you once it's built."
        ),
        (_, Some(s)) => {
            format!("{name}: {letter} went to session {s} to build, as its worker was stopped.")
        }
        (_, None) => format!("{name}: {said}"),
    };
    Ok(json!({"ok": true, "text": text}))
}

/// `--note "<their words>" [--of <worker>]`: the user's note in the lead's chat ("B, but with A's
/// header") goes to the worker as the tab's Send does, a note on every variant; nothing is built
/// [mockup-rebuild D16 flow 25].
pub(super) fn note(
    data: &Path,
    me: &str,
    note: &str,
    value: &dyn Fn(&str) -> Option<String>,
) -> Result<Value, String> {
    let wid = one(data, me, value("--of"), true)?;
    // The user's own latest words go with the lead's, verbatim, and any references they gave.
    let refs = super::refs(data, me, value("--ref"))?;
    let notes = json!({"all": note, "keep": true, "theirs": super::said(data, me), "refs": refs});
    let r = tab::send(data, &wid, &notes).map_err(|e| e.to_string())?;
    if r["ok"] != true {
        let why = r["message"].as_str().unwrap_or("The note wasn't sent.");
        return Err(match r["error"] == "ended" {
            true => format!("{why} Take the user's words as a request to you."),
            false => why.into(),
        });
    }
    // On a pick, the note is a fix on what's built, not a new round [mockup-rebuild D57].
    let then = match state(data, &wid).and_then(|m| m.pick) {
        Some(p) => format!("it fixes {} as built with it", p.letter),
        None => format!(
            "it draws round {} with it, in the tab",
            r["round"].as_u64().unwrap_or(1)
        ),
    };
    Ok(json!({"ok": true, "text": format!(
        "The note went to mockup worker {wid}: {then}. Don't build it yourself."
    )}))
}

/// The lead's card on round `on` (`<wid>-<round>`): its Use is the tab's; `typed`, the field's
/// words as its agent reads them, go as notes on the whole round. One card, on two screens, takes
/// only its first answer: checked and taken under one lock.
pub(super) fn from_card(
    data: &Path,
    lead: &str,
    on: &str,
    choice: &str,
    typed: Option<&str>,
) -> std::io::Result<Value> {
    let (wid, at) = on.rsplit_once('-').ok_or_else(tab::none)?;
    // A round asked again: `<round>_<n>`.
    let round = at.split('_').next().unwrap_or(at);
    let card = format!("{}{on}", super::PICK);
    let Some(link) = workers::link(data, wid) else {
        super::settle(data, lead, &card, "Deleted")?;
        return Ok(json!({"ok": false, "error": "gone", "message": "This mockup was deleted."}));
    };
    if link.parent != lead {
        return Err(tab::none());
    }
    let _one = super::WRITING.lock().unwrap();
    let taken = state(data, wid).and_then(|m| m.cards.into_iter().find(|c| c.id == card));
    if let Some(how) = taken.and_then(|c| c.answered) {
        // Its screen shows what took it; the refusal stands either way.
        let _ = super::settle(data, lead, &card, &how);
        return Ok(json!({"ok": false, "error": "answered",
            "message": format!("This card was already answered: {how}.")}));
    }
    // A button: today's "Go with A" or "Build A", or an older card's "Use A"; typed words never are.
    let letter = ["Use ", "Go with ", "Build "]
        .iter()
        .find_map(|p| choice.strip_prefix(p))
        .filter(|l| super::LETTERS.contains(l));
    let Some(letter) = letter.filter(|_| typed.is_none()) else {
        let told = typed.unwrap_or(choice).trim();
        return said(data, lead, wid, round, choice.trim(), told);
    };
    let r = tab::pick_held(
        data,
        wid,
        letter,
        &json!({"round": round.parse::<u64>().unwrap_or(0)}),
    )?;
    // Picked in the tab already: the card only stops asking.
    if r["error"] == "picked" {
        super::settle(data, lead, &card, choice)?;
    }
    Ok(r)
}

/// The words typed on round `round`'s card in the lead's chat go to the lead, never straight to the
/// worker: "build it" builds and a change draws again, as the lead reads them (D77). The
/// card shows them as typed (`typed`); `told` has any image's path. WRITING held.
pub(super) fn said(
    data: &Path,
    lead: &str,
    wid: &str,
    round: &str,
    words: &str,
    told: &str,
) -> std::io::Result<Value> {
    if words.is_empty() {
        return Ok(
            json!({"ok": false, "error": "invalid", "message": "Pick one of the card's answers."}),
        );
    }
    let Some(mut m) = state(data, wid) else {
        return Ok(json!({"ok": false, "error": "gone", "message": "This mockup was deleted."}));
    };
    let n = round.parse::<usize>().unwrap_or(0);
    let card = format!("{}{wid}-{round}", super::PICK);
    let ids: Vec<String> = (m.cards.iter_mut())
        .filter(|c| c.round == Some(n) && c.answered.is_none())
        .map(|c| {
            c.answered = Some(words.into());
            c.id.clone()
        })
        .collect();
    for id in if ids.is_empty() { vec![card] } else { ids } {
        (m.unsent).push(json!({"event": "mockup", "phase": "answered", "id": id, "choice": words, "typed": true}));
    }
    super::save(data, &mut m)?;
    let r = m.rounds.get(n.wrapping_sub(1));
    let letters: Vec<&str> = (r.iter().flat_map(|r| r.variants.iter()))
        .filter(|v| v.drawn() && !v.dismissed)
        .map(|v| v.letter.as_str())
        .collect();
    let direction = r.is_some_and(|r| r.step == Some(brigadier_core::mockup::Step::Direction));
    let what = match direction {
        true => {
            "--use on this round goes with that direction: its whole flow is drawn next, nothing built yet"
        }
        false => "--use on this round builds it into the app",
    };
    let which = match letters.as_slice() {
        [one] => format!("{one} is the only one on it"),
        all => format!(
            "which one isn't clear unless they name one of {}: ask them in one line, never pick one yourself",
            all.join(", ")
        ),
    };
    let text = format!(
        "[mockup] The user typed on round {round}'s card of the mockup {} ({wid}), in their own words: \"{told}\". If they mean to go ahead with one, `brigadier mockup --use <letter> --of {wid}` ({what}); {which}. If they mean a change, pass their words on with `brigadier mockup --note \"<their words>\" --of {wid}`, and the next round is drawn from them. Never build it yourself. Answer anything they ask, then end your turn with one line saying what happens next.",
        m.title
    );
    crate::control::tell(data, lead, &crate::control::new_cid(), &text, true);
    Ok(json!({"ok": true, "message": "Your words went to the lead."}))
}

/// A report's reply names what's left of the round, so the worker draws the card's count, not one
/// its brief said; all in, it ends its turn instead of waiting.
pub(super) fn next(round: &Round) -> String {
    let left: Vec<&str> = (round.variants.iter())
        .filter(|v| !v.drawn() && !v.dismissed && !v.over())
        .map(|v| v.letter.as_str())
        .collect();
    if left.is_empty() {
        return " Every variant is in: end your turn now. The user's notes and pick come as new messages; never sleep or poll for them.".into();
    }
    format!(
        " The user picked {}: draw and report {} next, whatever your brief said, then end your turn.",
        round.variants.len(),
        left.join(" and ")
    )
}

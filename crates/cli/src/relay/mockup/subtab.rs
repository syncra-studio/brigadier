//! The Mockup tab's sub-tabs' ops [mockup-rebuild D13, D16 flow 11, 26–28]: a variant's sub-tab
//! seen, a variant dismissed with its ✕ (its worker stops drawing it or removes it), and End
//! mockup from the tab's menu, which stops its worker. And notes on the pick, after Use.

use super::tab::{message, none, parts};
use super::*;
use brigadier_core::mockup::{Mockup, Role, Shown, State};

/// `mockup <wid> seen <session> <news>` · `saw <session> <round> <letter>` · `dismiss <round>
/// <letter>` · `end`.
pub(super) fn op(data: &Path, wid: &str, args: &[String]) -> io::Result<Value> {
    let arg = |i: usize| args.get(i).map_or("", String::as_str);
    match arg(2) {
        "end" => return end(data, wid, true),
        "seen" => return seen(data, wid, arg(3), arg(4).parse().unwrap_or(0)),
        _ => {}
    }
    let (session, at) = if arg(2) == "saw" {
        (arg(3), 4)
    } else {
        ("", 3)
    };
    let n: usize = arg(at).parse().map_err(|_| io::Error::other("round"))?;
    let letter = arg(at + 1).to_string();
    let _one = WRITING.lock().unwrap();
    let mut m = state(data, wid).ok_or_else(none)?;
    let last = m.rounds.len();
    let v = (m.rounds.get_mut(n.wrapping_sub(1)).into_iter())
        .flat_map(|r| r.variants.iter_mut())
        .find(|v| v.letter == letter)
        .ok_or_else(none)?;
    if arg(2) == "saw" {
        core::check_id(session)?;
        if v.state != State::Ready || v.seen.iter().any(|s| s == session) {
            return Ok(json!({"ok": true}));
        }
        v.seen.push(session.into());
        save(data, &mut m)?;
        return Ok(json!({"ok": true}));
    }
    // Only the newest round's, before a pick: an older round and a picked one stay as they were.
    if n != last || m.pick.is_some() || v.dismissed {
        return Ok(json!({"ok": false, "error": "invalid", "message": "Not now."}));
    }
    let drawn = v.drawn() || v.refused();
    (v.dismissed, v.closed) = (true, true);
    let was = m.rounds[n - 1].asked.is_some();
    let text = if drawn {
        format!(
            "[mockup] The user dismissed variant {letter} of round {n}: delete its page and its code, and don't report it again."
        )
    } else {
        format!(
            "[mockup] The user stopped variant {letter} of round {n} while it was drawn: stop drawing it, delete what you made of it, and don't report it."
        )
    };
    // With the others in, the round is ready without it; one ready already has its card redrawn.
    if m.all_in() && m.rounds[n - 1].variants.iter().any(|v| v.drawn()) {
        if !was {
            m.news = brigadier_frames::log::now_ms();
        }
        ready(data, wid, &mut m, n, false);
    }
    save(data, &mut m)?;
    drop(_one);
    let at = brigadier_frames::log::now_ms();
    check::tell(
        data,
        wid,
        &format!("mockup-dismiss-{n}-{letter}-{at}"),
        &text,
    );
    Ok(json!({"ok": true}))
}

/// Marks any `Status::Offered` mockup records whose offer card was dropped by a rewind as ended so
/// future `brigadier mockup` offers in the session are never wedged.
pub(crate) fn dismiss_offered(data: &Path, id: &str, active_cards: &[String]) {
    let lead = core::session_dir(data, id);
    let _one = WRITING.lock().unwrap();
    for mut m in record::all(&lead) {
        if m.status != Status::Offered {
            continue;
        }
        let req = format!("{OFFER}{}", m.id);
        if !active_cards.iter().any(|c| c == &req) {
            m.status = Status::Ended;
            settle_cards(&mut m, 0, "Rewound");
            let _ = save(data, &mut m);
        }
    }
}

/// End mockup: it reads ended everywhere, its cards stop asking and its worker stops; its pictures
/// stay, so it can be looked back at. `user`: the user's End, which its lead hears; a rewind's
/// isn't, as the thread it would speak of is gone.
pub(crate) fn end(data: &Path, wid: &str, user: bool) -> io::Result<Value> {
    {
        let _one = WRITING.lock().unwrap();
        let mut m = state(data, wid).ok_or_else(none)?;
        m.status = Status::Ended;
        let rounds = m.rounds.len();
        settle_cards(&mut m, rounds, "Ended");
        save(data, &mut m)?;
        // Its lead hears it with its next input, so the user's next words aren't taken as notes.
        if user {
            let text = format!(
                "[mockup] The user ended the mockup {} ({wid}): nothing more goes to it, so no `brigadier mockup --note` or `--use` on it. What the user asks next is a request to you.",
                m.title
            );
            let _ = workers::told_notice(data, &m.lead, wid, "mockup-ended", &text);
        }
    }
    if let Some(l) = workers::link(data, wid) {
        let args = ["workers", &l.parent, "stop", wid].map(String::from);
        // A worker that already finished has nothing to stop; one still at work is told, so End can be tried again.
        if let Err(e) = workers::run(data, &args) {
            eprintln!("brigadierd: ending mockup {wid}: {e}");
            if workers::working(data, &l.parent).iter().any(|w| w == wid) {
                return Err(e);
            }
        }
    }
    Ok(json!({"ok": true}))
}

/// Session `id`'s tab showed it up to `news`: its dot and its row's go.
fn seen(data: &Path, wid: &str, id: &str, news: u64) -> io::Result<Value> {
    core::check_id(id)?;
    let _one = WRITING.lock().unwrap();
    let mut m = state(data, wid).ok_or_else(none)?;
    let role = if m.lead == id {
        Role::Lead
    } else {
        Role::Reuse
    };
    match m.sessions.iter_mut().find(|s| s.id == id) {
        Some(s) if s.seen >= news => return Ok(json!({"ok": true})),
        Some(s) => s.seen = news,
        None => m.sessions.push(Shown {
            id: id.into(),
            role,
            seen: news,
        }),
    }
    save(data, &mut m)?;
    Ok(json!({"ok": true}))
}

/// Notes on the pick, while it's built or after [mockup-rebuild D49, D57]: they go to its worker as
/// fixes on the real screen, its fixture page kept matching so Point shows what's built; no new
/// round, the pick's keeps them. Called by Send under the write lock; a failed send leaves all as it was.
pub(super) fn fixes(
    data: &Path,
    wid: &str,
    was: Mockup,
    notes: &Value,
    cid: Option<&str>,
) -> io::Result<Value> {
    let no =
        |error: &str, message: &str| Ok(json!({"ok": false, "error": error, "message": message}));
    let p = was.pick.clone().ok_or_else(none)?;
    let (pins, all) = parts(data, wid, notes);
    let l = p.letter.as_str();
    let Some(head) = message(&was, p.round, &pins, all, Some(l)) else {
        return no("empty", "There are no notes to send.");
    };
    let page = match one_file(&was, p.round, l) {
        false => format!("update {l}'s fixture page in `mockup-fixtures` to match"),
        true => format!(
            "update {l}'s one HTML file to match and report it again with `brigadier mockup --round {} --variant {l} --name <its name> --file <its path>`",
            was.rounds.len()
        ),
    };
    let text = format!(
        "The user's notes on {l} as built: fix them in the real screen, and {page}, so the mockup keeps showing what's built. Report the real screen again with `brigadier mockup --real <url>` if its address changes.\n\n{head}"
    );
    let mut m = was.clone();
    let on = &mut m.rounds[p.round - 1];
    on.sent.extend(pins.iter().cloned());
    if !all.is_empty() {
        on.all = [on.all.as_str(), all].join("\n\n").trim().to_string();
    }
    if notes["keep"] != true {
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
        save(data, &mut was.clone())?;
        let why = (reply["message"].as_str().or(reply["error"].as_str())).unwrap_or("");
        let error = if reply["result"] == "refused" {
            "refused"
        } else {
            "failed"
        };
        return no(error, &format!("Couldn't send the notes: {why}"));
    }
    // Kept on the record till the lead's host takes it, as every moment's row.
    if let Some(mut m) = state(data, wid) {
        let count = pins.len() + usize::from(!all.is_empty());
        let note = json!({"event": "mockup", "phase": "notes", "id": wid, "count": count, "on": [l], "round": p.round});
        m.unsent.push(note);
        save(data, &mut m)?;
    }
    Ok(json!({"ok": true, "round": p.round}))
}

/// Pin `n` in the notes' message: its point and words, then the element it's on where the page
/// named it, its component and file:line, its HTML and its crop's file [4.21].
pub(super) fn pin(n: usize, p: &Value) -> String {
    let [x, y] = ["x", "y"].map(|k| (p[k].as_f64().unwrap_or(0.0) * 100.0).round());
    let text = p["text"].as_str().unwrap_or("").trim();
    let mut line = format!("{n}. (x: {x}%, y: {y}% of the width) {text}");
    let s = &p["spot"];
    if let Some(tag) = s["tag"].as_str() {
        let what = [s["component"].as_str(), s["source"].as_str()];
        let what: Vec<&str> = what.into_iter().flatten().collect();
        let of = if what.is_empty() {
            String::new()
        } else {
            format!(" in {}", what.join(", "))
        };
        line += &format!(
            "\n   On a <{tag}>{of}: {}",
            s["html"].as_str().unwrap_or("")
        );
    }
    if let Some(crop) = p["crop"].as_str().filter(|c| c.starts_with('/')) {
        line += &format!("\n   Its crop: {crop}");
    }
    line
}

/// The pins' crops the tab took, base64 PNG, kept as files in worker `wid`'s folder so the
/// record and the message hold their paths; one already kept stays, one unreadable goes.
pub(super) fn crops(data: &Path, wid: &str, pins: &mut [Value]) {
    let dir = core::session_dir(data, wid).join("notes");
    for p in pins {
        let id: String = (p["id"].as_str().unwrap_or("").chars())
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
            .collect();
        let Some(b64) = p["crop"].as_str().filter(|c| !c.starts_with('/')) else {
            continue;
        };
        let path = dir.join(format!("{id}.png"));
        let kept = !id.is_empty()
            && brigadier_frames::unbase64(b64).is_some_and(|png| {
                fs::create_dir_all(&dir)
                    .and_then(|_| fs::write(&path, png))
                    .is_ok()
            });
        p["crop"] = if kept {
            path.display().to_string().into()
        } else {
            Value::Null
        };
    }
}

/// Whether round `round`'s `letter` is a one-file page, so its project has no dev server: its
/// worker serves the real screen itself, and reports the page again for the mockup to follow it.
pub(super) fn one_file(m: &Mockup, round: usize, letter: &str) -> bool {
    (m.rounds.get(round - 1).and_then(|r| r.variant(letter)))
        .and_then(|v| v.url.as_deref())
        .is_some_and(|u| u.starts_with("mockup://"))
}

/// The pick's own page as the worker keeps it, and where it reports the real screen [mockup-rebuild D8, D50].
pub(super) fn built_lines(m: &Mockup, round: usize, letter: &str) -> (&'static str, &'static str) {
    let real = "Once the real screen works in the dev server, report its address with `brigadier mockup --real <url>`.";
    match one_file(m, round, letter) {
        false => (
            "fixture page working at its address in its `mockup-fixtures` folder",
            real,
        ),
        // A new direction's page, in a project that has a dev server.
        true if m.server.is_some() => ("one HTML file in a `mockup-fixtures` folder", real),
        true => (
            "one HTML file in a `mockup-fixtures` folder",
            "This project has no dev server: once the real screen works, serve it yourself, `brigadier preview real -- 'python3 -m http.server \"$PORT\" --bind 127.0.0.1'` from its folder or any static server on $PORT, and report its page with `brigadier mockup --real <url>`, so the review can open it.",
        ),
    }
}

/// The phone's Mockup sheet open on worker `wid`: it says so each minute (`hold`), and its server is
/// held as for an open tab while one is under this old [phone-polish D142].
const PHONE_HELD: &str = "mockup-phone";
const PHONE_HOLDS: Duration = Duration::from_secs(150);

pub(crate) fn phone_holds(data: &Path, wid: &str) -> bool {
    let at = fs::metadata(core::session_dir(data, wid).join(PHONE_HELD)).and_then(|m| m.modified());
    at.is_ok_and(|at| at.elapsed().is_ok_and(|e| e < PHONE_HOLDS))
}

/// `mockup <wid> hold`, the phone's sheet open; `page <round> <letter>`, a one-file variant's page
/// for its sandboxed view, as the Mac's `mockup://` serves it.
pub(super) fn phone(data: &Path, wid: &str, args: &[String]) -> io::Result<Value> {
    state(data, wid).ok_or_else(none)?;
    let dir = core::session_dir(data, wid);
    if args.get(2).map(String::as_str) == Some("hold") {
        fs::write(dir.join(PHONE_HELD), "")?;
        super::kept::pass(data, wid);
        return Ok(json!({"ok": true}));
    }
    let round: usize = args.get(3).and_then(|r| r.parse().ok()).ok_or_else(none)?;
    let letter = args.get(4).map_or("", String::as_str);
    if !LETTERS.contains(&letter) {
        return Err(none());
    }
    let html = fs::read_to_string(dir.join("mockup").join(format!("{round}-{letter}.html")));
    Ok(json!({"ok": true, "html": html.map_err(|_| none())?}))
}

/// A tab's notes as JSON, null for none, else as every tab reads them (`app/shared/mockup.ts` Notes):
/// its pins, each with its id, variant, x, y and text, and the note for all. Any other shape is
/// refused before it's read, so no write panics with the record's lock held, and no saved draft
/// breaks a tab that shows it.
pub(super) fn notes(given: Option<&String>) -> io::Result<Value> {
    let notes: Value = serde_json::from_str(given.map_or("", String::as_str))
        .map_err(|e| io::Error::other(format!("notes: {e}")))?;
    let pin = |p: &Value| {
        ["id", "variant", "text"].iter().all(|k| p[k].is_string())
            && ["x", "y"].iter().all(|k| p[k].is_number())
    };
    let pins = notes["pins"]
        .as_array()
        .is_some_and(|all| all.iter().all(pin));
    match notes.is_null() || (pins && notes["all"].is_string()) {
        true => Ok(notes),
        false => Err(io::Error::other("notes: not a tab's notes")),
    }
}

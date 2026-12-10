//! `brigadier mockup` [D2055, D2056, D2058, D2067]: the lead's card offering a mockup of a big UI
//! change before it's built, the mockup worker its Yes starts on the user's "Mockups" job, else
//! "Write code" [D555],
//! and that worker's reports of its variants and of the real screen. All of it is one record
//! (`core::mockup`) in the lead's folder, born with the offer [mockup-rebuild D7].

use crate::agent::refuse;
use crate::{owner, workers};
use brigadier_core::mockup::{
    self as record, Card, CardKind, Doing, Kind, Mockup, Reuse, Role, Shown, Status, Step,
};
use brigadier_core::{self as core};
use brigadier_frames::lock_held;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Sender};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime};

mod asks;
mod check;
mod flow;
mod kept;
mod offer;
mod review;
mod serve;
mod subtab;
mod tab;
mod which;
mod words;
pub use kept::Watch;
use kept::*;
pub(crate) use kept::{pass, state};
pub(crate) use offer::answered;
use offer::*;
pub(crate) use review::{
    asked, asking, brief_line, drove, fixtures, mirror, taken, triage_line, unswitched,
};
pub(crate) use subtab::{dismiss_offered, end, phone_holds};
pub(crate) use tab::{deleted, halted, run as app};
use words::*;
/// A round's letters: at most 6 variants a round [mockup-rebuild D16 flow 5].
pub(crate) const LETTERS: [&str; 6] = ["A", "B", "C", "D", "E", "F"];

pub(crate) const SKIP: &str = "Skip, build it";
/// A round card's buttons: a direction's draws its flow, any other's builds.
const GO: &str = "Go with";
const BUILD: &str = "Build";

/// The longest --title, so the tab and the rows hold it.
const TITLE_MAX: usize = 36;

/// The lead's card asking for a round's pick: `mockup-pick-<worker>-<round>`.
const PICK: &str = "mockup-pick-";

/// A session's newest mockup news it hasn't seen in the mockup's tab: its row's blue dot.
pub(crate) const NEWS: &str = "mockup-news";
/// There while a mockup it shows is at work: its row says working though its lead is idle.
pub(crate) const BUSY: &str = "mockup-busy";

/// One write of a mockup at a time: the worker's reports, the tab's ops and the daemon's pass.
static WRITING: Mutex<()> = Mutex::new(());

/// `brigadier mockup …` for session `me`: a mockup worker's report, else the lead's offer.
pub(super) fn run(
    data: &Path,
    me: &str,
    what: Option<&str>,
    value: &dyn Fn(&str) -> Option<String>,
    here: &dyn Fn() -> bool,
) -> Value {
    if what == Some("status") {
        return status(data, me, value("--of"));
    }
    if state(data, me).is_some() || older(data, me) {
        return report(data, me, value).unwrap_or_else(|e| refuse(&e.to_string()));
    }
    if let Some(letter) = value("--use") {
        return which::use_(data, me, letter.trim(), value).unwrap_or_else(|e| refuse(&e));
    }
    if let Some(note) = value("--note") {
        return which::note(data, me, note.trim(), value).unwrap_or_else(|e| refuse(&e));
    }
    let reports = [
        "--round",
        "--variant",
        "--name",
        "--why",
        "--url",
        "--file",
        "--shot",
        "--real",
        "--doing",
    ];
    if reports.iter().any(|k| value(k).is_some()) {
        return refuse("Only a mockup worker reports variants.");
    }
    if crate::overnight::of(data, me).is_some() {
        return refuse("The user is away overnight: decide the look yourself and build it.");
    }
    let Some(what) = what.map(str::trim).filter(|w| !w.is_empty()) else {
        return refuse("`brigadier mockup` needs the change, in quotes.");
    };
    if workers::link(data, me).is_some() {
        return refuse(
            "Only the user's own chat offers a mockup. Say in your result that this change wants one.",
        );
    }
    // It names the tab, the worker, the card and the rows.
    // Its name is the lead's, never its words cut at a length.
    let title = match value("--title").map(|t| core::title::clean(&t)) {
        None => {
            return refuse(
                "Give --title, the feature's short name in two or three words (\"Notes empty state\").",
            );
        }
        Some(Ok(t)) if t.chars().count() <= TITLE_MAX => t,
        Some(_) => return refuse("--title takes two or three words."),
    };
    // One mockup per change: the user's words on an open one go to it as a note.
    let lead = core::session_dir(data, me);
    let all = record::all(&lead);
    if value("--another").is_none()
        && let Some(open) = all.iter().find(|m| m.open())
    {
        let wid = open.worker.as_deref().unwrap_or("");
        return refuse(&format!(
            "The mockup {} ({wid}) is still open: pass the user's words to it with `brigadier mockup --note \"<their words>\" --of {wid}`, or add --another if this is a different change.",
            open.title
        ));
    }
    // A card still up: its pick starts the mockup, so a second call never makes a second record.
    if let Some(up) = (all.iter()).find(|m| m.status == Status::Offered && !answered_offer(m)) {
        return refuse(&format!(
            "The user's \"Want a mockup first?\" card for {} is still up: their pick comes as a message, maybe before your reply is in, so don't tell them to pick. End your turn.",
            up.title
        ));
    }
    let refs = match refs(data, me, value("--ref")) {
        Ok(r) => r,
        Err(e) => return refuse(&e),
    };
    let mut base = Mockup {
        lead: me.into(),
        title,
        what: what.into(),
        kind: match value("--direction") {
            Some(_) => Kind::Direction,
            None => Kind::App,
        },
        said: said(data, me),
        refs,
        ..Mockup::default()
    };
    // The user's message names the count: no card, it starts now.
    let count = match value("--count").map(|n| n.trim().parse::<usize>()) {
        None => None,
        Some(Ok(n @ 1..=6)) => Some(n),
        Some(_) => return refuse("--count takes 1 to 6: at most 6 variants a round."),
    };
    // An immediate start offers no other mockup: --reuse is the card's alone.
    let reuse = match value("--reuse").filter(|_| count.is_none()) {
        Some(s) => match which::one(data, &s, value("--of"), false) {
            Ok(w) => Some(Reuse {
                session: s,
                worker: w,
            }),
            Err(e) => return refuse(&e),
        },
        None => None,
    };
    let taken = carry(&lead, all, &mut base, value("--answer").as_deref());
    match count {
        Some(n) => begin(data, me, base, n, &taken),
        None => offer(data, me, base, reuse, here, &taken),
    }
}

/// A mockup worker's report: a variant of the round it draws, by letter, or the real screen once
/// the pick is wired in. A round that's over keeps its variants as they were.
fn report(data: &Path, me: &str, value: &dyn Fn(&str) -> Option<String>) -> io::Result<Value> {
    let no = |m: String| Ok(refuse(&m));
    let _one = WRITING.lock().unwrap();
    // An older build's record (a variant's, with no rounds): nothing here takes reports.
    let Some(mut m) = state(data, me).filter(|m| !m.rounds.is_empty()) else {
        return no(
            "This mockup is from an older build of Brigadier: it takes no reports. End your turn."
                .into(),
        );
    };
    review::exclude(data, me);
    let rounds = m.rounds.len();
    // What it does now, shown while it works: alone, or with the report it goes with.
    if let Some(line) = value("--doing").filter(|d| !d.trim().is_empty()) {
        m.doing = Some(Doing {
            text: line.trim().into(),
            round: rounds,
        });
        if value("--variant").is_none() && value("--real").is_none() {
            save(data, &mut m)?;
            return Ok(json!({"ok": true, "text": "The user sees it in the mockup's tab."}));
        }
    }
    if let Some(url) = value("--real") {
        if !web(&url) {
            return no(format!(
                "--real takes the real screen's http(s) address, not {url:?}."
            ));
        }
        m.real = Some(url);
        m.news = brigadier_frames::log::now_ms();
        save(data, &mut m)?;
        return Ok(
            json!({"ok": true, "text": "Saved: the user's Try shows the real screen, and the reviewer opens it."}),
        );
    }
    if value("--round") != Some(rounds.to_string()) {
        return no(format!(
            "Report with --round {rounds}, the round you draw now; an older round stays as it was."
        ));
    }
    let letters: Vec<String> = m.rounds[rounds - 1]
        .variants
        .iter()
        .map(|v| v.letter.clone())
        .collect();
    let letter = value("--variant").unwrap_or_default();
    if !letters.contains(&letter) {
        return no(format!("--variant takes {}.", letters.join(", ")));
    }
    if m.rounds[rounds - 1]
        .variant(&letter)
        .is_some_and(|v| v.dismissed)
    {
        return no(format!(
            "The user dismissed variant {letter}: don't draw or report it."
        ));
    }
    let Some(name) = value("--name").filter(|n| !n.trim().is_empty()) else {
        return no("--name gives the variant a short name the user picks it by.".into());
    };
    // Brigadier loads the page itself before the user sees it: a picture alone can't be checked.
    let file = value("--file");
    if file.is_some() && m.server.is_some() && m.kind == Kind::App {
        return no("Brigadier runs this project's dev server: report the page on it with --url, not --file.".into());
    }
    let url = match (file, value("--url").filter(|u| web(u))) {
        (Some(f), _) => keep_page(data, me, &f, rounds, &letter)?,
        (None, Some(url)) => url,
        (None, None) => {
            return no(format!(
                "--url takes the page's http(s) address in your dev server{}, or --file the one-file page's path when the project has none: Brigadier loads it itself before the user sees it, so --shot alone isn't taken.",
                value("--url").map_or(String::new(), |u| format!(", not {u:?}"))
            ));
        }
    };
    let shot = match value("--shot") {
        Some(p) => Some(keep_shot(data, me, &p, rounds, &letter)?),
        None => None,
    };
    let round = &mut m.rounds[rounds - 1];
    let v = round
        .variants
        .iter_mut()
        .find(|v| v.letter == letter)
        .expect("checked above");
    (v.name, v.why, v.url, v.shot) = (name.trim().into(), value("--why"), Some(url.clone()), shot);
    (v.pending, v.checked, v.live) = (true, None, None);
    save(data, &mut m)?;
    drop(_one);
    let held = crate::preview::unheld(data, me, Some(url.as_str()).filter(|u| web(u)));
    let said = check::run(data, me, rounds, &letter, &url).unwrap_or_else(|| format!("Variant {letter} is in; Brigadier checks its page once its window is open, and a failure comes to you as a message."));
    let next = state(data, me).map_or(String::new(), |m| which::next(&m.rounds[rounds - 1]));
    Ok(json!({"ok": true, "text": format!("{said}{held}{next}")}))
}

/// Round `round` has every variant in: a card in the lead's chat asks the user to pick one, as the
/// tab's Use does, and the lead hears it quietly with its next input; once a round [D560]. The card
/// is marked on the round once its row is in, so a report while the lead's host is down retries it.
fn ready(data: &Path, me: &str, m: &mut Mockup, round: usize, again: bool) {
    // Ended, it asks no more: a check that comes in after End brings no card back.
    if matches!(m.status, Status::Ended) {
        return;
    }
    // Stopped, its card waits: it comes, with its row, once its worker is asked again [flow 38].
    if kept::stopped(data, me) {
        m.rounds[round - 1].asked = Some(false);
        return;
    }
    let Some(l) = workers::link(data, me) else {
        return;
    };
    // What the record says of the round: those Brigadier's check passed, and any it failed for good.
    let of = |f: fn(&record::Variant) -> bool| {
        (m.rounds[round - 1].variants.iter().filter(|v| f(v)))
            .map(|v| v.letter.as_str())
            .collect::<Vec<_>>()
            .join(", ")
    };
    let (passed, failed) = (of(record::Variant::drawn), of(record::Variant::over));
    // A round made by notes draws the variants still in the bar, not the count first asked for.
    let k = (m.rounds[round - 1].variants.iter())
        .filter(|v| v.drawn())
        .count();
    let n = match failed.as_str() {
        "" if k == 1 => "its variant, checked by Brigadier".to_string(),
        "" => format!("all {k} variants, each checked by Brigadier"),
        f => format!("{passed}, checked by Brigadier ({f} failed its check for good)"),
    };
    let text = format!(
        "Your mockup worker {} ({me}) drew {n} of round {round}: the user picks one on the card in your chat or in its tab, or says what to change: words typed on the card come to you. Yours is only what the user says in your chat: a pick, with `brigadier mockup --use <letter>`, a change to draw first (\"B, but with A's header\"), with `brigadier mockup --note \"<their words>\"`, never built by you. The pick goes to that worker, and its result comes to you once it's built. `brigadier mockup status --json` shows it.",
        l.title
    );
    let new = workers::told_notice(data, &l.parent, me, &format!("mockup-ready-{round}"), &text);
    // Each round drawn gets its row in the lead's chat [mockup-rebuild D46], sent before its card so
    // the rows keep time order; one the host didn't take waits on the record.
    let row = matches!(new, Ok(true)).then(
        || json!({"event": "mockup", "phase": "ready", "id": me, "count": m.count, "ready": round}),
    );
    let asked = m.rounds[round - 1].asked;
    // The round's card: its last one while it asks, else a new one, so a late answer to the one
    // answered can't take this.
    let had = (m.cards.iter()).filter(|c| c.round == Some(round)).count();
    let last = (m.cards.iter().rev()).find(|c| c.round == Some(round));
    let asking = last.is_some_and(|c| c.answered.is_none());
    let id = match last {
        Some(c) if asking => c.id.clone(),
        Some(_) => format!("{PICK}{me}-{round}_{}", had + 1),
        None => format!("{PICK}{me}-{round}"),
    };
    // Its card still up: drawn again over its row with the variants drawn now, one back from Ask
    // again say, so the card offers what the tab does.
    let redraw = asked == Some(true) && !again && asking;
    // Its card answered by notes folded into this round, the one drawn now: asked again.
    let folded = asked == Some(true)
        && last.is_some()
        && !asking
        && m.pick.is_none()
        && round == m.rounds.len();
    // A round from before `asked` was kept had its card go with its notice.
    if !redraw && !folded && (asked == Some(true) || (asked.is_none() && matches!(new, Ok(false))))
    {
        m.rounds[round - 1].asked = Some(true);
        m.unsent.extend(row);
        return;
    }
    if !redraw {
        m.rounds[round - 1].asked = Some(false);
    }
    // A variant that failed for good isn't offered; each one's picture is Brigadier's.
    let open = |v: &&brigadier_core::mockup::Variant| v.drawn() && !v.dismissed;
    let others = (m.rounds[round - 1].variants.iter()).filter(open).count() > 1;
    // A new direction's round: Use goes on to the whole flow in that direction, nothing built yet.
    let directions = m.rounds[round - 1].step == Some(Step::Direction);
    let options: Vec<Value> = (m.rounds[round - 1].variants.iter())
        .filter(open)
        .map(|v| {
            let (letter, name) = (&v.letter, &v.name);
            let gone = if others { ", the others' code deleted" } else { "" };
            // Each button says what it does: a direction draws its flow, anything else builds.
            let (verb, then) = match directions {
                true => (GO, "its whole flow drawn next".to_string()),
                false => (BUILD, format!("built into the app{gone}")),
            };
            json!({"label": format!("{verb} {letter}"), "description": format!("{letter} · {name}: {then}"),
                "letter": letter, "name": name, "shot": v.picture()})
        })
        .collect();
    let title = if m.title.is_empty() {
        "the mockup"
    } else {
        &m.title
    };
    let only = (m.rounds[round - 1].variants.iter())
        .find(|v| open(v))
        .filter(|_| !others);
    let what = match (directions, only) {
        (true, _) => "Which direction? Its whole flow is drawn next, nothing is built yet.".into(),
        (false, Some(v)) if m.rounds[round - 1].step == Some(Step::Flow) => {
            format!("{}'s whole flow is drawn. Build it into the app?", v.letter)
        }
        (false, Some(v)) => format!("{} is drawn. Build it into the app?", v.letter),
        (false, None) => "Which one should be built into the app?".into(),
    };
    // `field`: open from the start; its words go to the lead, who builds or passes them on.
    let item = json!({"text": what, "options": options, "multiSelect": false,
        "field": "Or say what to change"});
    // `mockup`: the card opens its tab, and shows each variant's picture as it is now.
    let request = json!({"id": id, "title": format!("{title} · round {round} is ready"), "items": [item], "held": true,
        "mockup": {"worker": me, "round": round, "title": title, "step": m.rounds[round - 1].step}});
    let mut note = json!({"event": "mockup", "phase": "asked", "id": id, "request": request});
    if redraw {
        note["replaces"] = id.clone().into();
    }
    // The host answers a note it couldn't log with ok false, not an error.
    let sent = std::cell::Cell::new(false);
    let post = || {
        if let Some(r) = &row {
            sent.set(owner::call(data, &l.parent, json!({"op": "note", "data": r})).is_ok());
        }
        owner::call(data, &l.parent, json!({"op": "note", "data": note}))
            .is_ok_and(|r| r["ok"] == true)
    };
    let gone = |s: &core::Spec| {
        core::session::retired(&s.dir).is_some() || core::projects::removing(data, s)
    };
    let done = match core::load(data, &l.parent) {
        // The lead won't come back: no more tries; the tab and the row still offer Use.
        Err(e) => e.kind() == io::ErrorKind::NotFound,
        Ok(s) if gone(&s) => true,
        // A repeat try never starts the lead's host, so a host that won't come up isn't respawned.
        Ok(s) if again || redraw => lock_held(&s.dir.join("owner.lock")) && post(),
        Ok(s) => owner::ensure(data, &s).is_ok() && post(),
    };
    if !sent.get() {
        m.unsent.extend(row);
    }
    if done {
        m.rounds[round - 1].asked = Some(true);
        if !m.cards.iter().any(|c| c.id == id) {
            m.cards.push(Card {
                id,
                kind: CardKind::Pick,
                round: Some(round),
                session: l.parent.clone(),
                answered: None,
            });
        }
    }
}

fn web(url: &str) -> bool {
    let u = url.trim().to_ascii_lowercase();
    u.starts_with("http://") || u.starts_with("https://")
}

/// A variant's screenshot, kept as one of the worker's attachments so its round keeps it and the
/// tab loads it as any attachment [D2059]; its address back.
fn keep_shot(data: &Path, me: &str, from: &str, round: usize, letter: &str) -> io::Result<String> {
    let spec = core::load(data, me)?;
    let from = Path::new(&spec.cwd).join(from);
    let png = fs::read(&from)
        .ok()
        .filter(|b| b.starts_with(b"\x89PNG"))
        .ok_or_else(|| {
            io::Error::other(format!(
                "--shot takes a PNG file; {} isn't one.",
                from.display()
            ))
        })?;
    keep_png(data, me, &round.to_string(), letter, &png)
}

/// A one-file variant's page (M5), copied into worker `me`'s folder as `mockup/<round>-<letter>.html`
/// so it goes with the worker; its `mockup://` address back, which main serves sandboxed with no
/// network. The report's time is on it, so a page reported again loads anew [mockup-rebuild D8, D14].
fn keep_page(data: &Path, me: &str, from: &str, round: usize, letter: &str) -> io::Result<String> {
    let spec = core::load(data, me)?;
    let from = Path::new(&spec.cwd).join(from);
    let html = fs::read(&from)
        .ok()
        .filter(|b| fs::metadata(&from).is_ok_and(|m| m.is_file()) && !b.is_empty())
        .ok_or_else(|| {
            io::Error::other(format!(
                "--file takes the variant's one HTML file; {} isn't one.",
                from.display()
            ))
        })?;
    let dir = core::session_dir(data, me).join("mockup");
    fs::create_dir_all(&dir)?;
    fs::write(dir.join(format!("{round}-{letter}.html")), html)?;
    let at = brigadier_frames::log::now_ms();
    Ok(format!("mockup://{me}/{round}/{letter}?{at}"))
}

/// PNG `png` kept as worker `me`'s attachment `mockup-<kind>-<letter>`; its address back.
fn keep_png(data: &Path, me: &str, kind: &str, letter: &str, png: &[u8]) -> io::Result<String> {
    let id = format!("mockup-{kind}-{letter}");
    let to = core::session_dir(data, me).join("attachments").join(&id);
    fs::create_dir_all(&to)?;
    core::write_atomic(&to.join(format!("{letter}.png")), png)?;
    // A variant reported again is another address, so no page keeps its old picture.
    let at = brigadier_frames::log::now_ms();
    Ok(format!("/attachment/{me}/{id}?v={at}"))
}

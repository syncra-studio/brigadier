//! A worker's asks go to its parent agent alone, the old app's way [D119, D126, D131]: its
//! questions, and its approvals unless both run on Ask. Each is written once as a result is, so it
//! reaches the parent the same way: the parent's own `brigadier wait`, or between its turns, waking
//! it. The parent answers with `brigadier send <id> --allow`, `--deny "<reason>"` or its answer as
//! the message; the user sees no card, and the worker's thread shows the ask and the answer.

mod left;
mod notes;
mod quiet;
pub(crate) use left::{bring_back, ready as built_goes, unbuilt, worktree};
pub(crate) use notes::{board_notice, told_review_long};

use super::result::{Res, open, path_of};
use super::write_json;
use super::{Link, family_lock, link, place, record, save};
use crate::agent::refuse;
use crate::{control, owner};
use brigadier_core::{self as core};
use brigadier_frames::log;
use serde_json::{Value, json};
use std::io;
use std::path::Path;

/// The worker's request with this id, while it waits on its parent; with `user`, one waiting on the
/// user too, which the parent may pass their own answer to. A card its ended turn left up still
/// waits (`kept`) [D69].
pub(super) fn waiting(
    data: &Path,
    wid: &str,
    id: Option<&str>,
    user: bool,
) -> Option<(String, Value)> {
    let f = core::fold(&core::session_dir(data, wid), true).ok()?.fold;
    let asks = f.turn.iter().flat_map(|t| &t.asks).chain(&f.kept);
    let to = |r: &Value| r["to"] == "parent" || user && r["to"].is_null();
    let found = asks
        .filter(|(k, r)| to(r) && id.is_none_or(|id| id == k.as_str()))
        .min_by_key(|(_, r)| r["to"] != "parent");
    found.map(|(k, r)| (k.clone(), r.clone()))
}

pub(super) fn waits(data: &Path, wid: &str, id: &str) -> bool {
    let f = core::fold(&core::session_dir(data, wid), true)
        .ok()
        .map(|f| f.fold);
    // An ask on its parent, or on the user, which its parent was told (`told_user`); a kept card's too.
    waiting(data, wid, Some(id), true).is_some()
        || (f.as_ref().and_then(|f| f.hold.as_ref()))
            .is_some_and(|h| h["id"] == id || h["told"] == id)
}

/// The daemon's pass for a session whose turn waits on Brigadier's side: a worker's ask written
/// for its parent, or a held plan's review started [§6].
pub(super) fn pass(data: &Path, id: &str, row: &Value) {
    // Or a card its ended turn left up, with its ask not yet written [D69].
    if row["state"] == "asking" || row["mark"] == "needs" || row["worker"]["asks"] == true {
        let _ = asked(data, id);
    }
    if let Some(request) = row["reason"]["review"].as_str() {
        super::review::plan_held(data, id, request);
    }
    super::review::plan_gone(data, id);
    if !row["worker"].is_null() {
        user_waits(data, id, row["worker"]["kind"] == "needsYou");
        left::pass(data, id, row);
        notes::milestones(data, id, row);
    } else {
        quiet::pass(data, id, row);
        // A test copy whose app was closed leaves its daemon; a worker's goes as its task ends.
        let copy = |j: &Value| !j["copy"].is_null();
        if row["running"] != true
            && (row["background"].as_array()).is_some_and(|l| l.iter().any(copy))
        {
            let dir = core::session_dir(data, id);
            std::thread::spawn(move || crate::preview::end_all(&dir, true));
        }
    }
}

/// Worker `wid` began or stopped waiting on the user: its parent's log says so once (its record's
/// `waits` is what it was last told), and the parent's block waits with it, that time waited [D551].
fn user_waits(data: &Path, wid: &str, waits: bool) {
    let Some(l) = link(data, wid) else {
        return;
    };
    let Some(told) = record(data, &l.parent, wid) else {
        return;
    };
    // Each request on the user its parent hears of once, a second one too while it still waits.
    if waits {
        let _ = told_user(data, &l, wid);
    }
    if told.waits == waits {
        return;
    }
    let phase = if waits { "waits" } else { "waited" };
    let note = json!({"op": "note", "data": {"event": "worker", "phase": phase, "ids": [wid]}});
    if owner::call(data, &l.parent, note).is_err() {
        return;
    }
    // Read again under the family's lock, so a hold answered meanwhile isn't written back.
    let Ok(_family) = family_lock(data, &place(data, wid).0) else {
        return;
    };
    if let Some(mut r) = record(data, &l.parent, wid) {
        r.waits = waits;
        let _ = save(data, &l.parent, &r);
    }
}

/// Tells worker `wid`'s parent once per request that only the user can answer it (both on Ask), so
/// it doesn't wait for an ask that never comes [D83]. Not a turn the user started in it, nor a hold
/// (`told_held` says that).
fn told_user(data: &Path, l: &super::Link, wid: &str) -> io::Result<()> {
    let f = core::fold(&core::session_dir(data, wid), true)?.fold;
    if f.hold.is_some() || f.turn.as_ref().is_some_and(|t| t.direct) {
        return Ok(());
    }
    // A card its ended turn left up too, so a relayed answer finds its record [D69].
    let mut asks = f.turn.iter().flat_map(|t| &t.asks).chain(&f.kept);
    let Some(id) = asks.find_map(|(k, r)| r["to"].is_null().then_some(k)) else {
        return Ok(());
    };
    let turn = f.turn.as_ref().map_or("", |t| t.id.as_str());
    match for_user(data, &l.parent, wid) {
        Some(text) => write(data, l, wid, (id, id, W), text, turn),
        None => Ok(()),
    }
}

/// Writes the first request worker `wid` waits on its parent for, if it has none yet.
pub(crate) fn asked(data: &Path, wid: &str) -> io::Result<()> {
    let Some(l) = link(data, wid) else {
        return Ok(());
    };
    let f = core::fold(&core::session_dir(data, wid), true)?.fold;
    let turn = f.turn.as_ref().map_or("", |t| t.id.as_str());
    // One at a time, the one `answer` settles, so the parent's reply is for the ask it read.
    match waiting(data, wid, None, false) {
        Some((id, r)) => write(
            data,
            &l,
            wid,
            (&id, &id, W),
            said(&l.title, (wid, &id), &r),
            turn,
        ),
        None => Ok(()),
    }
}

/// Writes worker `wid`'s note `mid` (its `brigadier send` to its lead) for its lead, as its asks
/// are, but never stale: nothing answers it [D48, D65 Q2].
pub(crate) fn tell_lead(data: &Path, wid: &str, mid: &str, text: &str) -> io::Result<()> {
    let Some(l) = link(data, wid) else {
        return Ok(());
    };
    let turn = core::fold(&core::session_dir(data, wid), true)?.fold;
    let turn = turn.turn.as_ref().map_or(String::new(), |t| t.id.clone());
    let text = format!(
        "Worker {} ({wid}) tells you:\n{text}\n\nOnly you see this, never the user. It waits for no reply: go on with what you were doing.",
        l.title
    );
    // It names no ask, so it never goes stale (`fresh`).
    write(data, &l, wid, (mid, "", W), text, &turn)
}

/// Lead `me`'s words to worker `wid`, as the user's (`user`) only once the user's own words reached
/// it after `wid` asked it, that `request` where it answers one (proposed) [N6, D65 Q5].
pub(crate) fn relay(
    data: &Path,
    me: &str,
    wid: &str,
    request: Option<&str>,
    text: &str,
    user: bool,
) -> Result<String, Value> {
    if !user {
        return Ok(text.into());
    }
    if text.trim().is_empty() {
        return Err(refuse("Give the user's answer: --user \"<their answer>\"."));
    }
    let asked = (super::result::all(data, me).into_iter())
        .filter(|(_, r)| r.wid == wid && r.how == "asks" && !r.turn.is_empty())
        .filter(|(_, r)| request.is_none_or(|q| q == r.turn))
        .map(|(_, r)| r.at)
        .max();
    let heard = core::fold(&core::session_dir(data, me), true).map_or(0, |f| f.fold.heard);
    match asked.is_some_and(|at| heard > at) {
        true => Ok(format!("{}{text}", core::fold::RELAYED)),
        false => Err(refuse(
            "Only the user's own answer goes as theirs: ask them first, then send it with --user.",
        )),
    }
}

/// Whether worker `wid` works on its parent's Mockups board: its page is the board's,
/// never a code review of its own. A builder joins the board itself, so its brief doesn't say so.
pub(super) fn boarded(data: &Path, l: &Link, wid: &str) -> bool {
    l.asked["board"].is_string()
        || core::board::read(&core::session_dir(data, &l.parent))
            .is_some_and(|b| b.having(wid).is_some())
}

/// Tells worker `wid`'s parent once that its row is out and the user decides (`why`: "Quick's
/// models are at their limit, resets 15:10"); the parent keeps working [D2028, D342]. A Mockups
/// board's agent isn't told of: the board shows it waiting, and its row opens its card.
pub(crate) fn told_held(data: &Path, wid: &str, id: &str, why: &str) -> io::Result<()> {
    let Some(l) = link(data, wid).filter(|l| !boarded(data, l, wid)) else {
        return Ok(());
    };
    let text = format!(
        "Worker {} ({wid}) is held: {why}. Only the user settles it, on its card; go on with your work, its result comes to you when it runs.",
        l.title
    );
    write(data, &l, wid, (id, id, W), text, "")
}

/// Tells worker `wid`'s parent once when a review stays in the same state with nothing running so
/// it never waits in silence.
pub(crate) fn told_review_stuck(
    data: &Path,
    wid: &str,
    id: &str,
    state: &str,
    by: &str,
    mins: u64,
) -> io::Result<()> {
    let Some(l) = link(data, wid) else {
        return Ok(());
    };
    let who = if by.is_empty() {
        String::new()
    } else {
        format!(" by {by}")
    };
    let text = format!(
        "Worker {} ({wid}) has been stuck in review ({state}{who}) for {mins} min with nothing running; its result has not been delivered. Inspect with `brigadier read {wid}` or stop it with `brigadier stop {wid}`.",
        l.title
    );
    write(data, &l, wid, (id, "", W), text, "")
}

/// One ask's record in the parent's results, once: its file's id, the ask it names and its state:
/// only a "written" one goes to the parent; a "noted" one only marks it said.
pub(super) fn write(
    data: &Path,
    l: &super::Link,
    wid: &str,
    (id, ask, state): (&str, &str, &str),
    text: String,
    turn: &str,
) -> io::Result<()> {
    let path = path_of(data, &l.parent, wid, &id.replace(['/', '.'], "_"));
    if path.exists() {
        return Ok(());
    }
    let res = Res {
        id: format!(
            "r{}",
            brigadier_frames::system::uuid()[..13].replace('-', "")
        ),
        wid: wid.into(),
        turn: ask.into(),
        how: "asks".into(),
        text,
        at: log::now_ms(),
        state: state.into(),
        ended: false,
        hop: crate::peers::hop_of(data, wid, turn),
        merge: String::new(),
        going: String::new(),
        refused: String::new(),
        end: 0,
    };
    core::mkdir_in(data, &l.parent, "results")?;
    write_json(&path, &res)?;
    if state == "written" {
        open(data, &l.parent);
    }
    Ok(())
}

/// A result for the parent to read.
const W: &str = "written";

/// Where a lead's answer is refused, the way on, never the user's settings [D69].
const ALONE: &str = "Run that command alone, not chained; if it's still refused, tell the user so, never to change their permission settings.";

/// What the parent reads: what its worker asks and how to answer that request.
fn said(title: &str, (wid, id): (&str, &str), r: &Value) -> String {
    let field = |k: &str| r[k].as_str().unwrap_or("").trim().to_string();
    let mut text = match r["items"].as_array() {
        Some(items) => {
            let mut t = format!("Worker {title} ({wid}) asks you:\n");
            for q in items {
                t += &format!("- {}\n", q["text"].as_str().unwrap_or(""));
                for o in q["options"].as_array().into_iter().flatten() {
                    let (label, why) = (
                        o["label"].as_str().unwrap_or(""),
                        o["description"].as_str().unwrap_or(""),
                    );
                    t += &format!(
                        "    · {label}{}\n",
                        if why.is_empty() {
                            String::new()
                        } else {
                            format!(": {why}")
                        }
                    );
                }
            }
            t + &format!(
                "\nAnswer it from its brief, the user's words and the code: `brigadier send {wid}#{id} \"<your answer>\"`. Only if just the user can answer, ask them with your tool for asking the user (no reply of yours here is shown), then pass their answer on as theirs: `brigadier send {wid}#{id} --user \"<their answer>\"`."
            )
        }
        None if r["action"] == "plan" => {
            let mut t = format!(
                "Worker {title} ({wid}) asks to build this plan:\n{}\n",
                field("body")
            );
            if !field("reviewed").is_empty() {
                t += &format!("{}.\n", field("reviewed"));
            }
            t + &format!(
                "\nJudge it against its brief and the user's words: `brigadier send {wid}#{id} --allow` builds it; `brigadier send {wid}#{id} \"<what to change>\"` keeps it planning, and its agent reads your words (add `--user` to pass the user's own answer on)."
            )
        }
        None => {
            let mut t = format!(
                "Worker {title} ({wid}) asks for permission ({}):\n  {}\n",
                field("action"),
                subject(r)
            );
            if !field("reason").is_empty() {
                t += &format!("Why: {}\n", field("reason"));
            }
            if r["grant"]["scope"] == "site" {
                t += &format!(
                    "A yes covers {} for the rest of this job: its scripts, clicks, typing, keys, deletes and sends. Paying and cards always ask; passwords, codes and sign-in still ask at Ask.\n",
                    r["grant"]["pattern"].as_str().unwrap_or("")
                );
            }
            t + &format!(
                "\nJudge it yourself against its brief and the user's words: `brigadier send {wid}#{id} --allow`, or `brigadier send {wid}#{id} --deny \"<reason>\"`, which its agent reads (add `--user` to pass the user's own answer on). {ALONE}"
            )
        }
    };
    // It reaches a busy lead inside its turn, no turn of its own to end [D48].
    text += "\nOnly you see this, never the user, and the worker waits for you. Tell the user nothing of it: answer it, then go on with what you were doing; if you were waiting on it, wait again.";
    text
}

/// What an approval is for: its command, host, paths or input.
fn subject(r: &Value) -> String {
    let field = |k: &str| r[k].as_str().unwrap_or("").trim().to_string();
    let paths = (r["paths"].as_array().into_iter().flatten())
        .filter_map(Value::as_str)
        .collect::<Vec<_>>()
        .join(", ");
    [field("command"), field("host"), paths, field("input")]
        .into_iter()
        .find(|w| !w.is_empty())
        .unwrap_or_default()
}

/// What session `id` waits on its user for, as a `wait` on it says: only the user answers it [D126].
/// Only `me`'s own worker's result comes to `me` by itself.
pub fn for_user(data: &Path, me: &str, id: &str) -> Option<String> {
    let f = core::fold(&core::session_dir(data, id), true).ok()?.fold;
    let next = match link(data, id).is_some_and(|l| l.parent == me) {
        true => "End your turn: its result comes to you when it's done.".to_string(),
        false => {
            format!(
                "Nothing from it comes to you by itself: `brigadier wait {id}` once they answered."
            )
        }
    };
    if let Some(h) = &f.hold {
        return Some(format!(
            "{id} is held: {}. Only the user can choose, on its card. {next}",
            h["why"].as_str().unwrap_or("")
        ));
    }
    let asks = f.turn.iter().flat_map(|t| &t.asks).chain(&f.kept);
    let (k, r) = asks.into_iter().find(|(_, r)| r["to"].is_null())?;
    let what = match r["items"].is_array() {
        true => "to answer its question".to_string(),
        false => format!(
            "to approve ({}): {}",
            r["action"].as_str().unwrap_or(""),
            subject(r)
        ),
    };
    let on = match r["items"].is_array() {
        true => format!("`brigadier send {id}#{k} --user \"<their answer>\"`"),
        false => format!(
            "`brigadier send {id}#{k} --allow --user` or `--deny \"<their reason>\" --user`"
        ),
    };
    Some(format!(
        "{id} waits for the user {what}\nOnly the user can answer it: on its card, or by telling you, after which you pass their own answer on: {on}. {ALONE} {next}"
    ))
}

/// Whether worker `wid` of `me` waits on `me` for an answer; with `user`, or on the user.
pub fn asks_parent(data: &Path, me: &str, wid: &str, user: bool) -> bool {
    link(data, wid).is_some_and(|l| l.parent == me) && waiting(data, wid, None, user).is_some()
}

/// `brigadier send <wid>#<request> --allow | --deny "<reason>" | [--user] "<answer>"` from its
/// parent: answers that request through the worker's CLI's own channel, as the parent's, never
/// another, and refuses with none named [D131]. The answer says whose it is: its lead's, or the
/// user's relayed (`user`), which may also answer a card that waits on the user [N6, D69].
pub fn answer(
    data: &Path,
    me: &str,
    (wid, request): (&str, Option<&str>),
    allow: bool,
    deny: Option<&str>,
    text: &str,
    user: bool,
) -> Value {
    if link(data, wid).is_none_or(|l| l.parent != me) {
        return refuse("You can answer only your own workers.");
    }
    let Some((id, r)) = waiting(data, wid, request, user) else {
        let gone = || match request {
            Some(_) => format!("{wid} doesn't wait for that answer any more."),
            None => format!("{wid} isn't waiting on you."),
        };
        return refuse(&for_user(data, me, wid).unwrap_or_else(gone));
    };
    // With no request named, the way to name it is all it says.
    let named = request.is_some();
    // A yes or no passed on needs no words of its own; the user's having spoken since is checked.
    let said = match (allow, deny) {
        (true, None) if text.trim().is_empty() => "yes",
        (false, Some(why)) if text.trim().is_empty() => why,
        _ => text,
    };
    let by = if user { "relayed" } else { "parent" };
    let text = match relay(data, me, wid, Some(&id), said, user) {
        Ok(_) if user && (allow || deny.is_some()) => String::new(),
        Err(no) => return no,
        Ok(t) if user || t.trim().is_empty() => t,
        Ok(t) => format!("{}{t}", core::thread::FROM_LEAD),
    };
    let text = text.as_str();
    let (question, plan) = (r["items"].is_array(), r["action"] == "plan");
    let reply = match (question || plan, allow && named, deny.filter(|_| named)) {
        (true, false, None) if named && !text.trim().is_empty() => {
            control::reply(data, wid, &id, text, "parent")
        }
        (true, true, None) if plan => control::answer_as(data, wid, &id, "allow", None, by),
        (true, false, Some(why)) if plan && user => {
            control::answer_as(data, wid, &id, "deny", Some(why), by)
        }
        (true, ..) if plan => {
            return refuse(&format!(
                "{wid} asks to build its plan: `brigadier send {wid}#{id} --allow`, or reply with what to change, `brigadier send {wid}#{id} \"<what to change>\"`."
            ));
        }
        (true, ..) => {
            return refuse(&format!(
                "{wid} asks a question: answer it with `brigadier send {wid}#{id} \"<your answer>\"`."
            ));
        }
        // A browser ask's yes holds for its site for the rest of the job (asks.rs in browser/hub);
        // the user's passed on, for that call only, as they gave no more.
        (false, true, None) if !user && r["grant"]["scope"] == "site" => {
            control::answer_as(data, wid, &id, "allowSession", None, by)
        }
        (false, true, None) => control::answer_as(data, wid, &id, "allow", None, by),
        (false, false, Some(why)) => control::answer_as(data, wid, &id, "deny", Some(why), by),
        (false, ..) if user => {
            return refuse(&format!(
                "{wid} asks for permission: pass the user's yes with `brigadier send {wid}#{id} --allow --user`, or their no with `--deny \"<their reason>\" --user`."
            ));
        }
        (false, ..) => {
            return refuse(&format!(
                "{wid} asks for permission: `brigadier send {wid}#{id} --allow`, or `--deny \"<reason>\"`."
            ));
        }
    };
    match reply {
        Ok(Some(r)) if r["result"] != "refused" => {
            json!({"ok": true, "text": format!("Sent to {wid}.")})
        }
        Ok(Some(r)) => refuse(&format!(
            "{wid} couldn't take it: {}.",
            r["error"].as_str().unwrap_or("refused")
        )),
        Ok(None) => refuse(&format!("{wid} isn't waiting on you.")),
        Err(e) => refuse(&e.to_string()),
    }
}

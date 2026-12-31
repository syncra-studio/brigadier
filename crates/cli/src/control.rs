//! What reaches a running turn besides a message [D159]: an answer to one of its requests, a steer,
//! a stop, each an input with a command id through the adapter's channel, logged and marked
//! delivered as a message is; one never proven delivered stays uncertain, never resent [D60, D82].

use crate::{attach::book::unsent, call_fn, child, flag, has, owner, rewind, workers};
use brigadier_core::adapters::{self, Delivery};
use brigadier_core::fold::{self, Fold};
use brigadier_core::message::answers::{Answers, answers as answers_of};
use brigadier_core::{self as core, Spec, as_run};
use brigadier_frames::{log, procs};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};
use std::{io, process, thread};

mod given;
mod going;
mod level;
mod origin;
mod steer;
use given::{beside, with};
pub(crate) use going::{Going, enter};
pub use going::{hush, repeats};
pub use level::level;
pub(crate) use level::{held_level, live, relevel};
pub use steer::{steer_as, steer_turn, tell, tell_or};

pub(crate) fn refused(error: &str, why: Value) -> Value {
    json!({"ok": false, "result": "refused", "error": error, "why": why})
}

/// Judges the session on its log, asks the adapter how `msg` reaches its agent, and sends that as
/// an input. With `exact`, the host takes it only if nothing reached the log since it was judged,
/// in the same lock as it logs it: an answer can't pass a cancel or another answer [D30, D159].
pub(crate) fn deliver(
    data: &Path,
    id: &str,
    req: Value,
    exact: bool,
    judge: impl Fn(&Fold) -> Result<Value, Value>,
) -> io::Result<Value> {
    let cid = req["cid"].as_str().unwrap_or("").to_string();
    let reply = written(data, id, req, exact, judge)?;
    Ok(core::applied(&core::session_dir(data, id), &cid, reply))
}

/// The same, back once it's written: an agent's reply that confirms it isn't waited for, so a
/// caller holding the queue's lock never holds it that long [D66].
pub(crate) fn written(
    data: &Path,
    id: &str,
    mut req: Value,
    exact: bool,
    judge: impl Fn(&Fold) -> Result<Value, Value>,
) -> io::Result<Value> {
    let spec = core::load(data, id)?;
    for _ in 0..10 {
        let Some(ping) = owner::ping(data, id).map_err(unsent)? else {
            return Ok(refused("not_running", "interrupted".into()));
        };
        let caps = ping["caps"].as_array().cloned().unwrap_or_default();
        if !caps.contains(&"control".into()) {
            return Ok(refused("host_too_old", Value::Null));
        }
        if !ping["child"].is_number() {
            return Ok(refused("not_running", "interrupted".into()));
        }
        let f = core::fold(&spec.dir, true)?;
        let msg = match judge(&f.fold) {
            Ok(msg) => msg,
            Err(refusal) => return Ok(refusal),
        };
        let backend = f.fold.backend.clone();
        let Some(a) = adapters::get(&backend) else {
            return Ok(refused("unknown_backend", backend.into()));
        };
        let run = |msg: &Value, cid: Option<&str>| {
            let mut run = as_run(&spec, &f.fold, &backend, None);
            run.cid = cid.map(String::from);
            // A steer's images, in the agent's own form [D2008].
            run.images = (msg["images"].as_array().into_iter().flatten())
                .filter_map(|p| p.as_str().map(Into::into))
                .collect();
            run.commands = msg["commands"].as_array().cloned().unwrap_or_default();
            run
        };
        let own = run(&msg, req["cid"].as_str());
        let sent = a.control(&own, &msg);
        // An answer's images lead it in the same write: they go only if it claims its request.
        let images = msg["beside"].is_object().then(|| &msg["beside"]);
        let images = images.map(|m| a.control(&run(m, Some(&new_cid())), m));
        let mut bytes = String::new();
        for part in images.into_iter().chain([sent]) {
            match part {
                Ok(Delivery::Stdin(line)) => bytes += &line,
                Err(e) => return Ok(refused("unsupported", e.into())),
            }
        }
        if req["control"]["kind"] != "interrupt" && a.acks_control(&msg) {
            req["ack"] = true.into();
        }
        req["op"] = "input".into();
        if req["origin"].is_null() {
            req["origin"] = "user".into();
        }
        req["backend"] = backend.into();
        req["bytes"] = bytes.into();
        req["spawn"] = ping["spawn"].clone();
        if exact {
            req["if_len"] = ping["len"].clone();
        }
        let reply = owner::call(data, id, req.clone())?;
        if reply["error"] != "changed" {
            crate::queue::wake::now();
            return Ok(reply);
        }
        thread::sleep(Duration::from_millis(50));
    }
    Ok(refused("busy", Value::Null))
}

/// `answer <id> <request> allow|allowSession|allowProject|deny [--reason R]` for an approval, or
/// `answer <id> <request> --answers JSON` for a question: one answer per item, null skipped, one
/// with images or files as its draft [D177], `--from` the session whose composer holds them.
pub fn answer(data: &Path, args: &[String]) -> io::Result<Value> {
    let usage = || io::Error::other(crate::USAGE);
    let id = args.get(1).ok_or_else(usage)?;
    let request = args.get(2).ok_or_else(usage)?;
    let decision = args.get(3).filter(|d| !d.starts_with("--")).cloned();
    let reason = flag(args, "--reason");
    let answers: Option<Vec<Value>> = (flag(args, "--answers").map(serde_json::from_str))
        .transpose()
        .map_err(|e| io::Error::other(format!("--answers: {e}")))?;
    let given = match &answers {
        Some(given) => {
            answers_of(data, &core::load(data, id)?, given, flag(args, "--from")).map_err(unsent)?
        }
        None => Answers::default(),
    };
    // A worker's routing hold: Rust's own question, the user's call [D2028].
    let choice = given.said.iter().find_map(Value::as_str);
    if request.starts_with("hold-") {
        let args = ["routing", "answer", id, request, choice.unwrap_or("")].map(String::from);
        return crate::routing::run(data, &args);
    }
    if let Some(raw) = &answers
        && let Some(reply) = given::late(data, id, request, raw, &given, has(args, "--behind"))?
    {
        return Ok(reply);
    }
    let control = json!({"kind": "answer", "request": request, "decision": decision, "reason": reason, "answers": answers.map(|_| &given.said)});
    answered(data, id, request, control, &given)
}

/// A worker's parent answers its approval, as the parent's (`by`), never the user's [D131].
pub fn answer_as(
    data: &Path,
    id: &str,
    request: &str,
    decision: &str,
    reason: Option<&str>,
    by: &str,
) -> io::Result<Option<Value>> {
    let control = json!({"kind": "answer", "request": request, "decision": decision, "reason": reason, "by": by});
    answered(data, id, request, control, &Answers::default()).map(Some)
}

/// A turn whose agent's own safety check gave no verdict asks the user instead: its child runs at
/// Ask for the rest of that turn, told to retry what was denied [D460], then at the session's level
/// again however it ends [D453, D455]. Each once a turn; a new child starts at the session's level.
pub fn unchecked(data: &Path, rows: &BTreeMap<String, Value>) {
    static DONE: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
    for (id, row) in rows {
        let (Some(to), Some(turn)) = (row["unchecked"][0].as_str(), row["unchecked"][1].as_str())
        else {
            continue;
        };
        if !DONE
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(format!("{id} {turn} {to}"))
        {
            continue;
        }
        let (data, id, ask) = (data.to_path_buf(), id.clone(), to == "ask");
        thread::spawn(move || {
            let relevel = || -> io::Result<()> {
                let mut spec = crate::routing::told(&data, &core::load(&data, &id)?);
                if ask {
                    spec.level = Some("ask".into());
                }
                let ping = owner::call(&data, &id, json!({"op": "ping"}))?;
                let Some(spawn) = ping["child"].is_number().then(|| ping["spawn"].as_u64()) else {
                    return Ok(());
                };
                let f = core::fold(&spec.dir, true)?;
                let call = |req| owner::call(&data, &id, req);
                core::relevel(&spec, &f.fold, Some(spawn.unwrap_or(0)), &call, &new_cid())
                    .map_err(|e| io::Error::other(e.to_string()))
            };
            if let Err(e) = relevel() {
                eprintln!("brigadierd: unchecked {id}: {e}");
            } else if ask {
                // Told in its running turn, hidden: else it may wait the "temporary error" out and
                // the card never comes [D460]. A turn that ended refuses it: nothing is sent.
                let note = "The safety check that gives this session's Auto verdicts was \
                    unavailable, so the rest of this turn asks the user to approve each action \
                    instead. Retry the denied command now, as it was.";
                if let Err(e) = steer_as(&data, &id, note, &Value::Null, None, "system", false) {
                    eprintln!("brigadierd: unchecked {id}: {e}");
                }
            }
        });
    }
}

/// What the running turn asks as `request`, or why nothing waits on it.
fn pending<'a>(f: &'a Fold, request: &str) -> Result<&'a Value, Value> {
    let asked = f.turn.as_ref().and_then(|t| t.asks.get(request));
    asked.ok_or_else(|| {
        let why = f.closed.get(request).map_or("unknown", String::as_str);
        refused("not_pending", why.into())
    })
}

fn answered(
    data: &Path,
    id: &str,
    request: &str,
    mut control: Value,
    given: &Answers,
) -> io::Result<Value> {
    if crate::cards::asks(request) {
        return crate::cards::answered(data, id, request, &control);
    }
    if request.starts_with("app-") {
        return crate::mcp::app::answered(data, id, request, &control);
    }
    let decision = control["decision"].as_str().map(String::from);
    let answers = control["answers"].as_array().cloned();
    let req = with(json!({"cid": new_cid()}), &mut control, given);
    let yes = std::cell::RefCell::new(None);
    let reply = deliver(data, id, req, true, |f| {
        let asked = pending(f, request)?;
        let wrong = |what: &str| Err(refused("invalid", what.into()));
        match asked["items"].as_array() {
            Some(items) => {
                let fits = answers.as_ref().is_some_and(|a| {
                    a.len() == items.len() && a.iter().all(|x| x.is_string() || x.is_null())
                });
                if !fits || decision.is_some() {
                    return wrong("answers");
                }
            }
            None => match decision.as_deref() {
                Some("allow") => {}
                Some("allowSession") if asked["grant"].is_object() => {}
                // The user's alone to give; the agent hears a plain yes, as Brigadier holds the list.
                Some("allowProject") if control["by"].is_null() && asked["lasting"].is_object() => {
                    let spec = core::load(data, id);
                    match spec.and_then(|spec| core::allowed::yes(data, &spec, asked)) {
                        Ok(new) => drop(yes.replace(Some(new))),
                        Err(e) => return wrong(&e.to_string()),
                    }
                }
                // A plan has no bare deny: only one with words, its reply [D177, D400].
                Some("deny") if asked["action"] != "plan" || control["reason"].is_string() => {}
                _ => return wrong("decision"),
            },
        }
        let mut msg = control.clone();
        msg["request"] = asked.clone();
        if decision.as_deref() == Some("allowProject") {
            msg["decision"] = "allow".into();
        }
        if answers.is_some() {
            msg["answers"] = given.told.clone().into();
        }
        msg["beside"] = beside(given, asked);
        Ok(msg)
    })?;
    // Kept only once the answer went in: one refused allows nothing later.
    if let Some(yes) = yes.take().filter(|_| core::went(&reply))
        && let Err(e) = core::allowed::allow(data, yes)
    {
        let why = format!("Allowed this once, but not saved for the project: {e}");
        return Ok(json!({"ok": false, "result": reply["result"], "error": why}));
    }
    Ok(reply)
}

/// Words that answer `request`, given by someone other than the user's card: a question's answer, or
/// a plan's reply [D177]; through its control channel, so agent and log agree [D159, D222]. None
/// when it no longer waits, or its agent can't take them.
pub fn reply(
    data: &Path,
    id: &str,
    request: &str,
    text: &str,
    by: &str,
) -> io::Result<Option<Value>> {
    if crate::cards::asks(request) {
        let control = json!({"kind": "answer", "request": request, "reply": text, "by": by});
        let reply = crate::cards::answered(data, id, request, &control)?;
        return Ok((reply["result"] != "refused").then_some(reply));
    }
    // One a limit left up is over in its agent: its lead's words go to it as a message.
    if matches!(by, "parent" | "relayed")
        && let Some(reply) = given::lead(data, id, request, text, by)?
    {
        return Ok(Some(reply));
    }
    let spec = core::load(data, id).map_err(unsent)?;
    let given = Answers::of(&spec, text, &Value::Null).map_err(unsent)?;
    let control = json!({"kind": "answer", "request": request, "reply": given.said[0], "by": by});
    let req = json!({"cid": new_cid(), "control": control});
    let reply = deliver(data, id, req, true, |f| {
        let mut msg = control.clone();
        msg["request"] = pending(f, request)?.clone();
        msg["reply"] = given.told[0].clone();
        Ok(msg)
    })?;
    Ok((reply["result"] != "refused").then_some(reply))
}

/// How long a clean stop may take before the kill (proposed).
const STOP_WAIT: Duration = Duration::from_secs(3);
/// How long the command an agent's own stop left gets to go before the KILL.
const COMMAND_WAIT: Duration = Duration::from_secs(1);

/// Ends what's below the child and started since `since` (ms). An agent's stop can end its turn and
/// leave the command it was running [D222]: that command goes, and the agent stays, as any CLI's
/// own stop leaves it [D159, D693].
fn end_commands(dir: &Path, since: u64) -> io::Result<()> {
    let fold = core::fold(dir, true)?.fold;
    let child = (fold.child.as_ref())
        .filter(|c| !c.exited)
        .and_then(|c| procs::same(c.pid, c.start_us));
    let left: Vec<_> = (child.map(|c| procs::descendants(&procs::all(), c.pid)))
        .into_iter()
        .flatten()
        .filter(|p| procs::wall_us(p.start_us) / 1000 >= since)
        .map(|p| (p.pid, p.start_us))
        .collect();
    fold::end(&left, COMMAND_WAIT);
    Ok(())
}

/// Stops the running turn through the adapter's own stop, the process staying alive, and ends the
/// command it left. None when it can't or the turn didn't end in time: the caller kills instead,
/// and the next message resumes [D159, D222]. `by`: "user", or "pause" for a worker's Pause.
pub fn interrupt(data: &Path, id: &str, by: &str) -> io::Result<Option<Value>> {
    interrupt_from(data, id, by, None)
}

/// The same, `from` naming the session whose stop it is (a lead's) [C76].
pub fn interrupt_from(
    data: &Path,
    id: &str,
    by: &str,
    from: Option<&str>,
) -> io::Result<Option<Value>> {
    let dir = core::session_dir(data, id);
    let core::fold::Fold { turn, child, .. } = core::fold(&dir, true)?.fold;
    let (stopped, child) = (turn.as_ref().map(|t| t.id.clone()), child.map(|c| c.pid));
    // From its open tool, not the turn: a helper's own server can start after the turn's input.
    // shortcut: 1s early, as a tool's command can start before its line is logged; a server
    // started within 1s of the tool would count too, which no CLI here does.
    let mut tool_since = turn
        .filter(|t| !t.tools.is_empty())
        .map(|t| t.tools_since.saturating_sub(1000));
    let req = json!({"cid": new_cid(), "control": {"kind": "interrupt", "by": by, "from": from}});
    let reply = written(data, id, req, false, |f| {
        let can = adapters::get(&f.backend).is_some_and(|a| a.can().stop);
        // A second Stop while an interrupt is already in flight skips straight to the hard stop.
        match f.turn.as_ref().is_some_and(|t| !t.stopping) && can {
            true => Ok(json!({"kind": "interrupt"})),
            false => Err(refused("unsupported", Value::Null)),
        }
    })?;
    if !matches!(
        reply["result"].as_str(),
        Some("delivered" | "sent" | "logged")
    ) {
        return Ok(None);
    }
    let started = Instant::now();
    while started.elapsed() < STOP_WAIT {
        let now = core::fold(&dir, true)?.fold;
        // A message begun right behind a rebirth's turn is cut on its own, if due; not so a Stop's.
        let next = |t: &fold::Turn| by == "rebirth" && stopped.as_ref().is_some_and(|s| *s != t.id);
        match now.turn.filter(|t| !next(t)) {
            None => {
                if let Some(since) = tool_since.filter(|_| now.child.map(|c| c.pid) == child) {
                    end_commands(&dir, since)?;
                }
                return Ok(Some(
                    json!({"ok": true, "how": "interrupt", "ms": started.elapsed().as_millis() as u64}),
                ));
            }
            Some(t) if tool_since.is_none() && !t.tools.is_empty() => {
                tool_since = Some(t.tools_since.saturating_sub(1000));
            }
            Some(_) => {}
        }
        thread::sleep(Duration::from_millis(50));
    }
    Ok(None)
}

/// A fresh command id. The daemon sends from many threads of one process: the counter keeps them apart.
pub(super) fn new_cid() -> String {
    static N: AtomicU64 = AtomicU64::new(0);
    let n = N.fetch_add(1, Ordering::Relaxed);
    format!("c{}-{}-{n}", log::now_ms(), process::id())
}

/// The user's message, or a start's first [D54]. `queued`: the caller holds the queue's lock.
#[allow(clippy::too_many_arguments)]
pub(crate) fn send(
    data: &Path,
    spec: &Spec,
    text: &str,
    parts: Value,
    cid: Option<&str>,
    backend: Option<&str>,
    retry_of: Option<&str>,
    queued: bool,
) -> io::Result<Value> {
    let refused = (crate::routing::refuses(data, spec, cid).map(|why| ("held", why)))
        .or_else(|| crate::commands::others_own(data, spec, backend, text, false));
    if let Some((error, why)) = refused {
        return Ok(
            json!({"ok": false, "result": "refused", "error": error, "logged": false, "message": why}),
        );
    }
    // Under the queue's lock, as a delivery sends: what's held for this message goes with it [D329].
    // Taken before the fence, the order every rewind and delivery takes them in [JR-FX2].
    let (_lock, _fence, mut msg) = (|| {
        let lock = (!queued).then(|| rewind::hold(spec)).transpose()?;
        workers::bring_back(data, &spec.id).and_then(|()| rewind::settle_held(data, spec))?;
        let fence = core::session::fence(data, spec)?;
        let msg = core::message::compose(spec, text, parts, backend)?;
        io::Result::Ok((lock, fence, msg))
    })()
    .map_err(unsent)?;
    let cid = cid.map_or_else(new_cid, String::from);
    let call = crate::attach::book::stalls(data, &spec.id, call_fn(data, &spec.id));
    let origin = origin::of(data, spec, &cid, retry_of, &mut msg).map_err(unsent)?;
    let held = crate::workers::with_next(data, &spec.id, Some(&cid), &mut msg);
    let go = || -> io::Result<Value> {
        let f = core::fold(&spec.dir, true)?;
        crate::models::check_first_login(data, spec, &f.fold, backend)?;
        let running = f
            .fold
            .child
            .as_ref()
            .filter(|c| !c.exited)
            .and_then(|_| child(data, &spec.id));
        // A launch carries the rules' check and a lead's look-up model as they are now [D376].
        let spec = &crate::routing::told(data, spec);
        Ok(core::send(
            spec, &f.fold, running, &call, &cid, &origin, &msg, backend, retry_of,
        ))
    };
    let mut reply = go().map_err(unsent)?;
    let logged = || core::fold(&spec.dir, true).is_ok_and(|f| f.fold.cids.contains_key(&cid));
    // Retry a busy race or moving host only when the log proves the command never got in;
    // an uncertain delivery is never sent again by itself [D54].
    if reply["result"].is_null() && !logged() {
        let unanswered = reply["answered"] == false;
        thread::sleep(Duration::from_millis(200));
        let _ = owner::ensure(data, spec);
        reply = go()?;
        // The resend fails with no host, or meets the turn the first opened: the log decides [D54].
        if reply["ok"] != true && logged() {
            reply = json!({"ok": false, "cid": cid, "result": "logged"});
        } else if unanswered && reply["ok"] != true {
            reply["answered"] = false.into();
        }
    }
    // A dropped connection says nothing about the log: the log itself does.
    if reply["result"].is_null() {
        reply["result"] = match (reply["ok"] == true, logged()) {
            (true, _) => "delivered",
            (false, true) => "logged",
            (false, false) => "not_logged",
        }
        .into();
    }
    let res = reply["result"].as_str();
    if res.is_some_and(|r| ["delivered", "logged", "sent"].contains(&r)) {
        crate::workers::went_with(data, &spec.id, held);
        crate::queue::wake::now();
    }
    Ok(reply)
}

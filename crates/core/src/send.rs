//! Sending a message to a session's agent, and the one recovery for a turn that didn't finish.

mod applied;
mod back;
mod lead;
mod level;
pub use level::level;
mod recover;
pub(crate) mod setup;
pub(crate) use recover::{DIED, RECONNECT, RESUME};
pub use recover::{reconnect, recover, with_back};
pub use setup::relevel;
pub mod warm;
pub(crate) use applied::CONFIRM_WAIT;
pub use applied::applied;
use setup::{idle, retuned, unheld};

use crate::adapters::{Delivery, Retune};
use crate::fold::Fold;
use crate::message::{Message, context::marks::Mark};
use crate::{Ready, adapters, as_run, cli_version};
use serde_json::{Value, json};
use std::{io, thread};

pub type Call<'a> = &'a dyn Fn(Value) -> io::Result<Value>;
/// The same, to any session's host, by its id.
pub type CallIn<'a> = &'a dyn Fn(&str, Value) -> io::Result<Value>;

/// The child a host holds, from its ping: its spawn id (0 from a host too old to say).
pub type Running = Option<u64>;

/// Sends one message: the owner logs it with its command id before writing it anywhere. Prints
/// back exactly what happened: delivered, logged (not proven delivered) or refused.
#[allow(clippy::too_many_arguments)]
pub fn send(
    spec: &Ready,
    f: &Fold,
    child: Running,
    call: Call,
    cid: &str,
    origin: &str,
    msg: &Message,
    backend: Option<&str>,
    retry_of: Option<&str>,
) -> Value {
    let mut marks = vec![];
    let reply = sent(
        spec, f, child, call, cid, origin, msg, backend, retry_of, &mut marks,
    );
    lead::told(spec, origin, &marks, &reply);
    reply
}

#[allow(clippy::too_many_arguments)]
fn sent(
    spec: &Ready,
    f: &Fold,
    child: Running,
    call: Call,
    cid: &str,
    origin: &str,
    msg: &Message,
    backend: Option<&str>,
    retry_of: Option<&str>,
    marks: &mut Vec<Mark>,
) -> Value {
    crate::handoff::remember(spec, f);
    // Brigadier's renewal right after a turn ended past its line: its own input, never a cut [D10, D76].
    let renew = origin == "renew";
    let origin = if renew { "system" } else { origin };
    // The hand-off sent alone ahead of a native command (below) [D210].
    let ahead = renew && cid.starts_with("ho-");
    let (led, night) = lead::led(spec, f, origin, msg, retry_of, marks);
    let text = led.as_deref().unwrap_or(msg.agent.as_str());
    // The user's next turn or Resume, including a resent brief, or a worker's result, uses their
    // pick; a message into a running turn stays with it, the pick waiting for the next [D90, D76;
    // session-design-research D99].
    let picking = (matches!(origin, "user" | "system")
        || origin.starts_with("result:")
        || origin.starts_with("peer:"))
        && backend.is_none()
        && f.picked.is_some()
        && f.turn.is_none();
    // Past its threshold, or cut for it, the next input goes to a fresh conversation of the same
    // agent from the hand-off; a message into a running turn stays with it [D88, D108].
    // A rebirth's own input sent again after a crash is a rebirth again, its hand-off rebuilt [D54].
    let redo = retry_of
        .and_then(|r| f.turns().find(|t| t.cid.as_deref() == Some(r)))
        .and_then(|t| t.switch["why"].as_str())
        .filter(|why| matches!(*why, "rebirth" | "cut"));
    let cut = !renew && redo.map_or(origin == "system" && text.is_empty(), |why| why == "cut");
    // Its CLI's record gone, with no child holding it: it renews as a rebirth does, a Resume's
    // launch too (D87). A native command can't follow a hand-off: its text is its arguments.
    let lost =
        child.is_none() && !picking && f.turn.is_none() && crate::rebirth::lost(spec, f, backend);
    let command = (msg.commands.iter()).any(|c| c["kind"] == "command" && c["instant"] != true);
    // A fork with no conversation of its own begins from the hand-off [D90]; asked once, as asking
    // may try its agent's native fork.
    let forks = (command && !renew && !picking && !lost).then(|| {
        crate::fork::handoff(spec, f, backend.unwrap_or(crate::rebirth::backend(spec, f)))
    });
    // So a pick's, a lost record's or a fork's hand-off goes alone first, its reply kept out, and the
    // command waits in the queue for that turn's end, as any command does, the user's retry too [D210, D219].
    // shortcut: a Resume's resend (`<cid>.r…`) or another session's retry still goes joined, as their callers
    // queue nothing; upgrade if one hits it.
    let queues = retry_of.is_none_or(|of| origin == "user" && !cid.starts_with(&format!("{of}.r")));
    if command && !renew && queues && (picking || lost || forks == Some(true)) {
        // One per transition: a pick after it hands off again under a new id.
        let first = format!("ho-{}-{cid}", f.generation);
        let reply = sent(
            spec,
            f,
            child,
            call,
            &first,
            "renew",
            // No words of the user's in the record; the hand-off knows the command comes next.
            &Message {
                agent: msg.agent.clone(),
                ..Message::default()
            },
            backend,
            None,
            &mut vec![],
        );
        // With no hand-off to give, a lost conversation starts fresh from the command, as before.
        if reply["error"] != "no_handoff" {
            // Between states for every caller: never steered in, it waits as a command does.
            // The hand-off's own delivery isn't the command's: refused or not, the command is unsent.
            let result = match reply["ok"] == true {
                true => "handed_off",
                false if reply["result"] == "refused" => "refused",
                false => "not_logged",
            };
            let error = reply["error"].as_str().filter(|_| result != "handed_off");
            return json!({"ok": false, "result": result, "error": error.unwrap_or("busy"),
                "message": reply["message"], "handed_off": result == "handed_off"});
        }
    }
    let reborn = !picking
        && (redo.is_some()
            || lost
            || (backend.is_none()
                && f.turn.is_none()
                && !command
                && (cut || crate::rebirth::renews(spec, f))));
    if origin != "compact" && crate::rebirth::compacting(f) {
        return json!({"ok": false, "result": "refused", "error": "busy: a turn is running"});
    }
    let mut replace = None;
    let picked_fold;
    let f = if picking || reborn {
        match idle(spec, call, false) {
            Ok((_, again)) if origin != "compact" && crate::rebirth::compacting(&again) => {
                return json!({"ok": false, "result": "refused", "error": "busy: a turn is running"});
            }
            Ok((len, again))
                if (picking && again.picked.is_some())
                    || (reborn
                        && (lost
                            || cut
                            || redo.is_some()
                            || crate::rebirth::renews(spec, &again))) =>
            {
                replace = Some(len);
                picked_fold = again;
                &picked_fold
            }
            Ok(_) => return json!({"ok": false, "result": "refused", "error": "changed"}),
            Err(reply) => return reply,
        }
    } else {
        f
    };
    let picked = f.picked.as_ref().filter(|_| picking);
    let b = picked
        .map(|p| p.backend.as_str())
        .or(backend)
        .map(String::from)
        .unwrap_or_else(|| {
            if f.backend.is_empty() {
                spec.backend.clone()
            } else {
                f.backend.clone()
            }
        });
    let Some(a) = adapters::get(&b) else {
        return json!({"ok": false, "error": format!("unknown backend {b}")});
    };
    // Another login picked goes on there, never on a login Remove takes meanwhile [D226, C40].
    let login = picked.and_then(|p| p.account.as_deref());
    let run = match login {
        Some(id) if !id.is_empty() && crate::gone(&crate::data_of(spec), id) => None,
        Some("") if crate::account::login_off(&crate::data_of(spec), &b) => None,
        Some(id) => Some(crate::as_run(spec, f, &b, Some(id))),
        None => crate::account::first_run(spec, f, &b, retry_of),
    };
    let Some(mut run) = run else {
        return crate::account::unavailable_login();
    };
    // Its CLI holds the project's trust answer before the turn, "untrusted" included [D182].
    if let Err(e) = crate::trust::ensure(&run, a) {
        return json!({"ok": false, "result": "refused", "error": e});
    }
    // Each turn runs with the level its spec says now, re-checked here [D129, D170], and the model
    // and effort it names: a turn start hands any change to a child already running.
    // An untrusted project holds turns to Ask or refuses Full; never run unheld [D129, D166].
    let held = crate::projects::held(&crate::data_of(spec), spec);
    let level = match level(spec, a, held) {
        Ok(level) => level,
        Err(e) => return json!({"ok": false, "result": "refused", "error": e}),
    };
    let mut leveled = spec.clone();
    leveled.level = level.map(String::from);
    let spec = &leveled;
    run.level.clone_from(&spec.level);
    run.images.clone_from(&msg.images);
    run.commands.clone_from(&msg.commands);
    let handoff = picked.is_none() && forks.unwrap_or_else(|| crate::fork::handoff(spec, f, &b));
    let (change, sent) = if let Some(p) = picked {
        run.model = Some(p.model.clone());
        run.effort = p.effort.clone();
        run.fast = p.fast;
        match crate::switch::picked(spec, f, a, &run, &b, p, text, ahead) {
            Ok((mut change, sent)) => {
                if ahead {
                    change["quiet"] = true.into(); // a hand-off ahead of a command [D210]
                }
                (Some(change), sent)
            }
            Err(e) => return json!({"ok": false, "result": "refused", "error": e.to_string()}),
        }
    } else if reborn {
        let why = if cut { "cut" } else { "rebirth" };
        // The turn the renewal serves, not an old log's summary turn.
        let last = (crate::summary::served(f).or(f.last.clone())).unwrap_or_default();
        // What goes after the hand-off: the user's message, or on a cut the night's line.
        let after = if cut {
            night.as_deref().unwrap_or("")
        } else {
            text
        };
        let reason = if lost && !cut { "lost" } else { why };
        let built = match command {
            true => Err(io::Error::other("a command carries no hand-off")),
            false => {
                crate::handoff::build(spec, f, reason, &last, a.label(), &b, None, after, ahead)
            }
        };
        match built {
            Ok(seed) => {
                let account_id = f.accounts.get(&b).map(String::as_str);
                let out = crate::handoff::helper::enhance(
                    spec, f, a, &run, account_id, None, seed, why, after,
                );
                if out.stopped {
                    return json!({"ok": false, "result": "refused", "error": "stopped"});
                }
                let sent = match after.is_empty() || ahead {
                    true => out.packet,
                    false => format!("{}\n\n{after}", out.packet),
                };
                crate::handoff::skeleton::dump(spec, f, &sent);
                let mut change = crate::rebirth::record(spec, f, why, &sent);
                if why == "rebirth" && out.regime2 {
                    change["silent"] = false.into();
                }
                change["quiet"] = (!cut && (after.is_empty() || ahead)).into(); // its reply kept out, as a summary's (proposed) [D76]
                (Some(change), sent)
            }
            // With no hand-off, a lost conversation starts fresh, a command whole, and its row says so (D87).
            Err(_) if lost && ahead => {
                return json!({"ok": false, "error": "no_handoff"});
            }
            Err(_) if lost => crate::rebirth::unresumed(spec, f, a.label(), after),
            Err(e) => return json!({"ok": false, "result": "refused", "error": e.to_string()}),
        }
    } else if handoff {
        // A fork with no conversation of its own begins from the hand-off, without asking [D90].
        let unforked = json!({"op": "note", "data": {"event": "unforked", "backend": b}});
        if f.resume.contains_key(&b)
            && let Err(e) = crate::fork::fell_back(&spec.dir).and_then(|()| call(unforked))
        {
            return json!({"ok": false, "error": e.to_string()});
        }
        match crate::switch::forked(spec, f, a, &run, text, ahead) {
            // Ahead of a command, its reply kept out as a pick's is [D219].
            Ok(sent) => (
                ahead.then(|| json!({"why": "forked", "fresh": true, "quiet": true})),
                sent,
            ),
            Err(e) => return json!({"ok": false, "result": "refused", "error": e.to_string()}),
        }
    } else {
        (None, recover::recalled(spec, f, origin, text, command))
    };
    // Its recovery went in, noted given once delivered; never a pick's, rebirth's or hand-off's.
    let recovering = change.is_none() && !picking && !reborn && !handoff && sent != text;
    // Settings › Routing's rules hold at every launch: a model one bars is refused, an effort above
    // a cap runs at the cap; a turn already running goes on [D376, D388 Q9 Q10, D392 P9].
    let mut run = match run.ruled(&b) {
        Ok(run) => run,
        Err(e) => return json!({"ok": false, "result": "refused", "error": e}),
    };
    let ruled = run.ruled.clone();
    let setup = adapters::setup(&run);
    let mut base = json!({"cid": cid, "origin": origin, "text": msg.text, "backend": b, "retry_of": retry_of, "setup": setup, "direct": (retry_of.is_none() && crate::message::direct(&spec.dir, cid, origin)).then_some(true)});
    if !msg.parts.is_null() {
        base["parts"] = msg.parts.clone();
    }
    if spec.review {
        base["review"] = true.into();
    }
    if msg.took {
        base["took"] = true.into();
    }
    setup::marks(spec, held, &mut base["setup"]);
    if let Some(change) = change {
        base["switch"] = change;
    }
    // First snapshot runs beside launch so no agent sees the message before it's taken.
    let mut snap = Snap(f.turn.is_none().then(|| {
        let (spec, f, cid) = (spec.clone(), f.clone(), cid.to_string());
        thread::spawn(move || crate::rewind::before(&spec, &f, &cid))
    }));
    let running = child.is_some() && !picking && !reborn;
    if a.acks() {
        base["ack"] = true.into();
    }
    if running && f.child.as_ref().is_some_and(|c| c.backend != b) {
        return json!({"ok": false, "result": "refused", "error": "another backend's process is running; stop it first"});
    }
    let delivered = move |reply: Value| {
        if recovering && reply["ok"] == true {
            recover::given(spec, f, origin, text, command);
        }
        reply
    };
    let refolded;
    let mut f = f;
    // An agent that doesn't queue takes a message mid-turn only as a steer.
    if running && !a.per_turn() && f.turn.is_none() {
        let (mut bytes, mut dead) = (String::new(), false);
        // A change made mid-turn went to the child then (`relevel`); one since, before this message.
        if f.given.as_ref().map(unheld) != Some(setup.clone()) {
            let g = f.given.clone().unwrap_or_default();
            let text = |k: &str| g[k].as_str().map(String::from);
            let mut last = run.clone();
            (last.model, last.effort) = (text("model"), text("effort"));
            (last.level, last.fast) = (text("level"), g["fast"] == true);
            last.ruled.models = serde_json::from_value(g["allowed"].clone()).unwrap_or_default();
            // Not known what it runs with, or launched before 0.2.0 for a summary turn, with its
            // tool hook or no compaction net: started again, never taken as the default.
            let old = g["veto"] == true || g["summary"] == true;
            let change = match g["unknown"] == true || old {
                true => Retune::Restart,
                false => a.retune(&last, &run),
            };
            match change {
                Retune::InMessage => {}
                Retune::Send(Delivery::Stdin(pre)) => bytes = pre,
                Retune::Confirm(Delivery::Stdin(pre), ids) => {
                    match retuned(spec, call, &mut base, child, pre, &ids) {
                        Ok(()) => {}
                        Err(reply) if reply["error"] == "no_child" => dead = true,
                        Err(reply) => return reply,
                    }
                }
                Retune::Restart => match idle(spec, call, true) {
                    Ok((len, again)) => {
                        refolded = again;
                        f = &refolded;
                        // Built afresh only from a fold read again [#1062].
                        run = as_run(spec, f, &b, None);
                        run.images.clone_from(&msg.images);
                        run.commands.clone_from(&msg.commands);
                        replace = Some(len);
                    }
                    Err(reply) => return reply,
                },
            }
        }
        if replace.is_none() && !dead {
            let mut req = base.clone();
            req["op"] = "input".into();
            run.cid = Some(cid.into());
            bytes += &a.encode(&run, &sent);
            req["bytes"] = bytes.into();
            if let Some(spawn) = child.filter(|spawn| *spawn > 0) {
                req["spawn"] = spawn.into();
            }
            snap.join();
            let reply = call(req).unwrap_or_else(unanswered);
            // "sent", to an agent that acks: its caller waits for the reply once it holds no lock.
            if reply["error"] != "no_child" {
                return delivered(reply);
            }
        }
    } else if running {
        return json!({"ok": false, "result": "refused", "error": "busy: a turn is running"});
    }
    // A message nobody can say arrived stays in the record: the new one starts after it, never as it.
    if let Some(old) = (f.turn.as_ref())
        .filter(|t| !running && retry_of.is_none() && t.delivered.is_none())
        .and_then(|t| t.cid.as_ref())
        .filter(|old| f.acking.contains_key(*old))
    {
        let closed =
            json!({"op": "note", "data": {"event": "interrupted", "reason": {"undelivered": old}}});
        if let Err(e) = call(closed) {
            return json!({"ok": false, "error": e.to_string()});
        }
    }
    let resume = if picking || handoff || reborn {
        None
    } else {
        f.resume.get(&b).map(String::as_str)
    };
    run.cid = Some(cid.into());
    run.effort = ruled.effort.clone().or(run.effort.take());
    run.ruled = ruled;
    crate::standing::extensions::pin(&mut run, &b, resume.is_some());
    let launch = a.launch(&run, resume, Some(&sent));
    let env: serde_json::Map<String, Value> =
        launch.env.into_iter().map(|(k, v)| (k, v.into())).collect();
    let mut req = base;
    for (k, v) in [
        ("op", json!("spawn")),
        (
            "argv",
            json!(crate::worktrees::wrap(
                &crate::data_of(spec),
                spec,
                launch.argv
            )),
        ),
        ("env", Value::Object(env)),
        ("cwd", json!(spec.cwd)),
        ("keep_stdin", json!(launch.keep_stdin)),
        ("input", json!(launch.input)),
        ("cli_version", json!(cli_version(spec, a))),
    ] {
        req[k] = v;
    }
    // The idle child goes first, only if nothing reached the log since it was judged idle.
    if let Some(len) = replace {
        req["replace"] = true.into();
        req["if_len"] = len.into();
    }
    snap.join();
    let mut reply = crate::host::accounts::launch(&run, call, req).unwrap_or_else(unanswered);
    if picking && reply["error"] == "changed" {
        reply["message"] = "The chat changed while switching. Try again.".into();
    }
    // "sent", as an input's: caller waits outside locks so Stop never waits on a slow start [D66].
    delivered(reply)
}
struct Snap(Option<thread::JoinHandle<()>>);
impl Snap {
    fn join(&mut self) {
        self.0.take().map(|h| h.join());
    }
}
impl Drop for Snap {
    fn drop(&mut self) {
        self.join();
    }
}

/// A call that carried the message and got no answer: its host may still take it and log it, so
/// what a later call answers proves nothing of it [D54].
pub(crate) fn unanswered(e: std::io::Error) -> Value {
    json!({"ok": false, "error": e.to_string(), "answered": false})
}

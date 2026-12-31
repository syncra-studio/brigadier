//! Moving a session that hit its limit to another account or agent [D51]. One transition,
//! serialised by the host: a single spawn that replaces the
//! idle child and logs one input frame carrying the switch. The host refuses it if the log moved
//! since the caller judged the session, and its cid is fixed by the limit, so a repeat, a racing
//! caller or a retry after a crash does it at most once [D54, D82].

use crate::fold::{self, Fold};
use crate::{Call, Ready, Spec, adapters, as_run, cli_version};
use serde_json::{Value, json};

/// The old app's words for a turn its account's limit cut short (D48); `{}` is what changed. `next`:
/// that turn isn't carried on, a message waiting goes next.
fn carry_on(moved: &str, next: bool) -> String {
    let then = match next {
        true => "The new message follows: take it from here.",
        false => "Carry on from where you stopped. Don't redo anything you already did.",
    };
    format!(
        "[Your last turn stopped early: its account hit a usage limit. You now run on {moved}, in the same session. {then}]"
    )
}

/// What the same agent is told when a stricter level stopped its running step [D17, D70].
pub const STRICTER: &str = "[The permission level became stricter, so the running step was stopped. A step that stop cut may read as refused or rejected; nobody refused it: redo it under the new level if still needed. Carry on from where you stopped: a reply cut off goes on from its last word, none of it repeated. Don't redo anything you already did.]";

/// What the working agent is told, once, when another agent or account is picked for its chat.
pub const HAND_OVER: &str = "[The user picked another agent or account for this chat, so it takes over from here. Run no further command and make no further edit, even if only one small thing is left: the new agent does it. Only wait for any command or subagent of yours still running, or stop it if it never ends by itself, such as a server, and name it. Then say in a few lines what is done, what is left and what comes next, and end your turn. The new agent reads this chat and carries on by itself.]";

/// What it's told when the user picked it again after it handed over, before the other took it.
pub const BACK: &str = "[The user switched back before the other agent took over, so this chat stays yours. Carry on from where you stopped; don't redo anything already done. If all of it is done, say so in one line.]";

/// Where the session goes: a backend, its account ("" is the computer's login), and its model
/// when it changes; `label` and `from` name both sides (the model apart) for the thread's row.
pub struct Target<'a> {
    pub backend: &'a str,
    pub account: &'a str,
    pub model: Option<&'a str>,
    /// Its effort when a worker's routing row sets one [D2041]; else the session's own.
    pub effort: Option<&'a str>,
    /// The model as the picker names it, where known [D76].
    pub name: Option<&'a str>,
    pub label: &'a str,
    pub from: &'a str,
    /// A worker's move to its job's next entry, in words: its divider's line [D375].
    pub moved: Option<&'a str>,
    /// A message waiting that goes next, in place of carrying on the turn the limit cut: a fix
    /// turn ends at its limit [D3026].
    pub next: Option<&'a str>,
    /// How long its steps took so far, for the log.
    pub ms: Value,
    /// The servers and connectors an automatic move gains and loses, null for none: its row's
    /// one quiet line [D225].
    pub connections: Value,
}

/// Makes the switch, or says why not. `ping` is the host's answer taken before `f` was folded;
/// `still` is asked last, just before the host is, so a setting turned off meanwhile stops an
/// automatic switch.
pub fn switch(
    spec: &Ready,
    f: &Fold,
    ping: &Value,
    call: Call,
    to: &Target,
    auto: bool,
    still: &dyn Fn() -> bool,
) -> Value {
    let caps = ping["caps"].as_array().into_iter().flatten();
    if !caps.into_iter().any(|c| c == "switch") {
        return json!({"ok": false, "error": "old_host", "message": "This chat's host is on an older build. It moves to the new one once nothing runs."});
    }
    let Some(why) = fold::switchable(f) else {
        return json!({"ok": false, "error": "not_limited", "message": "This chat isn't at a limit."});
    };
    let Some(a) = adapters::get(to.backend) else {
        return json!({"ok": false, "error": format!("unknown backend {}", to.backend)});
    };
    let mut run = as_run(spec, f, to.backend, Some(to.account));
    // The user's own pick, run at the limit: theirs, whoever starts it, with its effort and Fast.
    let pick = f
        .picked
        .as_ref()
        .filter(|p| p.goes(to.backend, to.account, to.model));
    let auto = auto && pick.is_none();
    // A switched turn passes the gate of any turn start: the target's CLI has the trust answer
    // first, and a held project runs under Ask or not at all [D166, D182, D222].
    if let Err(e) = crate::trust::ensure(&run, a) {
        return json!({"ok": false, "error": e.clone(), "message": e});
    }
    let held = crate::projects::held(&crate::data_of(spec), spec);
    match crate::send::level(spec, a, held) {
        Ok(level) => run.level = level.map(String::from),
        Err(e) => {
            return json!({"ok": false, "error": e.clone(), "message": e});
        }
    }
    let last = f.last.clone().unwrap_or_default();
    let from = if f.backend.is_empty() {
        spec.backend.as_str()
    } else {
        f.backend.as_str()
    };
    // A summary turn a limit stopped isn't carried on: its renewal starts here, from the hand-off
    // of the turn it served, with no new summary [rev 3 §4].
    let summary = last["origin"] == "summary";
    let last = (crate::summary::served(f).filter(|_| summary)).unwrap_or(last);
    // Another agent or another account starts a new conversation from the hand-off: an old one
    // resumed under another account's organisation loses its thinking [D98].
    let same = f.accounts.get(from).map_or("", String::as_str) == to.account;
    // So does one whose CLI's record is gone, which a resume would carry on empty (D87).
    let lost = (f.resume.get(to.backend)).is_some_and(|r| a.lost(&run, r));
    let fresh = to.backend != from || !same || why == "unresumable" || summary || lost;
    let began = std::time::Instant::now();
    let len = ping["len"].as_u64();
    // The message the CLI refused outright goes again only on proof: its limit, after delivery,
    // before any work. Peer requests, including a lead's brief, keep their sender on replay.
    let last_origin = last["origin"].as_str().unwrap_or("");
    let proof = last["outcome"] == "limited"
        && last["delivered"] == true
        && last["began"] == false
        && (last_origin == "user" || last_origin.starts_with("peer:"));
    let same_model = !fresh && to.model.is_none_or(|m| run.model.as_deref() == Some(m));
    let (origin, text) = if fresh {
        match crate::handoff::build_parts(
            spec,
            f,
            why,
            &last,
            to.from,
            to.backend,
            to.model,
            to.next.unwrap_or(""),
            to.next.is_some(),
        ) {
            Ok(t) => {
                let out = crate::handoff::helper::enhance(
                    spec,
                    f,
                    a,
                    &run,
                    Some(to.account),
                    to.model,
                    t,
                    why,
                    to.next.unwrap_or(""),
                );
                if out.stopped {
                    return json!({"ok": false, "error": "stopped", "message": "Stopped."});
                }
                ("system", out.packet)
            }
            Err(e) => {
                return json!({"ok": false, "error": format!("couldn't start the new conversation: {e}")});
            }
        }
    } else if proof {
        (last_origin, last["text"].as_str().unwrap_or("").to_string())
    } else if same_model {
        let text = match to.next.is_some() {
            true => {
                "[Your last turn stopped early: its account hit a usage limit, which has now reset. The new message follows: take it from here.]"
            }
            false => crate::reset::LIMIT_RESET,
        };
        ("system", text.to_string())
    } else {
        // A worker moved to its job's next model on the same account [D375].
        let moved = to
            .name
            .or(to.model)
            .map_or("another model".into(), |m| format!("another model, {m}"));
        ("system", carry_on(&moved, to.next.is_some()))
    };
    let to_named = match to.name.or(to.model) {
        Some(m) => format!("{} · {m}", to.label),
        None => to.label.to_string(),
    };
    let how = if auto {
        "switched automatically to"
    } else {
        "switched to"
    };
    let note = if why == "unresumable" {
        format!("{to_named} couldn't resume this conversation · started a new one")
    } else if same_model {
        format!("Usage limit on {} · continued on {to_named}", to.from)
    } else {
        format!("Usage limit on {} · {how} {to_named}", to.from)
    };
    let mut switch = json!({"from": {"backend": from, "account": f.accounts.get(from)},
        "to": {"backend": to.backend, "account": to.account, "model": to.model},
        "auto": auto, "fresh": fresh, "why": why, "note": note,
        "from_label": to.from, "to_label": to.label, "moved": to.moved,
        "connections": to.connections});
    if let Some(name) = to.name {
        switch["to"]["name"] = name.into();
    }
    // A fresh one measures what its CLI adds from its first reading, as a renewal's does [§2.6].
    if fresh {
        switch["sent"] = crate::handoff::estimate::tokens(&text).into();
    }
    let mut ms = to.ms.clone();
    ms["handoff"] = (began.elapsed().as_millis() as u64).into();
    let began = std::time::Instant::now();
    if let Some(m) = to.model {
        run.model = Some(m.into());
    }
    // An automatic move to another agent's model never takes the effort last used there.
    if to.effort.is_some() || auto && to.backend != from {
        run.effort = to.effort.map(String::from);
    }
    if let Some(p) = pick {
        (run.effort, run.fast) = (p.effort.clone(), p.fast);
    }
    // The effort and Fast it ran with go on, unless the move names an effort: the fold takes a
    // switch's own, so one left out would drop the user's pick.
    (switch["to"]["effort"], switch["to"]["fast"]) = (run.effort.clone().into(), run.fast.into());
    // A switch is a launch too: the rules hold on it as on any [D376].
    let mut run = match run.ruled(to.backend) {
        Ok(run) => run,
        Err(e) => return json!({"ok": false, "error": e.clone(), "message": e}),
    };
    let mut setup = adapters::setup(&run);
    crate::send::setup::marks(spec, held, &mut setup);
    let resume = (!fresh)
        .then(|| f.resume.get(to.backend).map(String::as_str))
        .flatten();
    // The message replayed goes with its own parts, as every resend of one does (O72).
    let replay = (!fresh && proof).then(|| crate::message::again(spec, &text, &last["parts"]));
    let agent = replay.as_ref().map_or(text.as_str(), |m| m.agent.as_str());
    crate::standing::extensions::pin(&mut run, to.backend, resume.is_some());
    let launch = a.launch(&run, resume, Some(agent));
    let env: serde_json::Map<String, Value> =
        launch.env.into_iter().map(|(k, v)| (k, v.into())).collect();
    let argv = crate::worktrees::wrap(&crate::data_of(spec), spec, launch.argv);
    let cid = format!("sw-{}", last["ts"]);
    let retry_of = if last["origin"] == "agent" {
        last["of"].as_str().filter(|s| !s.is_empty())
    } else {
        last["cid"].as_str()
    };
    let mut req = json!({"op": "spawn", "cid": cid, "origin": origin, "text": text,
        "backend": to.backend, "retry_of": retry_of, "switch": switch, "setup": setup, "review": spec.review, "argv": argv, "env": env,
        "cwd": spec.cwd, "keep_stdin": launch.keep_stdin, "input": launch.input,
        "cli_version": cli_version(spec, a), "replace": true, "if_len": len});
    ms["launch"] = (began.elapsed().as_millis() as u64).into();
    req["switch"]["ms"] = ms;
    if let Some(parts) = replay.map(|m| m.parts).filter(|p| !p.is_null()) {
        req["parts"] = parts;
    }
    if !still() {
        return json!({"ok": false, "error": "off", "message": "Automatic switching was turned off."});
    }
    crate::rewind::records::switched(spec, f, &cid);
    let mut reply =
        crate::host::accounts::launch(&run, call, req).unwrap_or_else(crate::send::unanswered);
    if reply["error"] == "changed" {
        reply["message"] = "The chat changed while switching. Try again.".into();
    }
    reply
}

/// The first input after picking another agent (`to`, its model and effort) [D90, D129]: its
/// `switch` and what the CLI is sent, the hand-off and then the user's own words, if any. The
/// log keeps only the words. A new conversation on `to`'s current account; its row says so.
#[allow(clippy::too_many_arguments)]
pub fn picked(
    spec: &Spec,
    f: &Fold,
    a: &dyn adapters::Adapter,
    run: &crate::Run,
    to: &str,
    p: &crate::fold::Picked,
    text: &str,
    alone: bool,
) -> std::io::Result<(Value, String)> {
    let model = &p.model;
    let from = if f.backend.is_empty() {
        spec.backend.as_str()
    } else {
        f.backend.as_str()
    };
    let label = |b: &str| adapters::get(b).map_or_else(|| b.to_string(), |a| a.label().into());
    let (mut from_label, mut to_label) = (label(from), label(to));
    // Another login: both sides by their logins, as its row names them [D226].
    if p.account.is_some() {
        (from_label, to_label) = (p.from_label.clone(), p.to_label.clone());
    }
    let account = (p.account.as_deref()).or(f.accounts.get(to).map(String::as_str));
    // None of the user's words: picked mid-turn, it takes over once that turn ended [D98].
    let why = if text.is_empty() {
        "switched"
    } else {
        "picked"
    };
    // The turn a held renewal serves, not its summary turn.
    let last = (crate::summary::served(f).or(f.last.clone())).unwrap_or_default();
    let seed = crate::handoff::build_parts(
        spec,
        f,
        why,
        &last,
        &from_label,
        to,
        Some(model),
        text,
        alone,
    )?;
    let out = crate::handoff::helper::enhance(
        spec,
        f,
        a,
        run,
        account,
        Some(model.as_str()),
        seed,
        why,
        text,
    );
    if out.stopped {
        return Err(std::io::Error::other("stopped"));
    }
    let seed = out.packet;
    let mut switch = json!({"from": {"backend": from, "account": f.accounts.get(from)},
        "to": {"backend": to, "account": account.unwrap_or(""), "model": model, "name": p.name, "effort": p.effort, "fast": p.fast},
        "auto": false, "fresh": true, "why": "picked", "note": format!("Switched to {to_label} · {}", p.name),
        "from_label": from_label, "to_label": to_label});
    // `alone`: the hand-off goes ahead of the user's command, which follows as its own input [D210].
    let sent = match text.is_empty() || alone {
        true => seed,
        false => format!("{seed}\n\n{text}"),
    };
    switch["sent"] = crate::handoff::estimate::tokens(&sent).into();
    Ok((switch, sent))
}

/// A fork's first message with no conversation of its own: the hand-off from what it keeps of its
/// source, then the user's own words, which alone the log keeps [D90, D1063].
pub fn forked(
    spec: &Spec,
    f: &Fold,
    a: &dyn adapters::Adapter,
    run: &crate::Run,
    text: &str,
    alone: bool,
) -> std::io::Result<String> {
    // The agent the thread came from, which a fork to another agent doesn't run on [D1081].
    let source = crate::fork::record(&spec.dir).map(|r| r["backend"].clone());
    let from = (source.as_ref().and_then(Value::as_str))
        .and_then(adapters::get)
        .map_or("the agent", |a| a.label());
    let last = (f.last.clone()).unwrap_or_else(|| json!({"ts": brigadier_frames::log::now_ms()}));
    let to = crate::rebirth::backend(spec, f);
    let seed = crate::handoff::build_parts(spec, f, "forked", &last, from, to, None, text, alone)?;
    let account = f.accounts.get(to).map(String::as_str);
    let out = crate::handoff::helper::enhance(spec, f, a, run, account, None, seed, "forked", text);
    if out.stopped {
        return Err(std::io::Error::other("stopped"));
    }
    let seed = out.packet;
    // `alone`: the hand-off goes ahead of the user's command, which follows as its own input [D219].
    Ok(if alone {
        seed
    } else {
        format!("{seed}\n\n{text}")
    })
}

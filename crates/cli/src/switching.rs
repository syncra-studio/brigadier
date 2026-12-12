//! Switching a session at its limit [D51]: the settings, the pick (proposed: adapter order, the
//! first usable model, and a fixed window before a limited account is tried again), and the one
//! transition `core::switch` makes through the host.

pub mod rebirth;
pub mod reconnect;

use crate::accounts::{STORE, accounts_of, agent, agents, check, load, save, usable};
use crate::owner;
use brigadier_core::adapters::Adapter;
use brigadier_core::switch::{self, Target};
use brigadier_core::{self as core, Spec, fold};
use brigadier_frames::log;
use serde_json::{Value, json};
use std::fs::File;
use std::io;
use std::path::Path;

fn flag<'a>(args: &'a [String], name: &str) -> Option<&'a str> {
    let i = args.iter().position(|a| a == name)?;
    args.get(i + 1).map(String::as_str)
}

/// How long an account that hit its limit is skipped by an automatic pick when its CLI gave no
/// reset time: 5 hours, the shortest plan window (proposed).
const SKIP_MS: u64 = 5 * 3600 * 1000;

/// `switching --agents on|off`: once every account of an agent is out, move to the next agent, or
/// wait for the reset [D182]. The confirmation before turning it on is the app's.
pub fn set(data: &Path, args: &[String]) -> io::Result<Value> {
    let _one = STORE.lock().unwrap();
    let mut v = load(data);
    // `--accounts`: a limit moves to the agent's other accounts, off till the user turns it on
    // [session-design-research D100].
    for (k, key) in [("--agents", "agents"), ("--accounts", "move_accounts")] {
        match flag(args, k) {
            None => {}
            Some("on") => v[key] = true.into(),
            Some("off") => v[key] = false.into(),
            Some(x) => return Err(io::Error::other(format!("{k} takes on or off, not {x}"))),
        }
    }
    save(data, &v)?;
    Ok(json!({"ok": true, "agents": v["agents"], "accounts": v["move_accounts"]}))
}

/// "Work (Claude Code)", "this computer's login (Claude Code)", or just the agent for one that
/// keeps one login.
pub(crate) fn label(data: &Path, v: &Value, a: &dyn Adapter, id: &str) -> String {
    if a.accounts().is_none() {
        return a.label().into();
    }
    let name = crate::accounts::named(data, v, a.name(), id);
    let name = name.unwrap_or_else(|| match id.is_empty() {
        true => "this computer's login".into(),
        false => "another account".into(),
    });
    format!("{name} ({})", a.label())
}

/// `switch <session> [--account A] [--auto] [--agent B] [--retry]`; with `--look` it moves nothing
/// and says which servers and connectors login A of agent B gains and loses, for the user's yes
/// first [D225].
pub fn cli(data: &Path, id: &str, args: &[String]) -> io::Result<Value> {
    let (pick, agent) = (flag(args, "--account"), flag(args, "--agent"));
    if crate::has(args, "--look") {
        let (Some(a), Some(b)) = (pick, agent) else {
            return Err(io::Error::other(
                "usage: brigadier switch <session> --account A --agent B --look",
            ));
        };
        return Ok(
            json!({"ok": true, "connections": crate::mcp::connectors::changes(data, id, b, a)}),
        );
    }
    let auto = crate::has(args, "--auto");
    switch_session(data, id, pick, auto, agent, crate::has(args, "--retry"))
}

/// Switches a session at its limit [D51]: to the account the user picked (`--account`, "" for the
/// computer's login), or, with `--auto`, to the one the settings allow, if any. A refused resume
/// starts a new conversation with a hand-off on the same account (D90 Q4).
/// `agent`: the agent a phone's signature showed the switch on; the chat on another by now, refused.
pub fn switch_session(
    data: &Path,
    id: &str,
    pick: Option<&str>,
    auto: bool,
    agent: Option<&str>,
    retry: bool,
) -> io::Result<Value> {
    let mut r = attempt(data, id, pick, auto, None, agent);
    // A log moved meanwhile (a note, a check) is no reason to give up on an automatic switch.
    for _ in 0..3 {
        match &r {
            Ok(v) if auto && v["error"] == "changed" => {
                r = attempt(data, id, pick, auto, None, agent)
            }
            _ => break,
        }
    }
    // One that can't happen says so on its limit's row, with Try again, not only in a log [D51];
    // one its caller tries again (`retry`) only once that caller gives up.
    let failed = match &r {
        Ok(v) if v["ok"] == true => None,
        _ if retry && retryable(&r) => None,
        Ok(v) if matches!(v["error"].as_str(), Some("off" | "not_limited" | "held")) => None,
        Ok(v) if v["error"] == "review" => None, // a reviewer's limit is its end [D3026]
        // Set to wait: the limit's row says when it carries on [D182].
        Ok(v) if v["error"] == "no_target" && v["wait"] == true => None,
        Ok(v) => Some((v["message"].as_str().or(v["error"].as_str()).unwrap_or("")).to_string()),
        Err(e) => Some(e.to_string()),
    };
    if let Some(message) = failed.filter(|_| auto) {
        let to = r.as_ref().map_or(Value::Null, |v| v["to"].clone());
        let note = json!({"event": "switch_failed", "message": message, "to": to});
        let _ = owner::call(data, id, json!({"op": "note", "data": note}));
    }
    r
}

/// What may go another time on its own: the log moved, the host was busy, didn't answer (its
/// launch too) or left work running at the stop.
pub fn retryable(r: &io::Result<Value>) -> bool {
    r.as_ref().map_or(true, |v| {
        v["answered"] == false
            || matches!(
                v["error"].as_str(),
                Some("changed" | "busy" | "stop_failed")
            )
    })
}

/// Where a switch goes: the agent, the account, and the model and effort where they change.
pub(crate) type To = (&'static dyn Adapter, String, Option<String>, Option<String>);

/// A worker's move the user's call on its hold made: to `to`, behind the same divider [D2028].
pub(crate) fn switch_to(data: &Path, id: &str, to: To) -> io::Result<Value> {
    attempt(data, id, None, false, Some(to), None)
}

fn attempt(
    data: &Path,
    id: &str,
    pick: Option<&str>,
    auto: bool,
    to: Option<To>,
    expect: Option<&str>,
) -> io::Result<Value> {
    // How long each step took (ms), for the log: from the turn's end to this attempt, then its own.
    let mut last = std::time::Instant::now();
    let mut lap = move || {
        let took = last.elapsed().as_millis() as u64;
        last = std::time::Instant::now();
        took
    };
    let spec = core::load(data, id)?;
    owner::ensure(data, &spec)?;
    crate::rewind::settled(data, &spec)?;
    // The host's state first, then the fold: the host refuses if the log moved in between.
    let ping = owner::call(data, id, json!({"op": "ping"}))?;
    let f = core::fold(&spec.dir, true)?.fold;
    let mut ms = json!({"waited": log::now_ms().saturating_sub(f.finished), "read": lap()});
    let Some(why) = fold::switchable(&f) else {
        return Ok(
            json!({"ok": false, "error": "not_limited", "message": "This session isn't at a limit."}),
        );
    };
    let b = if f.backend.is_empty() {
        &spec.backend
    } else {
        &f.backend
    };
    if expect.is_some_and(|e| e != b) {
        return Err(io::Error::other("The chat's agent changed. Look again."));
    }
    let a = agent(b)?;
    let cur = f.accounts.get(b).cloned().unwrap_or_default();
    // The account at the limit was removed since: the chat is on the login now [C40].
    let left = f
        .limit_on
        .as_deref()
        .is_some_and(|a| a != cur && core::gone(data, a));
    // Past a removed account's limit, the login it went on to counts as a way on.
    let skip = if left {
        f.limit_on.clone().unwrap_or_default()
    } else {
        cur.clone()
    };
    let v = {
        let _one = STORE.lock().unwrap();
        let mut v = load(data);
        // Skipped until its CLI, or its usage read, said it resets [D74].
        if why == "limited" && !left {
            let model = (f.models.get(b).cloned())
                .or(spec.model.clone())
                .unwrap_or_default();
            let until = (f.resets)
                .or_else(|| crate::usage::frees(data, b, &cur, &model, log::now_ms()))
                .unwrap_or(log::now_ms() + SKIP_MS);
            v["limited"][format!("{b}/{cur}")] = until.into();
            v["limited_at"][format!("{b}/{cur}")] = log::now_ms().into();
            save(data, &v)?;
        }
        v
    };
    let from = label(data, &v, a, &cur);
    let mut target: Option<To>;
    let mut kind = "accounts";
    // Moved to another account by the setting, not past a removed one's limit.
    let mut own = false;
    // The soonest a target out of room frees, for when no target has room.
    let mut soonest = None;
    // Why no agent is next, where Routing names none: said plainly, not as "no room" (proposed).
    let mut why_none = None;
    let mut ran = Value::Null;
    let link = crate::workers::link(data, id);
    // A reviewer's limit, or a fix turn's, is its end: never moved, its result goes on [D3026].
    if to.is_none() && pick.is_none() && link.as_ref().is_some_and(|l| !crate::workers::moves(l)) {
        return Ok(
            json!({"ok": false, "error": "review", "message": "A review's turn ends at its limit."}),
        );
    }
    let worker = link.is_some();
    if to.is_some() {
        target = to;
    } else if worker && pick.is_none() && auto {
        // A worker moves within its own job, never by the session switch; out of it, it holds
        // for the user's call [D2037, D2041, D2028].
        if f.hold.is_some() {
            return Ok(
                json!({"ok": false, "error": "held", "message": "It waits on the user's call."}),
            );
        }
        match crate::routing::next(data, id, &spec, &f, &skip)? {
            Ok((t, r)) => (target, ran, kind) = (Some(t), r, "job"),
            Err(hold) => {
                // Asked under the fence, so a message sent meanwhile is never held behind it.
                let _fence = match fenced(data, &spec, id, &ping)? {
                    Ok(fence) => fence,
                    Err(changed) => return Ok(changed),
                };
                if let Some(hold) = hold {
                    crate::routing::ask(data, id, &hold)?;
                }
                return Ok(
                    json!({"ok": false, "error": "held", "message": "Its job is out; the user decides."}),
                );
            }
        }
    } else if let Some(pick) = pick {
        if (pick == cur && !left) || !accounts_of(&v, b).iter().any(|(x, _)| x == pick) {
            return Ok(
                json!({"ok": false, "error": "bad_account", "message": "Pick another account of this agent."}),
            );
        }
        target = Some((a, pick.to_string(), None, None));
        // A worker's receipt and outcome name the account the user moved it to [D3018].
        if let Some(l) = link.as_ref().filter(|l| l.ran.is_object()) {
            ran = l.ran.clone();
            ran["account"] = Some(pick).filter(|p| !p.is_empty()).into();
            // The user's own pick is no fallback [C38].
            ran["fell_back"] = Value::Null;
            (ran["label"], ran["quota"]) = (
                crate::routing::account_label(data, &v, b, pick).into(),
                Value::Null,
            );
        }
    } else if why == "unresumable" {
        target = Some((a, cur.clone(), None, None));
    } else if !auto {
        return Ok(
            json!({"ok": false, "error": "pick", "message": "Pick an account to switch to."}),
        );
    } else {
        let now = f
            .models
            .get(b)
            .cloned()
            .or(spec.model.clone())
            .unwrap_or_default();
        let mut room = |a: &dyn Adapter, id: &str, m: &str| {
            let r = crate::routing::room(data, &v, a.name(), id, m, 0);
            if let Err(Some(at)) = r {
                soonest = Some(soonest.map_or(at, |s: u64| s.min(at)));
            }
            r.is_ok()
        };
        // The agent's other signed-in accounts go first, where the user turned that on; past a
        // removed account's limit, its login always [D182; session-design-research D100].
        target = (v["move_accounts"] == true || left)
            .then(|| pick_account(data, &v, a, &skip, &spec.cwd, &now, &mut room))
            .flatten()
            .map(|id| (a, id, None, None));
        own = target.is_some() && !left;
        if target.is_none() && v["agents"] == true {
            kind = "agents";
            match pick_agent(data, &v, b, &now, &spec.cwd, &mut room) {
                Ok(t) => target = t,
                Err(why) => why_none = Some(why),
            }
        }
    }
    ms["pick"] = lap().into();
    let Some((to, account, model, effort)) = target else {
        let message = why_none.unwrap_or_else(|| "No other account or agent has room.".into());
        let wait = v["agents"] != true;
        return Ok(
            json!({"ok": false, "error": "no_target", "message": message, "until": soonest, "wait": wait}),
        );
    };
    let to_label = label(data, &v, to, &account);
    let name = (model.as_deref()).and_then(|m| crate::routing::name_of(data, id, to.name(), m));
    // "Opus 5.5 had no account with room, so the next in Write code ran: Codex · GPT-6.1-Sol · High".
    // Only a move this switch made: a user's account pick keeps the start's note in the receipt.
    let moved = ran["note"]
        .as_str()
        .filter(|_| kind == "job" && ran["job"].is_string())
        .map(|n| {
            let words = [
                Some(to.short_label().to_string()),
                name.clone().or(model.clone()),
                effort.as_deref().map(crate::routing::capital),
            ];
            format!(
                "{n}: {}",
                words.into_iter().flatten().collect::<Vec<_>>().join(" · ")
            )
        });
    // Asked again last: a setting turned off meanwhile stops an automatic switch [D51].
    let still = || {
        let v = load(data);
        let on = |k: &str| v[k] == true;
        !auto || (kind != "agents" || on("agents")) && (!own || on("move_accounts"))
    };
    let call = |req| owner::call(data, id, req);
    // A fix turn its limit ended, reported already, isn't carried on: a message sent since goes
    // next [D3026].
    let fixed = (link.as_ref()).is_some_and(|l| crate::workers::fix_ended(l, &f));
    let next = fixed.then(|| crate::queue::first(&spec.dir)).flatten();
    let mut target = Target {
        backend: to.name(),
        account: &account,
        model: model.as_deref(),
        effort: effort.as_deref(),
        name: name.as_deref(),
        label: &to_label,
        from: &from,
        moved: moved.as_deref(),
        next: next.as_deref(),
        ms,
        connections: Value::Null,
    };
    // The move then says which connections changed with it, an automatic one's only word of them,
    // a picked one's after its yes; none changed, nothing [D225]. Read while still on the login it leaves.
    let c = crate::mcp::connectors::changes(data, id, to.name(), &account);
    let some = |k: &str| c[k].as_array().is_some_and(|l| !l.is_empty());
    if some("gained") || some("lost") {
        target.connections = c;
    }
    // A fix turn's queue lock is taken before the fence, as a send and a rewind take them [JR-FX2].
    let fix = link.as_ref().filter(|l| l.review["fix"].is_string());
    let queue = fix.map(|_| crate::queue::hold(&spec.dir)).transpose()?;
    let (_fence, again) = match fenced(data, &spec, id, &ping)? {
        Ok(fenced) => fenced,
        Err(changed) => return Ok(changed),
    };
    // The fix turn reported its limit; the message going next reports the rest, alone [D3026].
    // Marked only once the fence found the log as read: a stale switch launches nothing.
    if let Some(l) = fix {
        let fix = l.review["fix"].as_str().filter(|_| next.is_some());
        crate::workers::handing(data, id, fix)?;
    }
    drop(queue);
    // Whoever picked it, never onto an account Remove is taking or took away, read under the
    // fence that Remove waits out [C40].
    let kept = accounts_of(&load(data), to.name())
        .into_iter()
        .any(|(x, _)| x == account);
    if !kept || core::gone(data, &account) {
        return Ok(
            json!({"ok": false, "error": "removing", "message": "This account is being removed."}),
        );
    }
    // Its limited turn's end, as a send's `before` takes it: this launch is no send, and the
    // daemon's own pass may come only after it, when the next turn has begun.
    core::rewind::ends(&spec, &core::fold(&spec.dir, true)?.fold);
    target.ms["fence"] = lap().into();
    let told = crate::routing::told(data, &spec);
    let mut reply = switch::switch(&told, &f, &again, &call, &target, auto, &still);
    // The turn it carries on reports in place of the one cut, by the log [D2041].
    if reply["ok"] == true && worker && !ran.is_null() {
        let why = ran["fell_back"].as_str().map(String::from);
        crate::routing::set_ran(data, id, ran)?;
        let key = format!("moved:{}", log::now_ms());
        crate::accounts::told(data, id, why.as_deref(), &key)?;
    }
    reply["to"] = to_label.into();
    Ok(reply)
}

type Fence = (File, Option<core::rewind::CheckoutLocks>);

/// The session's fence and its host's answer under it, taken only once the checks are done, so a
/// send never waits on them; a log moved since `ping` is a new look (`Err`, the reply).
fn fenced(
    data: &Path,
    spec: &Spec,
    id: &str,
    ping: &Value,
) -> io::Result<Result<(Fence, Value), Value>> {
    let fence = core::session::fence(data, spec)?;
    let again = owner::call(data, id, json!({"op": "ping"}))?;
    if again["len"] != ping["len"] {
        return Ok(Err(
            json!({"ok": false, "error": "changed", "message": "The session changed while switching. Try again."}),
        ));
    }
    Ok(Ok((fence, again)))
}

/// Whether an account has room for a model by routing's rule [D343]: no limit lately, no window
/// it runs under full. Asked again after its check, whose read is the newest.
type Room<'a> = dyn FnMut(&dyn Adapter, &str, &str) -> bool + 'a;

/// The next account of the same agent, in order, that isn't on the current one's login, has room
/// for `model`, and is signed in with a kind its home keeps apart (proposed).
fn pick_account(
    data: &Path,
    v: &Value,
    a: &dyn Adapter,
    cur: &str,
    cwd: &str,
    model: &str,
    room: &mut Room,
) -> Option<String> {
    let same =
        |id: &str| crate::usage::same_login(data, &crate::usage::load(data), a.name(), id, cur);
    accounts_of(v, a.name())
        .into_iter()
        .map(|(id, _)| id)
        .filter(|id| id != cur)
        .find(|id| {
            // One last seen on the current login is asked first: it may be on another by now.
            (same(id) || room(a, id, model)) && {
                let c = check(a, data, id, cwd);
                let l = c["models"].as_array().filter(|_| !model.is_empty()); // it lists the model
                let fits = l.is_none_or(|l| l.is_empty() || l.iter().any(|x| x == model));
                usable(&c) && !same(id) && room(a, id, model) && fits
            }
        })
}

/// The next entry on another agent in the first job that holds the session's model, in the user's
/// order, on the first of its accounts with room; none and it stays at its limit [D2028, D376];
/// Routing naming no other agent, why, in words. Sign-in counts only where the model needs it,
/// which the agent's own model list already says [D43, D89].
fn pick_agent(
    data: &Path,
    v: &Value,
    from: &str,
    model: &str,
    cwd: &str,
    room: &mut Room,
) -> Result<Option<To>, String> {
    let entries = crate::routing::after(data, from, model)?;
    Ok(entries.into_iter().find_map(|(a, m, e)| {
        let a = agents().find(|x| x.name() == a && x.exe().is_some())?;
        let mut ids = accounts_of(v, a.name()).into_iter().map(|(id, _)| id);
        ids.find_map(|id| {
            if !room(a, &id, &m) {
                return None;
            }
            let c = check(a, data, &id, cwd);
            let listed = (c["models"].as_array().into_iter().flatten()).any(|x| x == m.as_str());
            (c["kept_apart"] == true && listed && room(a, &id, &m))
                .then(|| (a, id, Some(m.clone()), e.clone()))
        })
    }))
}

/// Whether the settings let the daemon act on a limit of `backend`: read once per limit, so off
/// costs nothing [D51].
/// What automatic switching depends on, without the limit times a switch itself writes, so a
/// setting or account change asks again about a session still at its limit [D51].
pub fn switch_settings(data: &Path) -> Value {
    let mut v = load(data);
    (v["limited"], v["limited_at"]) = (Value::Null, Value::Null);
    v
}

/// Something to try: another account of the agent, the move to the next agent, or the login past
/// a removed account's limit (`on`, the account the limit came on) [D182, C40].
pub fn wants(data: &Path, backend: &str, why: &str, on: Option<&str>) -> bool {
    let v = load(data);
    why != "limited"
        || v["agents"] == true
        || v["move_accounts"] == true && accounts_of(&v, backend).len() > 1
        || on.is_some_and(|a| !a.is_empty() && core::gone(data, a))
}

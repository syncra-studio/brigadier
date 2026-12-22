//! A new model, effort or level given to the child that runs, between turns or in one.

use super::{CONFIRM_WAIT, Call, Running, level};
use crate::adapters::{self, Delivery, Retune};
use crate::fold::Fold;
use crate::{Spec, as_run};
use serde_json::{Value, json};
use std::thread;
use std::time::{Duration, Instant};

/// A setup handed to the idle child and confirmed: the message's frame as it goes now. What the child
/// runs with is noted whatever comes of the message: never asked twice, and after a failure not
/// known, so the next message starts it again with its setup.
pub(super) fn retuned(
    spec: &Spec,
    call: Call,
    base: &mut Value,
    child: Running,
    bytes: String,
    ids: &[String],
) -> Result<(), Value> {
    let took = confirm(spec, call, base, child, bytes, ids);
    if took.as_ref().is_err_and(|(r, _)| r["error"] == "no_child") {
        return Err(took.unwrap_err().0);
    }
    if let Ok(Some(level)) = &took {
        base["setup"]["level"] = level.as_str().into();
    }
    let now = base["setup"].clone();
    let now = took.as_ref().map_or(json!({"unknown": true}), |_| now);
    let noted = call(json!({"op": "note", "data": {"event": "retuned", "setup": now}}));
    took.map_err(|(err, _)| err)?;
    noted.map_err(|e| json!({"ok": false, "error": e.to_string()}))?;
    // The confirming moved the log: the message goes only if nothing else did.
    base["if_len"] = idle(spec, call, true)?.0.into();
    Ok(())
}

/// Hands a setup to the idle child on its own, then waits for its reply to each request: the turn
/// goes on only once every one succeeded, at the level the child says it took. An error or no
/// reply refuses the turn, and nothing is recorded as applied [D175, D222]. The error's bool says
/// whether the child's setup is now uncertain (a timeout, uncertain delivery, or partial batch).
fn confirm(
    spec: &Spec,
    call: Call,
    base: &Value,
    child: Running,
    bytes: String,
    ids: &[String],
) -> Result<Option<String>, (Value, bool)> {
    let refused = |why: String| {
        let message = format!("Its agent didn't take the new model or level ({why})");
        json!({"ok": false, "result": "refused", "error": "setup", "why": why, "message": message})
    };
    // Its own each try: a repeat under one id is never delivered, so its answer never comes.
    let cid = format!(
        "{}.setup-{}",
        base["cid"].as_str().unwrap_or(""),
        ids.concat()
    );
    let mut req = json!({"op": "input", "cid": cid, "origin": base["origin"], "backend": base["backend"],
                         "bytes": bytes, "control": {"kind": "retune"}});
    if let Some(spawn) = child.filter(|spawn| *spawn > 0) {
        req["spawn"] = spawn.into();
    }
    let reply = call(req).map_err(|e| (refused(e.to_string()), true))?;
    if reply["error"] == "no_child" {
        return Err((reply, false));
    }
    if reply["result"] != "delivered" {
        let uncertain = reply["result"] == "logged";
        return Err((
            refused(format!("the new setup wasn't delivered: {reply}")),
            uncertain,
        ));
    }
    let started = Instant::now();
    loop {
        let f = crate::fold(&spec.dir, true).map_err(|e| (refused(e.to_string()), true))?;
        let got: Vec<Value> = (ids.iter())
            .filter_map(|id| f.fold.replies.get(id).cloned())
            .collect();
        if let Some(e) = got.iter().find_map(|r| r["error"].as_str()) {
            return Err((refused(e.into()), ids.len() > 1));
        }
        if got.len() == ids.len() {
            return Ok(got
                .iter()
                .find_map(|r| r["level"].as_str().map(String::from)));
        }
        if started.elapsed() > CONFIRM_WAIT {
            return Err((
                refused("the agent didn't confirm its new setup".into()),
                true,
            ));
        }
        thread::sleep(Duration::from_millis(50));
    }
}

/// The host's log length, then its fold: a restart or picked switch is refused if anything comes
/// between judging it idle and spawning. A picked switch also works with no child left alive.
pub(super) fn idle(spec: &Spec, call: Call, needs_child: bool) -> Result<(u64, Fold), Value> {
    let changed = json!({"ok": false, "result": "refused", "error": "changed"});
    let ping =
        call(json!({"op": "ping"})).map_err(|e| json!({"ok": false, "error": e.to_string()}))?;
    if !needs_child
        && !ping["caps"]
            .as_array()
            .is_some_and(|caps| caps.iter().any(|c| c == "switch"))
    {
        return Err(
            json!({"ok": false, "result": "refused", "error": "old_host", "message": "This chat's host is on an older build. It moves to the new one once nothing runs."}),
        );
    }
    let len = ping["len"].as_u64().ok_or(changed.clone())?;
    let f =
        crate::fold(&spec.dir, true).map_err(|e| json!({"ok": false, "error": e.to_string()}))?;
    match f.fold.turn.is_none() && (!needs_child || ping["child"].is_number()) {
        true => Ok((len, f.fold)),
        false => Err(changed),
    }
}

/// A new level, model or effort reaches a running child at once, the turn going on [D17, D166]: as
/// its agent's own requests where it takes them mid-turn, confirmed and recorded as what the child
/// runs with. One that takes them only with a turn start (Codex) gets them with its next. A
/// stricter level isn't sent: `rebirth::due` stops the running step and carries on under it [D70].
pub fn relevel(spec: &Spec, f: &Fold, child: Running, call: Call, cid: &str) -> Result<(), Value> {
    let Some(g) = f.given.as_ref() else {
        return Ok(());
    };
    let backend = f.turn.as_ref().map_or(&f.backend, |t| &t.backend);
    let Some(a) = adapters::get(backend) else {
        return Ok(());
    };
    let held = crate::projects::held(&crate::data_of(spec), spec);
    // A refused level counts as Ask, as `rebirth::stricter` reads it: it stops the step.
    let want = level(spec, a, held).unwrap_or(Some("ask"));
    let rank = |l: Option<&str>| ["ask", "auto", "full"].iter().position(|x| Some(*x) == l);
    // But Ask on a turn its auto check gave no verdict on, which `due` leaves be [D455].
    let unchecked = f.turn.as_ref().is_some_and(|t| t.unchecked);
    let (w, was) = (rank(want), rank(g["level"].as_str()));
    if w.is_some() && w < was && !unchecked {
        return Ok(());
    }
    let given = |k: &str| g[k].as_str().map(String::from);
    // Under Settings › Routing's rules; a model they bar waits for the turn start that refuses it.
    let at = |effort: Option<String>| {
        let next = Spec {
            level: want.map(String::from),
            model: given("model"),
            effort,
            ..as_run(spec, f, backend, None)
        };
        let next = next.ruled(backend).ok()?;
        let last = Spec {
            level: given("level"),
            model: given("model"),
            effort: given("effort"),
            ..next.clone()
        };
        if (&last.level, &last.model, &last.effort) == (&next.level, &next.model, &next.effort) {
            return None;
        }
        match a.retune(&last, &next) {
            Retune::Confirm(Delivery::Stdin(bytes), ids) => Some((last, next, bytes, ids)),
            _ => None,
        }
    };
    // A model picked while it runs waits for the next turn, its effort with it
    // [session-design-research D103].
    let cur_model = f
        .models
        .get(backend)
        .or_else(|| spec.model.as_ref().filter(|_| backend == &spec.backend));
    let same = cur_model.map(String::as_str) == given("model").as_deref();
    let effort = match same {
        true => f.efforts.get(backend).cloned().or_else(|| {
            spec.effort
                .clone()
                .filter(|_| backend == &spec.backend && !f.models.contains_key(backend))
        }),
        false => given("effort"),
    };
    // An effort it takes only with a restart waits too; a new level still goes now.
    let Some((last, next, bytes, ids)) = at(effort).or_else(|| at(given("effort"))) else {
        return Ok(());
    };
    let base = json!({"cid": cid, "origin": "user", "backend": backend});
    // Unconfirmed, what the child runs with is unknown: the next message restarts it, as `retuned`'s.
    // The wider level it may have is kept apart, for a stricter one to still stop its step.
    // A definite refusal leaves the child on its old setup, so nothing is marked unknown or tried.
    let took = confirm(spec, call, &base, child, bytes, &ids).map_err(|(err, uncertain)| {
        if uncertain {
            let mut setup = g.clone();
            setup["unknown"] = true.into();
            if w > was {
                setup["tried"] = want.into();
            }
            let _ = call(json!({"op": "note", "data": {"event": "retuned", "setup": setup}}));
        }
        err
    })?;
    let mut setup = g.clone();
    // A level confirmed now: one an earlier unconfirmed change tried is no longer in doubt.
    if last.level != next.level {
        setup.as_object_mut().map(|o| o.remove("tried"));
    }
    if last.model != next.model {
        setup.as_object_mut().map(|o| o.remove("real"));
    }
    setup["level"] = took.as_deref().or(want).into();
    (setup["model"], setup["effort"]) = (next.model.into(), next.effort.into());
    let note = json!({"op": "note", "data": {"event": "retuned", "setup": setup}});
    call(note).map_err(|e| json!({"ok": false, "error": e.to_string()}))?;
    Ok(())
}

/// Whether another agent, login, model, effort, speed or level is picked for the next turn: what
/// the running one never read goes there, never on as this one's. Read in an agent's helper, from
/// its session's folder.
pub(crate) fn switching(dir: &std::path::Path) -> bool {
    let Ok(f) = crate::fold(dir, true).map(|f| f.fold) else {
        return false;
    };
    if f.picked.is_some() {
        return true;
    }
    let Some(g) = f.given.as_ref() else {
        return false;
    };
    let backend = f.turn.as_ref().map_or(&f.backend, |t| &t.backend);
    if let Some(m) = f.models.get(backend) {
        let effort = f.efforts.get(backend).map(String::as_str);
        if g["model"].as_str() != Some(m.as_str())
            || g["effort"].as_str() != effort
            || (g["fast"] == true) != f.fast.contains(backend)
        {
            return true;
        }
    }
    let spec: Option<Spec> = std::fs::read(dir.join("session.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .map(|mut s: Spec| {
            s.dir = dir.to_path_buf();
            s
        });
    if let (Some(spec), Some(a)) = (spec, adapters::get(backend)) {
        let held = crate::projects::held(&crate::data_of(&spec), &spec);
        let want = level(&spec, a, held).unwrap_or(Some("ask"));
        if g["level"].as_str() != want {
            return true;
        }
    }
    false
}

/// Marks a launch's setup: held to Ask by its project [D166], and a worker's lead's level now,
/// `ask` while the lead's project holds it. The fold sends its approvals to the lead within that.
/// shortcut: read at the worker's turn start, so a lead's switch counts from the worker's next turn.
pub(crate) fn marks(spec: &Spec, held: bool, setup: &mut Value) {
    if held {
        setup["held"] = true.into();
    }
    if setup["worker"] == true {
        setup["lead"] = lead_level(spec).into();
    }
}

fn lead_level(spec: &Spec) -> Option<&'static str> {
    let link: Value =
        serde_json::from_slice(&std::fs::read(spec.dir.join("worker.json")).ok()?).ok()?;
    let data = crate::data_of(spec);
    let lead = crate::load(&data, link["parent"].as_str()?).ok()?;
    let held = crate::projects::held(&data, &lead);
    level(&lead, adapters::get(&lead.backend)?, held).ok()?
}

/// A given setup without its marks: being held or a lead's level changes no model, effort or level
/// by itself, so it never retunes.
pub(super) fn unheld(given: &Value) -> Value {
    let mut given = given.clone();
    (given.as_object_mut()).map(|o| (o.remove("held"), o.remove("lead")));
    given
}

//! Going on after a hold: a worker never started is made, one that ran is moved, on the pick.

use super::*;

/// Goes on after a hold: on `entry` (the card's), else as picked. One never started is made
/// now; one that ran is moved through the switch path, behind its divider [D241, D245]. With
/// `card`, the hold whose "Use" picked `entry`: an entry with no room now is refused and the card
/// drawn again with what has room [C22].
pub(super) fn go(
    data: &Path,
    wid: &str,
    entry: Option<&Value>,
    card: Option<&Value>,
    note: Option<&Value>,
) -> io::Result<Value> {
    let l = workers::link(data, wid).ok_or_else(|| io::Error::other("not a worker"))?;
    let spec = core::load(data, wid)?;
    let f = core::fold(&spec.dir, true)?.fold;
    // Where it runs now: a move in its job may have taken it to another agent.
    let now = if f.backend.is_empty() {
        &spec.backend
    } else {
        &f.backend
    };
    let mut backend = entry.map_or(now.clone(), |e| str_of(e, "agent").into());
    let mut a = adapters::get(&backend).ok_or_else(|| io::Error::other("unknown agent"))?;
    let parent = core::load(data, &l.parent)?;
    let pf = core::fold(&parent.dir, true)?.fold;
    // A held worker may have waited hours: an old account word is checked before the lock [C97].
    super::place::recheck(data, &parent.cwd);
    let mut ran = l.ran.clone();
    let switched = core::fold::switchable(&f).is_some();
    let (model, effort, account) = match entry {
        Some(e) => {
            let _one = lock(data)?;
            let groups = groups(data, Some(wid));
            let rules = table(data, &groups)["rules"].clone();
            let id = str_of(e, "model");
            let m = model_of(&groups, &backend, id).cloned().unwrap_or_default();
            // The card's effort within the user's rules, as any pick's [D338].
            let rules = rules.as_array().map_or(&[][..], Vec::as_slice);
            let (effort, capped) = match effort_of(rules, &backend, &m, e["effort"].as_str()) {
                Ok(x) => x,
                Err(why) => return Ok(json!({"ok": false, "error": "invalid", "message": why})),
            };
            let base = account_for(data, &parent, &pf, &backend);
            let placed = place(data, a, id, &base, &spec.cwd, wid, &[], true);
            if let (Err(at), Some(card)) = (&placed, card) {
                let t = table(data, &groups);
                let job = card["job"].as_str();
                let mut hold = card.clone();
                hold["use"] = super::hold::other(data, &groups, &t, job, &parent, &pf);
                drop(_one);
                // Under Stop's lock, and only while the same card still waits: a Stop meanwhile wins.
                let root = crate::workers::place(data, wid).0;
                let _family = crate::workers::family_lock(data, &root)?;
                let stopped = crate::workers::record(data, &l.parent, wid)
                    .is_some_and(|r| r.state == "stopped");
                if stopped || !waits_on(data, wid, str_of(card, "id"))? {
                    return Ok(not_waiting());
                }
                let (id, _) = draw(data, wid, &hold)?;
                let when = at.map_or("now".into(), |at| format!("until {}", clock(at)));
                let name = m.get("name").unwrap_or(&e["model"]).as_str().unwrap_or("");
                return Ok(json!({"ok": false, "error": "full", "request": id,
                    "message": format!("{name} has no room {when}. The card shows what does.")}));
            }
            let (account, kept) = placed.unwrap_or_else(|_| {
                (
                    base.clone(),
                    json!({"label": label(data, &accounts::load(data), &backend, &base)}),
                )
            });
            let why = match fell_back(data, &parent, &pf, &backend, &account) {
                Ok(why) => why,
                Err(why) => return Ok(json!({"ok": false, "error": "sign_in", "message": why})),
            };
            // It keeps its job (or a row from before jobs), its retry and what failed.
            let effort_ran = effort
                .clone()
                .or_else(|| m["default_effort"].as_str().map(String::from));
            let now = json!({"agent": backend, "model": e["model"], "effort": effort_ran, "account": account,
                "name": m.get("name").unwrap_or(&e["model"]), "label": kept["label"], "quota": kept["quota"],
                "capped": capped, "note": "the user chose this model", "fell_back": why});
            for (k, v) in now.as_object().into_iter().flatten() {
                ran[k] = v.clone();
            }
            (e["model"].as_str().map(String::from), effort, account)
        }
        None => {
            let mut account = match switched {
                true => f.accounts.get(&backend).cloned().unwrap_or_default(),
                false => str_of(&ran, "account").into(),
            };
            let mut model = ran["model"].as_str().map(String::from);
            let mut effort = l.ran["effort"].as_str().map(String::from);
            let v = accounts::load(data);
            // If Wait expired because another entry/account in the job reset sooner, or the old
            // account was removed, re-place onto what actually has room now.
            let removed = !account.is_empty()
                && !accounts_of(&v, &backend)
                    .iter()
                    .any(|(id, _)| id == &account);
            let placed = if removed {
                Err(None)
            } else {
                let _one = lock(data)?;
                place(
                    data,
                    a,
                    model.as_deref().unwrap_or(""),
                    &account,
                    &spec.cwd,
                    wid,
                    &[],
                    false,
                )
            };
            let mut room = match placed {
                Ok((alt, kept)) => {
                    (account, ran["account"], ran["label"], ran["quota"]) = (
                        alt.clone(),
                        alt.into(),
                        kept["label"].clone(),
                        kept["quota"].clone(),
                    );
                    true
                }
                Err(_) => false,
            };
            // With Routing off, only another account of its own model.
            if !room && !switched && super::super::on(data) {
                let flags = |k: &str| match k {
                    "--job" => l.asked["job"].as_str().map(String::from),
                    "--agent" => l.asked["agent"].as_str().map(String::from),
                    "--model" => l.asked["model"].as_str().map(String::from),
                    "--effort" => l.asked["effort"].as_str().map(String::from),
                    "board" => super::super::pick::board_of(&l),
                    _ => None,
                };
                if let Ok(p) = super::resolve(data, &l.parent, &parent, &pf, &flags, wid, None)
                    && p.hold.is_null()
                    && let Some(na) = adapters::get(&p.agent)
                {
                    (backend, a, model, effort, account, ran) = (
                        p.agent,
                        na,
                        p.model,
                        p.effort,
                        p.account.unwrap_or_default(),
                        p.ran,
                    );
                    ran["named"] = l.ran["named"].clone();
                    room = true;
                }
            } else if !room
                && switched
                && let Ok(Ok(((na, alt, m, eff), next_ran))) =
                    crate::routing::next(data, wid, &spec, &f, &account, removed)
            {
                (backend, a, model, effort, account, ran) =
                    (na.name().into(), na, m, eff, alt, next_ran);
                room = true;
            }
            if switched && str_of(&ran, "account") != account.as_str() {
                ran["account"] = account.clone().into();
                ran["label"] = label(data, &v, &backend, &account).into();
                ran["quota"] = Value::Null;
            }
            if usage::usable(data, &backend, &account) == Some(false) {
                let who = if account.is_empty() {
                    "This computer's login"
                } else {
                    ran["label"].as_str().unwrap_or("Its account")
                };
                let why = format!(
                    "{who} ({}) is signed out, so this worker waits. Sign in and it goes on.",
                    a.label()
                );
                let key = format!("held:{}", f.hold.as_ref().map_or("", |h| str_of(h, "id")));
                if ran["signed_out"] != key.as_str() {
                    accounts::told(data, wid, Some(&why), &key)?;
                    ran["signed_out"] = key.into();
                    set_ran(data, wid, ran)?;
                }
                return Ok(json!({"ok": false, "error": "sign_in", "message": why}));
            }
            if !room {
                return Ok(json!({"ok": false, "error": "full", "message": "Still out of quota."}));
            }
            (model, effort, account)
        }
    };
    if switched {
        let reply = crate::switching::switch_to(data, wid, (a, account, model, effort))?;
        if reply["ok"] == true {
            let why = entry.and(ran["fell_back"].as_str()).map(String::from);
            set_ran(data, wid, ran)?;
            accounts::told(
                data,
                wid,
                why.as_deref(),
                &format!("moved:{}", log::now_ms()),
            )?;
            if let Some(note) = note {
                owner::call(data, wid, json!({"op": "note", "data": note}))?;
            }
        }
        return Ok(reply);
    }
    let account = Some(account).filter(|x| !x.is_empty());
    unhold(
        data, &l.parent, wid, &backend, model, effort, account, ran, note,
    )
}

/// A worker held before it started goes on, on what the user's call gave it: logs `note` before
/// spawning `begin` so a crash in between never leaves an active hold card on a failed start.
#[allow(clippy::too_many_arguments)]
fn unhold(
    data: &Path,
    pid: &str,
    wid: &str,
    backend: &str,
    model: Option<String>,
    effort: Option<String>,
    account: Option<String>,
    ran: Value,
    note: Option<&Value>,
) -> io::Result<Value> {
    let not = || io::Error::other("It isn't held.");
    let root = workers::record(data, pid, wid).ok_or_else(not)?.root;
    {
        let _family = workers::family_lock(data, &root)?;
        let mut r =
            (workers::record(data, pid, wid).filter(|r| r.state == "held")).ok_or_else(not)?;
        let mut spec = core::load(data, wid)?;
        (spec.backend, spec.model, spec.effort, spec.starts_on) = (
            backend.into(),
            model.clone(),
            effort.clone(),
            account.clone(),
        );
        core::write_atomic(
            &spec.dir.join("session.json"),
            serde_json::to_string_pretty(&spec)?.as_bytes(),
        )?;
        (r.backend, r.model, r.effort, r.account) = (backend.into(), model, effort, account);
        (r.pick, r.hold, r.state) = (ran.clone(), Value::Null, "starting".into());
        workers::save(data, pid, &r)?;
        set_ran(data, wid, ran)?;
    }
    if let Some(note) = note {
        settle(data, wid, note.clone())?;
    }
    workers::begin(data, pid, wid);
    Ok(json!({"ok": true}))
}

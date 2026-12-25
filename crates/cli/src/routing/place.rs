//! Where a worker's model runs: the account by D2040, and where the user moves work to other
//! accounts the one with room, its pick reserved till it ends [D2040, D51, D343].

use super::receipt::label;
use super::*;
use std::collections::HashMap;
use std::path::PathBuf;

/// The account work on `agent` takes by D2040: the parent's own on the parent's agent, else that
/// agent's starting account; "" is the computer's login.
pub(crate) fn account_for(data: &Path, parent: &Spec, f: &Fold, agent: &str) -> String {
    match agent == models::next_agent(parent, f) {
        true => f.accounts.get(agent).cloned(),
        false => {
            let spec = Spec {
                backend: agent.into(),
                ..Default::default()
            };
            accounts::starting(data, spec).starts_on
        }
    }
    .unwrap_or_default()
}

/// Why work on `agent` that `place` put on `placed` is on this computer's login when the user
/// picked another account with Use [C36, C38, D2040]: Ok(Some) for its note, Err where that login
/// can't be used either, which only switching off lets through (`place` takes the D2040 account
/// unchecked then). The parent's own account, or an added one placed, is no fallback.
pub(super) fn fell_back(
    data: &Path,
    parent: &Spec,
    f: &Fold,
    agent: &str,
    placed: &str,
) -> Result<Option<String>, String> {
    if !placed.is_empty() || agent == models::next_agent(parent, f) {
        return Ok(None);
    }
    let spec = Spec {
        backend: agent.into(),
        ..Default::default()
    };
    let (spec, c) = accounts::picked(data, spec);
    if spec.starts_on.is_none() {
        return accounts::fell_back(data, &spec, c.as_ref(), "worker", None);
    }
    // Its Use pick usable since `place` chose the login: nothing to tell, but the login it runs on
    // must still be one Providers shows [C36].
    match adapters::get(agent) {
        Some(a) if core::account::login_off(data, agent) => Err(accounts::no_account(a, "worker")),
        Some(a) if !accounts::login_ok(data, a) => {
            Err("This computer's login is signed out. Sign in to start this worker.".into())
        }
        _ => Ok(None),
    }
}

/// Before any start lock, as C66's check: each account of an agent switching automatically whose
/// "usable" is over an hour old, or never read, is checked now, so placement finds one signed out
/// since and no other start waits on it [C97].
/// One at a time, the word read again under the lock: starts at once reuse the check just made,
/// whose later sample would otherwise prune the first one's reservation.
pub(crate) fn recheck(data: &Path, cwd: &str) {
    let v = accounts::load(data);
    let stale =
        |a: &dyn adapters::Adapter, id: &str| usage::usable_lately(data, a.name(), id).is_none();
    let agents: Vec<_> = (accounts::agents())
        .filter(|a| spreads(&v, *a))
        .filter(|a| {
            accounts_of(&v, a.name())
                .iter()
                .any(|(id, _)| stale(*a, id))
        })
        .collect();
    if agents.is_empty() {
        return;
    }
    let Ok(_one) = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(data.join("recheck.lock"))
        .and_then(|f| f.lock().map(|_| f))
    else {
        return;
    };
    // All at once: a start waits for the slowest probe, not for the sum of them [D3000].
    std::thread::scope(|s| {
        for a in agents {
            for (id, _) in accounts_of(&v, a.name()) {
                if stale(a, &id) {
                    s.spawn(move || accounts::check(a, data, &id, cwd));
                }
            }
        }
    });
}

/// Reservations go when their worker ends, a newer sample of their account arrives, or after
/// C1's hour, whichever is first. `u` is `usage.json`, `ended` caches `worker.json` reads per wid.
fn prune_in(data: &Path, u: &Value, held: &mut Value, now: u64) {
    let mut ended: HashMap<String, bool> = HashMap::new();
    for (key, list) in held.as_object_mut().into_iter().flatten() {
        let (agent, account) = key.split_once('/').unwrap_or((key, ""));
        let newest = (usage::of_in(u, agent, account, now).iter())
            .map(|w| w.at)
            .max()
            .unwrap_or(0);
        if let Some(l) = list.as_array_mut() {
            l.retain(|r| {
                let at = r["at"].as_u64().unwrap_or(0);
                let wid = str_of(r, "wid");
                let done = *ended.entry(wid.into()).or_insert_with(|| {
                    match workers::link(data, wid) {
                        Some(l) => !l.last.is_null(),
                        // Deleted or failed before `worker.json` was written (allow 30s for `make`).
                        None => now.saturating_sub(at) > 30_000,
                    }
                });
                now.saturating_sub(at) < usage::STALE_MS && newest <= at && !done
            });
        }
    }
}

/// One disk read of accounts, usage, settings and pruned reservations for a read-only preview pass.
pub(super) struct Snapshot {
    pub data: PathBuf,
    pub accounts: Value,
    pub usage: Value,
    pub reservations: Value,
    pub settings: Value,
    pub now: u64,
}

impl Snapshot {
    pub(super) fn load(data: &Path) -> Self {
        let now = log::now_ms();
        let accounts = accounts::load(data);
        let usage = usage::load(data);
        let settings = settings::read(data);
        let mut reservations = read(&data.join(RESERVED));
        prune_in(data, &usage, &mut reservations, now);
        Self {
            data: data.to_path_buf(),
            accounts,
            usage,
            reservations,
            settings,
            now,
        }
    }
}

/// Whether new work on `a` spreads across its accounts by quota: only where it keeps several and
/// the user moves work to other accounts at a limit; else it starts on its base alone, as a
/// one-login agent's does [D51, D182].
pub(crate) fn spreads(v: &Value, a: &dyn adapters::Adapter) -> bool {
    a.accounts().is_some() && v["move_accounts"] == true
}

/// Whether `place` found no room on `a` because none of its eligible accounts (`base` alone unless
/// work `spreads`) is usable, by their last checks: signing in fixes that, no reset does.
pub(super) fn signed_out(v: &Value, u: &Value, a: &dyn adapters::Adapter, base: &str) -> bool {
    let name = a.name();
    let auto = spreads(v, a);
    accounts_of(v, name)
        .iter()
        .filter(|(id, _)| auto || id == base)
        // One with free models is usable signed out, so it waits for its reset.
        .all(|(id, _)| {
            !usage::usable_in(u, name, id)
                .unwrap_or_else(|| u[usage::key(name, id)]["signed_in"] != false)
        })
}

/// Read-only `place` over a `Snapshot`, doing zero disk I/O per job entry.
pub(super) fn place_in(
    snap: &Snapshot,
    a: &dyn adapters::Adapter,
    model: &str,
    local: bool,
    base: &str,
) -> Result<String, Option<u64>> {
    let name = a.name();
    let auto = spreads(&snap.accounts, a);
    // `base` alone unless work spreads, while it's listed and usable: never a removed login [#1056].
    let ids: Vec<String> = (accounts_of(&snap.accounts, name).into_iter())
        .map(|(id, _)| id)
        .filter(|id| auto || id == base)
        .filter(|id| usage::usable_in(&snap.usage, name, id).unwrap_or(true))
        .collect();
    let mut soonest: Option<u64> = None;
    let mut with_room = vec![];
    for id in ids {
        let key = format!("{name}/{id}");
        let n = if auto {
            snap.reservations[&key].as_array().map_or(0, Vec::len) as u32
        } else {
            0
        };
        let (v, u) = (&snap.accounts, &snap.usage);
        match room_in(v, u, name, &id, model, local, n, snap.now) {
            Ok((_, rank)) => with_room.push((id, rank)),
            Err(at) => soonest = at.map_or(soonest, |at| Some(soonest.map_or(at, |s| s.min(at)))),
        }
    }
    with_room.sort_by_key(|r| r.1);
    let first = with_room.first().ok_or(soonest)?;
    let kept = with_room.iter().find(|r| r.0 == base);
    Ok(kept.unwrap_or(first).0.clone())
}

/// Where `model` of `agent` runs [D2040, D51], under the caller's lock: `base` alone unless work
/// `spreads`; then `base` while it has room, else across usable accounts the account with room
/// whose shortest window resets soonest, its pick reserved for `wid`. Room: each window under 100%, or unknown, and no limit
/// lately. Each live reservation counts on its
/// account's shortest window, 10 points of 5 hours and less of a longer one, until its worker
/// ends, a newer sample comes or an hour passes (proposed, Codex review 3).
/// Its quota at the start, or the soonest reset of those without room. `wid` "": placed only to
/// be shown, nothing reserved (a card the user may never press, D352). `ask`: an account never
/// checked is, which runs its CLI; else it's taken as usable.
#[allow(clippy::too_many_arguments)]
pub(super) fn place(
    data: &Path,
    a: &dyn adapters::Adapter,
    model: &str,
    base: &str,
    cwd: &str,
    wid: &str,
    skip: &[&str],
    ask: bool,
) -> Result<(String, Value), Option<u64>> {
    let name = a.name();
    let v = accounts::load(data);
    let u = usage::load(data);
    let now = log::now_ms();
    let local = local(data, name, model);
    let auto = spreads(&v, a);
    let mut held = read(&data.join(RESERVED));
    prune_in(data, &u, &mut held, now);
    // `base` alone unless work spreads, while it's listed: never a removed login [#1056].
    let ids: Vec<String> = (accounts_of(&v, name).into_iter().map(|(id, _)| id))
        .filter(|id| (auto || id == base) && !skip.contains(&id.as_str()))
        // Its last check's word, so a pick makes no sample newer than the reservations.
        .filter(|id| {
            !auto
                || usage::usable_in(&u, name, id)
                    .unwrap_or_else(|| !ask || accounts::usable(&accounts::check(a, data, id, cwd)))
        })
        .collect();
    let mut soonest: Option<u64> = None;
    let mut with_room = vec![];
    for id in ids {
        let key = format!("{name}/{id}");
        // Not its own: an answer tried again, or a move, replaces it below.
        let n = if auto {
            (held[&key].as_array().into_iter().flatten())
                .filter(|r| r["wid"] != wid)
                .count()
        } else {
            0
        } as u32;
        match room_in(&v, &u, name, &id, model, local, n, now) {
            Ok((quota, rank)) => with_room.push((id, rank, quota)),
            Err(at) => soonest = at.map_or(soonest, |at| Some(soonest.map_or(at, |s| s.min(at)))),
        }
    }
    with_room.sort_by_key(|r| r.1);
    let first = with_room.first().ok_or(soonest)?;
    // `base` while it has room: work moves only at a limit, as Settings words it [D51].
    let kept = with_room.iter().find(|r| r.0 == base);
    let (id, _, quota) = kept.unwrap_or(first).clone();
    if auto && !wid.is_empty() {
        // One per worker: an answer tried again, or a move, replaces its last.
        for list in held
            .as_object_mut()
            .into_iter()
            .flat_map(|m| m.values_mut())
        {
            if let Some(l) = list.as_array_mut() {
                l.retain(|r| r["wid"] != wid);
            }
        }
        let key = format!("{name}/{id}");
        if !held[&key].is_array() {
            held[&key] = json!([]);
        }
        held[&key]
            .as_array_mut()
            .unwrap()
            .push(json!({"wid": wid, "at": now}));
        let _ = core::write_atomic(&data.join(RESERVED), held.to_string().as_bytes());
    }
    let label = label(data, &v, name, &id);
    Ok((id, json!({"label": label, "quota": quota})))
}

/// The account new work with `model` on `a` starts on now, the one every screen names as in use:
/// `place`'s own pick from `base`, the Use pick or the login it fell back to, so Routing, starts
/// and screens never differ [D182]; nothing reserved. One `fits` says can't run the model or effort
/// asked is passed for the next. None with room, or none that fits, `base`, where the work waits.
/// The pick stays the user's own: a switch never moves it (proposed). `ask` as `place`'s.
pub(crate) fn starts_on(
    data: &Path,
    a: &dyn adapters::Adapter,
    model: &str,
    base: &str,
    cwd: &str,
    ask: bool,
    fits: &dyn Fn(&str) -> bool,
) -> String {
    let mut skip: Vec<String> = vec![];
    loop {
        let skipped: Vec<&str> = skip.iter().map(String::as_str).collect();
        match place(data, a, model, base, cwd, "", &skipped, ask) {
            Ok((id, _)) if fits(&id) => return id,
            Ok((id, _)) => skip.push(id),
            Err(_) => return base.into(),
        }
    }
}

/// Whether `name`'s account `id` has room for `model` by `place`'s rule, `n` reservations counted
/// on it: its quota and rank, or out of room the soonest its limit mark or a full window frees.
pub(crate) fn room(
    data: &Path,
    v: &Value,
    name: &str,
    id: &str,
    model: &str,
    n: u32,
) -> Result<(Value, (u64, u32)), Option<u64>> {
    let local = local(data, name, model);
    let u = usage::load(data);
    room_in(v, &u, name, id, model, local, n, log::now_ms())
}

/// The same word for the screens, nothing reserved: whether `id` has room for a model with no limit of its own, and
/// each model that differs, by its id: one at its own limit, or one running on this computer.
pub(crate) fn rooms(data: &Path, v: &Value, u: &Value, name: &str, id: &str) -> (bool, Value) {
    let now = log::now_ms();
    let has = |model: &str, local| room_in(v, u, name, id, model, local, 0, now).is_ok();
    let any = has("", false);
    let windows = usage::of_in(u, name, id, now).into_iter();
    let marked = format!("{name}/");
    let marks = (v["limited"].as_object().into_iter().flatten())
        .filter_map(|(k, _)| Some(k.strip_prefix(&marked)?.split_once('#')?.1.to_string()));
    let locals = (crate::commit::models(data, name).into_iter()).filter(|m| m.local);
    let own = (windows
        .flat_map(|w| w.models.unwrap_or_default())
        .chain(marks))
    .map(|m| (m, false))
    .chain(locals.map(|m| (m.id, true)));
    let differs: serde_json::Map<String, Value> = own
        .map(|(m, local)| (has(&m, local), m))
        .filter(|(room, _)| *room != any)
        .map(|(room, m)| (m, room.into()))
        .collect();
    (any, differs.into())
}

fn local(data: &Path, agent: &str, model: &str) -> bool {
    (crate::commit::models(data, agent).iter()).any(|m| m.local && m.id == model)
}

#[allow(clippy::too_many_arguments)]
fn room_in(
    v: &Value,
    u: &Value,
    name: &str,
    id: &str,
    model: &str,
    local: bool,
    n: u32,
    now: u64,
) -> Result<(Value, (u64, u32)), Option<u64>> {
    // An account's limit never keeps out a model running on this computer.
    if local {
        return Ok((Value::Null, (u64::MAX, 10 * n)));
    }
    let key = format!("{name}/{id}");
    let ws: Vec<usage::Window> = (usage::of_in(u, name, id, now).into_iter())
        .filter(|w| {
            w.models
                .as_ref()
                .is_none_or(|m| m.iter().any(|x| x == model))
        })
        .collect();
    // A limit lately keeps it out until its time unless a sample newer than the mark says
    // otherwise: one model's window at its limit leaves another with room on the account. So does
    // one of the same login under another home, a linked one too, while each is still that login.
    let same = (usage::twins(v, u, name, id).into_iter()).map(|x| format!("{name}/{x}"));
    // One model's own mark leaves the others, and only a window of its own ends it.
    let until = std::iter::once(key)
        .chain(same)
        .flat_map(|k| [(accounts::model_key(&k, model), true), (k, false)])
        .filter_map(|(k, own)| {
            let marked = v["limited_at"][&k].as_u64().unwrap_or(0);
            // An ended plan's usage still reads, so no reading lifts a credits mark.
            let known = v["credits"][&k].is_null()
                && (ws.iter())
                    .any(|w| w.used.is_some() && w.at > marked && (!own || w.models.is_some()));
            v["limited"][&k].as_u64().filter(|u| now < *u && !known)
        })
        .max();
    if until.is_some() {
        return Err(until);
    }
    // Every window it runs under, full only at 100, reservations counted on the shortest only, by
    // its length [D343].
    let short = ws.iter().min_by_key(|w| w.minutes.unwrap_or(u64::MAX));
    let shortest = |w: &usage::Window| short.is_some_and(|s| s.minutes == w.minutes);
    let taken = |w: &usage::Window| (3000 * n).div_ceil(w.minutes.unwrap_or(300).max(300) as u32);
    let used = |w: &usage::Window| w.used.map(|u| u + if shortest(w) { taken(w) } else { 0 });
    let full = ws.iter().find(|w| used(w).is_some_and(|u| u >= 100));
    if let Some(w) = full {
        return Err(w.resets);
    }
    let quota = short.filter(|w| w.used.is_some()).map_or(
        Value::Null,
        |w| json!({"name": w.name, "used": w.used, "resets": w.resets}),
    );
    let rank = (
        short.and_then(|w| w.resets).unwrap_or(u64::MAX),
        short.and_then(used).unwrap_or(10 * n),
    );
    Ok((quota, rank))
}

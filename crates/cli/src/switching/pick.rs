//! Target account and agent selection for automatic limit switching [D51, D182].

use crate::accounts::{STORE, accounts_of, agents, base, check, load, model_key, save, usable};
use brigadier_core::adapters::Adapter;
use brigadier_core::{Spec, fold::Fold};
use brigadier_frames::log;
use serde_json::Value;
use std::io;
use std::path::Path;

use super::{Room, SKIP_MS, To};

/// Marks account `cur` of `a` at its limit till its reset, and gives the store: for only the models
/// the window that ran out meters, where it doesn't meter all. With no reading of a full window,
/// even once asked, that's the chat's own model: never every model.
pub(super) fn mark(
    data: &Path,
    spec: &Spec,
    f: &Fold,
    a: &dyn Adapter,
    cur: &str,
) -> io::Result<Value> {
    let b = a.name();
    let model = (f.models.get(b).cloned())
        .or(spec.model.clone())
        .unwrap_or_default();
    // From the hit, not from now: a reset gone by before this look frees it.
    let ended = (f.last.as_ref()).and_then(|l| l["ts"].as_u64());
    let since = ended.unwrap_or(0).max(f.finished);
    let until = || {
        (f.resets.filter(|&r| r > since))
            .or_else(|| crate::usage::frees(data, b, cur, &model, since))
            .unwrap_or(since + SKIP_MS)
    };
    // The full window resetting then is the one that ran out; a tie is every model's. One with room
    // left isn't, though it resets then too. Times from a run and a check may differ by seconds.
    let ran_out = || {
        let until = until();
        (crate::usage::of(data, b, cur).into_iter())
            .filter(|w| (w.models.as_ref()).is_none_or(|m| m.contains(&model)))
            .filter(|w| w.used.is_some_and(|u| u >= 100))
            .filter(|w| w.resets.is_some_and(|r| r.abs_diff(until) < 60_000))
            .max_by_key(|w| w.models.is_none())
    };
    // Asked outside the store's lock: it takes seconds. A login Remove took is never asked [#1056].
    let off = cur.is_empty() && brigadier_core::account::login_off(data, b);
    if !f.credits && !off && ran_out().is_none() {
        check(a, data, cur, &spec.cwd);
    }
    let (mut until, window) = (until(), ran_out());
    // No reset lifts it: it's tried again after the fixed wait.
    if f.credits {
        until = until.min(since + SKIP_MS);
    }
    let only = match window {
        _ if f.credits => None,
        Some(w) => w.models,
        None => Some(vec![model]).filter(|m| !m[0].is_empty()),
    };
    let _one = STORE.lock().unwrap();
    let mut v = load(data);
    let key = format!("{b}/{cur}");
    let now = log::now_ms();
    // Each model's mark is its own, with its own reset, beside every model's.
    let keys = only.map_or_else(
        || vec![key.clone()],
        |l| l.iter().map(|m| model_key(&key, m)).collect(),
    );
    for k in keys {
        // Out of credits since, or that lifted since: this older hit says nothing new.
        let newer = v["credits"][&k].as_u64().is_some_and(|at| at > since);
        if newer && (f.credits || !v["limited"][&k].is_null()) {
            continue;
        }
        // The same limit looked at again keeps its first time, so a reading since still counts.
        let at = v["limited_at"][&k].as_u64().filter(|&at| at > since);
        // This hit is over; a mark made since may be a newer chat's.
        if until <= now && at.is_some() {
            continue;
        }
        v["limited"][&k] = until.into();
        v["credits"][&k] = f.credits.then_some(since).into();
        v["limited_at"][&k] = at.unwrap_or(now).into();
    }
    save(data, &v)?;
    Ok(v)
}

/// Orders an agent's accounts by preference: `preferred` (the Use/placed account) first when it
/// has room, then the remaining accounts ranked by quota room (soonest reset, lowest usage).
fn ordered(data: &Path, v: &Value, a: &dyn Adapter, model: &str) -> Vec<String> {
    let base_id = base(data, v, a.name());
    let first = crate::routing::starts_on(data, a, model, &base_id, "", false, &|_| true);
    let mut ranked: Vec<(u8, (u64, u32), String)> = accounts_of(v, a.name())
        .into_iter()
        .map(|(id, _)| {
            let tier = if id == first {
                0
            } else if id == base_id {
                1
            } else {
                2
            };
            let rank = crate::routing::room(data, v, a.name(), &id, model, 0)
                .map_or((u64::MAX, u32::MAX), |(_, r)| r);
            (tier, rank, id)
        })
        .collect();
    ranked.sort_by_key(|(tier, rank, _)| (*tier, *rank));
    ranked.into_iter().map(|(_, _, id)| id).collect()
}

/// The best other account of the same agent that isn't on the current one's login, has room for
/// `model`, and is signed in with a kind its home keeps apart.
pub(super) fn pick_account(
    data: &Path,
    v: &Value,
    a: &dyn Adapter,
    cur: &str,
    cwd: &str,
    model: &str,
    room: &mut Room,
) -> Option<String> {
    let same = |id: &str| crate::usage::one_quota(&crate::usage::load(data), a.name(), id, cur);
    ordered(data, v, a, model)
        .into_iter()
        .filter(|id| id != cur)
        .find(|id| {
            // One last seen on the current login is asked first: it may be on another by now.
            (same(id) || room(a, id, model)) && {
                let c = check(a, data, id, cwd);
                let l = c["models"].as_array().filter(|_| !model.is_empty());
                let fits = l.is_none_or(|l| l.is_empty() || l.iter().any(|x| x == model));
                usable(&c) && !same(id) && room(a, id, model) && fits
            }
        })
}

/// The first eligible lead backup on another agent, in the user's
/// order, on its best account with room (preferring its Use/placed account); none and it stays at
/// its limit [D2028, D376]. Sign-in counts only where the model needs it, which the agent's own
/// model list already says [D43, D89].
pub(super) fn pick_agent(
    data: &Path,
    v: &Value,
    from: &str,
    session: &str,
    cwd: &str,
    room: &mut Room,
) -> Result<Option<To>, String> {
    let entries = crate::routing::after(data, from, session)?;
    Ok(entries.into_iter().find_map(|(a, m, e)| {
        let a = agents().find(|x| x.name() == a && x.exe().is_some())?;
        ordered(data, v, a, &m).into_iter().find_map(|id| {
            if !room(a, &id, &m) {
                return None;
            }
            let c = check(a, data, &id, cwd);
            let listed = (c["models"].as_array().into_iter().flatten()).any(|x| x == m.as_str());
            (usable(&c) && listed && room(a, &id, &m)).then(|| (a, id, Some(m.clone()), e.clone()))
        })
    }))
}

/// The agent and login the user picked before the limit moved the chat: it goes there at once,
/// whatever the settings, or `Err` is its name where it can't run. None picked, or the same side
/// that is out, none.
pub(super) fn picked(
    data: &Path,
    v: &Value,
    f: &Fold,
    (b, cur): (&str, &str),
    cwd: &str,
    room: &mut Room,
) -> Option<Result<To, String>> {
    let p = f.picked.as_ref()?;
    let id = (p.account.clone())
        .or_else(|| f.accounts.get(&p.backend).cloned())
        .unwrap_or_default();
    if p.backend == b && id == cur {
        return None;
    }
    let Some(a) = agents().find(|x| x.name() == p.backend) else {
        return Some(Err(p.backend.clone()));
    };
    let runs = a.exe().is_some()
        && !brigadier_core::gone(data, &id)
        && accounts_of(v, a.name()).iter().any(|(x, _)| *x == id)
        && room(a, &id, &p.model)
        && {
            let c = check(a, data, &id, cwd);
            let l = c["models"].as_array().filter(|l| !l.is_empty());
            let listed = l.is_none_or(|l| l.iter().any(|x| x == p.model.as_str()));
            let same = p.backend == b
                && crate::usage::one_quota(&crate::usage::load(data), a.name(), &id, cur);
            usable(&c) && listed && !same && room(a, &id, &p.model)
        };
    Some(match runs {
        true => Ok((a, id, Some(p.model.clone()), p.effort.clone())),
        false => Err(label(data, v, a, &id)),
    })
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

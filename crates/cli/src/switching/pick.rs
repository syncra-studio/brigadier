//! Target account and agent selection for automatic limit switching [D51, D182].

use crate::accounts::{accounts_of, agents, base, check, usable};
use brigadier_core::adapters::Adapter;
use serde_json::Value;
use std::path::Path;

use super::{Room, To};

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
    let same =
        |id: &str| crate::usage::same_login(data, &crate::usage::load(data), a.name(), id, cur);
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

/// The next entry on another agent in the first job that holds the session's model, in the user's
/// order, on its best account with room (preferring its Use/placed account); none and it stays at
/// its limit [D2028, D376]. Sign-in counts only where the model needs it, which the agent's own
/// model list already says [D43, D89].
pub(super) fn pick_agent(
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
        ordered(data, v, a, &m).into_iter().find_map(|id| {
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

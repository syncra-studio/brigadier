//! A worker's automatic move at a usage limit: respects the user's "At a usage limit" setting
//! within the worker's own job, holding for the user's call when allowed options run out
//! [D51, D182, D376, D2028, D2037, D2041].

use super::super::hold;
use super::super::place::{account_for, fell_back, place, signed_out, spreads};
use super::super::rules::resolve_effort;
use super::super::*;

/// A worker at its limit moves within its own job [D2037, D2041, D375], respecting the user's
/// "At a usage limit" setting [D51, D182]:
/// - Wait for the reset (both off): no automatic switch (except past a removed account, `left`).
/// - Move to my other accounts: other accounts or models on the same provider only, never another
///   provider.
/// - Other accounts, then the next agent: other accounts on the same model, then the job's other
///   entries in order (after current first, then higher-ranked ones above it [D376]); with Routing
///   off, each other agent's default model.
///
/// When allowed options run out, returns the hold card (`Err(Some(hold))`) so the caller asks
/// under its fence; `Err(None)` with no link or for a reviewer (whose limit ends its review).
pub(crate) fn next(
    data: &Path,
    wid: &str,
    spec: &Spec,
    f: &Fold,
    cur: &str,
    left: bool,
) -> io::Result<Result<(crate::switching::To, Value), Option<Value>>> {
    let Some(l) = workers::link(data, wid) else {
        return Ok(Err(None));
    };
    // A reviewer's limit is its end so the next eligible independent reviewer runs [D3026].
    if !workers::moves(&l) {
        return Ok(Err(None));
    }
    let parent = core::load(data, &l.parent)?;
    let pf = core::fold(&parent.dir, true)?.fold;
    let _one = lock(data)?;
    let groups = groups(data, Some(wid));
    let t = table(data, &groups);
    let rules = t["rules"].as_array().cloned().unwrap_or_default();
    let backend = if f.backend.is_empty() {
        &spec.backend
    } else {
        &f.backend
    };
    let now = f
        .models
        .get(backend)
        .cloned()
        .or(spec.model.clone())
        .unwrap_or_default();
    let all = t["jobs"].as_array().cloned().unwrap_or_default();
    let images = l.ran["images"] == true;
    let job = match l.ran["job_id"].as_str().filter(|s| !s.is_empty()) {
        Some(id) => jobs::by_id_or_alias(&all, id),
        None => l.ran["job"].as_str().and_then(|j| jobs::named(&all, j)),
    };
    let source = match images {
        true => jobs::by_id(&all, jobs::IMAGES_ID),
        false => job,
    };
    let default_order = (source.is_some_and(|j| j["mode"] == "auto"))
        .then(|| l.ran["default_order"].as_array().filter(|a| !a.is_empty()))
        .flatten()
        .cloned();
    let acc = accounts::load(data);
    let move_accounts = acc["move_accounts"] == true;
    let move_agents = acc["agents"] == true;
    // With Routing off its job is kept for when it's on again; one the user named stays on it.
    let on = t["on"] == true;
    // A worker from before `named` was kept: whatever its start named.
    let named = (l.ran["named"].as_bool())
        .unwrap_or_else(|| l.asked["model"].is_string() || l.asked["agent"].is_string());
    let mut list = match &default_order {
        _ if !on && move_agents && !named => {
            super::super::off::nexts(data, &groups, &rules, backend)
        }
        _ if !on => vec![],
        Some(saved) => saved.clone(),
        None => (source.and_then(|j| j["entries"].as_array().cloned())).unwrap_or_default(),
    };
    // Never past a model the user named (it has no job) or another agent, as at its start.
    let mine = models::next_agent(&parent, &pf);
    if on
        && source.is_some()
        && super::board_of(&l).is_some()
        && l.asked["agent"].as_str().is_none_or(|a| a == mine)
    {
        super::add_chats_own(&mut list, &parent, &pf);
    }
    let job_id = job.map(|j| str_of(j, "id").to_string());
    let job = job.map(|j| str_of(j, "name").to_string());
    // The job its hold names.
    let of = job.as_deref().filter(|_| on);
    let asked_effort = l.ran["asked_effort"].as_str().map(String::from);
    let mut u: Option<Value> = None;
    let at = list
        .iter()
        .position(|e| e["agent"] == backend.as_str() && e["model"] == now.as_str());
    let same = json!({"agent": backend, "model": now, "effort": l.ran["effort"]});
    let current_name = str_of(&l.ran, "name");
    let current_name = if current_name.is_empty() {
        now.as_str()
    } else {
        current_name
    };
    let mut out = vec![current_name.to_string()];
    let mut by_why = vec![(out[0].clone(), FULL)];
    let mut soonest = None::<u64>;
    // Entries after `at` first; at the job's end, higher-ranked entries above `at` [D376].
    let after: Vec<Value> = match at {
        Some(i) => list[i + 1..].iter().chain(&list[..i]).cloned().collect(),
        None => list,
    };
    let mut tries: Vec<(Value, bool)> = vec![(same, true)];
    tries.extend(
        after
            .into_iter()
            .filter(|e| !(e["agent"] == backend.as_str() && e["model"] == now.as_str()))
            .map(|e| (e, false)),
    );
    type Blocked = (
        &'static dyn adapters::Adapter,
        String,
        Option<String>,
        Value,
        bool,
    );
    let mut blocked: Vec<Blocked> = vec![];
    for (e, same) in tries {
        let (a, id) = (str_of(&e, "agent"), str_of(&e, "model"));
        let Ok(m) = allowed(data, &groups, &rules, a, id) else {
            if !same {
                by_why.push(unusable(data, &groups, &rules, a, id));
            }
            continue;
        };
        let Some(adapter) =
            adapters::get(a).filter(|_| !images || crate::routing::jobs::rank::makes_images(m))
        else {
            continue;
        };
        let cross = a != backend.as_str();
        let may_auto = if same {
            left || spreads(&acc, adapter)
        } else if cross {
            move_agents
        } else {
            move_accounts
        };
        let Ok((runs_at, effort_source, capped)) = resolve_effort(
            &rules,
            a,
            m,
            false,
            false,
            (e["effort"].as_str(), job_id.as_deref().filter(|_| on)),
            asked_effort.as_deref(),
            None,
        ) else {
            continue;
        };
        if !may_auto {
            if !same {
                let effort = runs_at.or(m["default_effort"].as_str().map(String::from));
                let shown = m.get("name").unwrap_or(&m["id"]).clone();
                blocked.push((adapter, id.to_string(), effort, shown, cross));
            }
            continue;
        }
        let base = account_for(data, &parent, &pf, a);
        let skip: &[&str] = if same { &[cur] } else { &[] };
        let placed = place(data, adapter, id, &base, &spec.cwd, wid, skip, true);
        // A move onto the login its Use pick fell back to says so, as a start does (proposed).
        let placed = placed.map(|(x, kept)| (fell_back(data, &parent, &pf, a, &x), x, kept));
        if let Ok((Err(_), ..)) = placed {
            let name = m.get("name").unwrap_or(&m["id"]).as_str().unwrap_or(id);
            by_why.push((name.into(), NO_LOGIN));
            continue;
        }
        match placed {
            Ok((why, account, kept)) => {
                let name = m.get("name").unwrap_or(&m["id"]).clone();
                let note = match same {
                    true => format!(
                        "{} hit its limit, so it went on with another account",
                        out[0]
                    ),
                    false if images => format!(
                        "{} had no account with room, so another model that makes images ran",
                        jobs::and(&out)
                    ),
                    false => format!("{}, so {}", jobs::reasons(&by_why), super::next_in(&e, of)),
                };
                let effort = runs_at.or(m["default_effort"].as_str().map(String::from));
                let mut ran = json!({
                    "agent": a, "model": id, "account": account, "job": job,
                    "job_id": job_id, "name": name, "effort": effort,
                    "effort_source": effort_source, "asked_effort": asked_effort,
                    "label": kept["label"], "quota": kept["quota"], "capped": capped,
                    "named": named, "note": note
                });
                if images {
                    ran["images"] = true.into();
                }
                if let Some(order) = &default_order {
                    ran["default_order"] = Value::Array(order.clone());
                }
                ran["fell_back"] = why.ok().flatten().into();
                return Ok(Ok(((adapter, account, Some(id.into()), effort), ran)));
            }
            Err(_)
                if !same
                    && signed_out(
                        &acc,
                        u.get_or_insert_with(|| usage::load(data)),
                        adapter,
                        &base,
                    ) =>
            {
                let name = m.get("name").unwrap_or(&m["id"]).as_str().unwrap_or(id);
                by_why.push((name.into(), NO_LOGIN));
            }
            Err(r) => {
                let name = m.get("name").unwrap_or(&m["id"]).as_str().unwrap_or(id);
                if !same && out.last().is_none_or(|x| x != name) {
                    out.push(name.into());
                    by_why.push((name.into(), FULL));
                }
                soonest = r.map_or(soonest, |r| Some(soonest.map_or(r, |s| s.min(r))));
            }
        }
    }
    let resets = soonest
        .or(f.resets)
        .or_else(|| crate::usage::frees(data, backend, cur, &now, f.finished));
    let stuck = |at: u64| {
        f.last.as_ref().is_some_and(|l| {
            l["cid"].as_str().is_some_and(|c| c.starts_with("sw-"))
                && l["said"] != true
                && at <= l["began_at"].as_u64().unwrap_or(0)
        })
    };
    if let Some(at) = resets.filter(|&at| {
        !move_accounts && !move_agents && f.limit.is_some() && !f.credits && !stuck(at)
    }) {
        let due = at.max(f.finished).saturating_add(core::reset::waits().0);
        let why = format!("Automatic switching is off; {} is at its limit", out[0]);
        return Ok(Err(Some(json!({
            "job": of, "why": why, "out": "", "resets": due, "use": Value::Null, "wait": true
        }))));
    }
    let mut blocked_agent = false;
    let mut blocked_use: Option<Value> = None;
    let mut blocked_full: Vec<String> = vec![];
    for (adapter, id, effort, name, cross) in blocked {
        let a = adapter.name();
        let base = account_for(data, &parent, &pf, a);
        match place(data, adapter, &id, &base, &spec.cwd, "", &[], true) {
            Ok((x, _)) if fell_back(data, &parent, &pf, a, &x).is_ok() => {
                blocked_agent |= cross;
                blocked_use.get_or_insert_with(|| {
                    json!({"agent": a, "model": id, "effort": effort, "name": name, "ours": true})
                });
                if blocked_agent {
                    break;
                }
            }
            Ok(_) => {}
            Err(_) => {
                let shown = name.as_str().unwrap_or(&id);
                if blocked_full.last().is_none_or(|x| x != shown) {
                    blocked_full.push(shown.into());
                }
            }
        }
    }
    let provider = adapters::get(backend).map_or(backend.as_str(), |a| a.short_label());
    let (why, out_text) = if !move_accounts && !move_agents {
        (
            format!("Automatic switching is off; {} is at its limit", out[0]),
            String::new(),
        )
    } else if blocked_agent {
        let why = match of {
            Some(j) => {
                format!("Automatic provider switching is off; {provider} in {j} is at its limit")
            }
            None => format!(
                "Automatic provider switching is off; {} is at its limit",
                out[0]
            ),
        };
        (why, jobs::and(&out))
    } else {
        for name in blocked_full {
            if !out.contains(&name) {
                out.push(name);
            }
        }
        let why = match of {
            Some(j) => format!("{j}'s models are at their limit"),
            None => format!("{} is at its limit", out[0]),
        };
        (why, jobs::and(&out))
    };
    let use_next = blocked_use.unwrap_or_else(|| hold::other(data, &groups, &t, of, &parent, &pf));
    let hold = json!({"job": of, "why": why, "out": out_text, "resets": resets, "use": use_next});
    Ok(Err(Some(hold)))
}

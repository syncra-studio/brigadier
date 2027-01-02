//! Benchmark-backed ranking of live model catalogs for default routing jobs, with provider-neutral
//! fallback to adapter defaults and capabilities when offline or when no comparable score exists.

mod drawing;

pub(super) use drawing::rank_drawing;

use super::scores::{Board, ModelQuery, job_score, load, ranks, ranks_on_main};
use super::*;
use std::cmp::Ordering;
use std::collections::BTreeSet;

/// Automatic pick priority: covered by a plan, else paid per use, else free or unknown, else
/// local. Unknown shares the free tier so an unchecked or older check keeps its agent rather than
/// emptying a list.
fn access_tier(m: &Value) -> u8 {
    match m["access"].as_str().map(adapters::Access::parse) {
        Some(adapters::Access::Covered) => 0,
        Some(adapters::Access::PayPerUse) => 1,
        Some(adapters::Access::Free | adapters::Access::Unknown) | None => 2,
        Some(adapters::Access::Local) => 3,
    }
}

fn models_of<'a>(groups: &'a [Value], agent: &str) -> Option<&'a [Value]> {
    groups.iter().find(|g| g["provider"] == agent)?["models"]
        .as_array()
        .map(Vec::as_slice)
        .filter(|m| !m.is_empty())
}

pub(crate) fn makes_images(m: &Value) -> bool {
    m["draws"] == true && m["images"] != false
}

fn best_access_tier(
    rules: &[Value],
    groups: &[Value],
    job: Option<&str>,
    draw: bool,
) -> Option<u8> {
    adapters::all()
        .into_iter()
        .filter(|a| job.is_none_or(|j| !a.seeds().iter().any(|(jid, ..)| *jid == j)))
        .filter_map(|a| {
            let ms = models_of(groups, a.name())?;
            allowed_models(rules, a.name(), ms)
                .into_iter()
                .filter(|m| !draw || makes_images(m))
                .map(access_tier)
                .min()
        })
        .min()
}

/// Whether another agent, the maker's own, has models here in access tier `tier`: its models are
/// picked there, never through `a`.
fn at_home_elsewhere(
    rules: &[Value],
    groups: &[Value],
    a: &dyn adapters::Adapter,
    id: &str,
    tier: u8,
    draw: bool,
) -> bool {
    let own = |x: &dyn adapters::Adapter| x.accounts().map(|acc| acc.vendor);
    let Some(maker) = a.maker(id).filter(|mk| own(a) != Some(*mk)) else {
        return false;
    };
    (adapters::all().into_iter())
        .filter(|x| own(*x) == Some(maker))
        .filter_map(|x| {
            Some(allowed_models(
                rules,
                x.name(),
                models_of(groups, x.name())?,
            ))
        })
        .flatten()
        .any(|m| access_tier(m) == tier && (!draw || makes_images(m)))
}

/// Whether `e` belongs to the best available plan access tier for `job_id` (static-seeded agents
/// and empty catalogs pass) on its maker's own agent where there is one, and for `quick` is one it
/// compares.
pub(super) fn in_best_tier(rules: &[Value], groups: &[Value], job_id: &str, e: &Value) -> bool {
    let (agent, id) = (str_of(e, "agent"), str_of(e, "model"));
    let draw = job_id == IMAGES_ID;
    let a = adapters::get(agent);
    if !draw && a.is_some_and(|a| a.seeds().iter().any(|(jid, ..)| *jid == job_id)) {
        return true;
    }
    let Some(tier) = best_access_tier(rules, groups, (!draw).then_some(job_id), draw) else {
        return true;
    };
    let same = |x: &Value| x["agent"] == e["agent"] && x["model"] == e["model"];
    model_of(groups, agent, id).is_some_and(|m| access_tier(m) == tier)
        && !a.is_some_and(|a| at_home_elsewhere(rules, groups, a, id, tier, draw))
        && (job_id != QUICK_ID || rank_job(rules, groups, job_id).iter().any(same))
}

/// Whether `model` comes last for `job_id`: a small one, to lead other agents.
pub(super) fn last(job_id: &str, agent: &str, model: &str) -> bool {
    job_id == ORCHESTRATE_ID && adapters::get(agent).is_some_and(|a| a.small(model))
}

fn allowed_models<'a>(rules: &[Value], agent: &str, ms: &'a [Value]) -> Vec<&'a Value> {
    ms.iter()
        .filter(|m| !barred(rules, agent, str_of(m, "id")))
        .collect()
}

fn current_models<'a>(ms: &[&'a Value]) -> Vec<&'a Value> {
    let live: Vec<&Value> = ms.iter().copied().filter(|m| m["legacy"] != true).collect();
    if live.is_empty() { ms.to_vec() } else { live }
}

fn to_infos(ms: &[&Value]) -> Vec<adapters::ModelInfo> {
    ms.iter()
        .map(|m| adapters::ModelInfo {
            id: str_of(m, "id").into(),
            name: str_of(m, "name").into(),
            local: m["local"] == true,
            cost: m["cost"].as_f64(),
            legacy: m["legacy"] == true,
            default: m["default"] == true,
            ..Default::default()
        })
        .collect()
}

fn model_score(
    board: Option<&Board>,
    a: &dyn adapters::Adapter,
    m: &Value,
    job_id: &str,
) -> Option<f64> {
    let id = str_of(m, "id");
    let q = ModelQuery {
        id,
        name: str_of(m, "name"),
        maker: a.maker(id),
        is_default: m["default"] == true,
        legacy: m["legacy"] == true,
    };
    job_score(board?, job_id, &q)
}

/// The score `job_id` ranks an entry's model by; None where it has none.
pub(in crate::routing) fn points(groups: &[Value], job_id: &str, e: &Value) -> Option<f64> {
    let (agent, id) = (str_of(e, "agent"), str_of(e, "model"));
    let m = model_of(groups, agent, id)?;
    let a = adapters::get(agent)?;
    let board = load(&core::data_dir());
    model_score(board.as_deref(), a, m, job_id)
}

/// Whether there are fresh scores to rank `job_id` by.
pub(super) fn scored(job_id: &str) -> bool {
    load(&core::data_dir()).is_some_and(|b| ranks(&b, job_id))
}

/// Whether the benchmark `job_id` ranks by first is fresh, not only the one standing in for it.
pub(super) fn scored_on_main(job_id: &str) -> bool {
    load(&core::data_dir()).is_some_and(|b| ranks_on_main(&b, job_id))
}

fn better_scored(
    a_score: f64,
    a_def: bool,
    a_idx: usize,
    b_score: f64,
    b_def: bool,
    b_idx: usize,
) -> Ordering {
    b_score
        .total_cmp(&a_score)
        .then_with(|| b_def.cmp(&a_def))
        .then_with(|| a_idx.cmp(&b_idx))
}

fn cmp_opt_score(a: (Option<f64>, bool, usize), b: (Option<f64>, bool, usize)) -> Ordering {
    match (a.0, b.0) {
        (Some(sa), Some(sb)) => better_scored(sa, a.1, a.2, sb, b.1, b.2),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => a.2.cmp(&b.2),
    }
}

/// Ranks default job entries from cached benchmark scores matched to each enabled agent's live
/// catalog, skipping barred models and those their maker's own agent has here. Static adapter seeds
/// (the test agent) keep their explicit order; real agents without a comparable score fall back to
/// their allowed CLI default. `quick` compares only each agent's small fast model, and the defaults
/// only where no agent has one. `orchestrate` takes an agent's small model only where it has no
/// other, and puts it last whatever its score.
pub(super) fn rank_job(rules: &[Value], groups: &[Value], job_id: &str) -> Vec<Value> {
    let board = load(&core::data_dir());
    let mut static_entries: Vec<(u8, usize, Value)> = Vec::new();
    struct Candidate {
        ai: usize,
        agent: &'static str,
        model: String,
        score: Option<f64>,
        is_default: bool,
        maker: Option<&'static str>,
        by_maker: Vec<(&'static str, String, f64, bool)>,
    }
    let mut dynamic: Vec<Candidate> = Vec::new();
    let mut fast: BTreeSet<usize> = BTreeSet::new();

    let best_tier = best_access_tier(rules, groups, Some(job_id), false);

    for (ai, a) in adapters::all().into_iter().enumerate() {
        let static_for_job: Vec<_> = a
            .seeds()
            .iter()
            .filter(|(jid, ..)| *jid == job_id)
            .collect();
        if !static_for_job.is_empty() {
            for (_, id, effort, rank) in static_for_job {
                let now = renamed::renamed(&Value::Null, groups, a.name(), id);
                let id = now.as_deref().unwrap_or(id);
                let Some(m) = model_of(groups, a.name(), id) else {
                    continue;
                };
                let has =
                    |e: &&str| (m["efforts"].as_array().into_iter().flatten()).any(|x| x == e);
                static_entries.push((
                    *rank,
                    ai,
                    json!({"agent": a.name(), "model": id, "effort": effort.filter(has)}),
                ));
            }
            continue;
        }
        let Some(ms) = models_of(groups, a.name()) else {
            continue;
        };
        let mut allowed = allowed_models(rules, a.name(), ms);
        if let Some(tier) = best_tier {
            allowed.retain(|m| {
                access_tier(m) == tier
                    && !at_home_elsewhere(rules, groups, a, str_of(m, "id"), tier, false)
            });
        }
        if allowed.is_empty() {
            continue;
        }
        let mut live = current_models(&allowed);
        let big = |m: &&Value| !last(job_id, a.name(), str_of(m, "id"));
        if live.iter().any(big) {
            live.retain(big);
            allowed.retain(big);
        }
        let mut def = (live.iter().chain(&allowed).copied())
            .find(|m| m["default"] == true)
            .or_else(|| live.first().copied());
        if job_id == QUICK_ID {
            // Only the agent's small fast model, as its adapter names it.
            let small = a.cheap(def.map(|m| str_of(m, "id")), &to_infos(&allowed));
            def = small
                .and_then(|id| allowed.iter().copied().find(|m| str_of(m, "id") == id))
                .inspect(|_| _ = fast.insert(ai))
                .or(def);
            live = def.into_iter().collect();
        }
        let mut scored: Vec<_> = (live.iter().enumerate())
            .filter_map(|(idx, m)| {
                let id = str_of(m, "id");
                let score = model_score(board.as_deref(), a, m, job_id)?;
                Some((
                    a.maker(id),
                    id.to_string(),
                    score,
                    m["default"] == true,
                    idx,
                ))
            })
            .collect();
        scored.sort_by(|a, b| better_scored(a.2, a.3, a.4, b.2, b.3, b.4));
        if let Some((maker, model, score, is_default, _)) = scored.first().cloned() {
            let mut makers = BTreeSet::new();
            let by_maker = (scored.into_iter())
                .filter_map(|(mk, id, s, d, _)| {
                    let mk = mk.filter(|mk| job_id == "review" && makers.insert(*mk))?;
                    Some((mk, id, s, d))
                })
                .collect();
            dynamic.push(Candidate {
                ai,
                agent: a.name(),
                model,
                score: Some(score),
                is_default,
                maker,
                by_maker,
            });
        } else if let Some(def) = def {
            let id = str_of(def, "id").to_string();
            let mk = a.maker(&id);
            dynamic.push(Candidate {
                ai,
                agent: a.name(),
                model: id,
                score: None,
                is_default: def["default"] == true,
                maker: mk,
                by_maker: vec![],
            });
        }
    }

    if !fast.is_empty() {
        dynamic.retain(|c| fast.contains(&c.ai));
    }
    dynamic.sort_by(|a, b| {
        cmp_opt_score((a.score, a.is_default, a.ai), (b.score, b.is_default, b.ai))
    });
    dynamic.sort_by_key(|c| last(job_id, c.agent, &c.model));

    // For Review, prefer distinct model companies across multi-vendor agents so cross-company picks stay covered.
    if job_id == "review" {
        let mut used: BTreeSet<&'static str> = BTreeSet::new();
        for c in &mut dynamic {
            if c.maker.is_some_and(|mk| used.contains(mk)) {
                let alt = c
                    .by_maker
                    .iter()
                    .find(|(mk, ..)| !used.contains(*mk))
                    .cloned();
                if let Some((mk, id, s, d)) = alt {
                    (c.maker, c.model, c.score, c.is_default) = (Some(mk), id, Some(s), d);
                }
            }
            if let Some(mk) = c.maker {
                used.insert(mk);
            }
        }
        dynamic.sort_by(|a, b| {
            cmp_opt_score((a.score, a.is_default, a.ai), (b.score, b.is_default, b.ai))
        });
    }

    static_entries.sort_by_key(|(rank, ai, _)| (*rank, *ai));
    // A lone agent also lists its best of another company, so a review needn't be its author's model.
    let second = match dynamic.as_slice() {
        [c] if static_entries.is_empty() => (c.by_maker.iter())
            .find(|(mk, ..)| Some(*mk) != c.maker)
            .map(|(_, id, ..)| json!({"agent": c.agent, "model": id, "effort": null})),
        _ => None,
    };
    let mut entries: Vec<Value> = dynamic
        .into_iter()
        .map(|c| json!({"agent": c.agent, "model": c.model, "effort": null}))
        .chain(second)
        .collect();
    for (_, _, e) in static_entries {
        let same = |x: &Value| x["agent"] == e["agent"] && x["model"] == e["model"];
        if !entries.iter().any(same) {
            entries.push(e);
        }
    }
    if entries.is_empty() {
        entries.extend(default_of(groups, None));
    }
    entries
}

//! Within-agent cost-ratio selection and access-tier checks shared by `rank` and `held`.
//! For cost-checked jobs (`code`, `debug`, `review`, custom), a model costing at least twice as
//! much per Terminal-Bench trial as another allowed model of the same agent must beat it by
//! `held::CLEAR`, else the cheaper one is chosen. Models without a known cost are never judged on
//! cost.

use super::super::scores::{Board, active_dir, load};
use super::super::*;
use super::{
    access_tier, allowed_models, best_access_tier, better_scored, current_models, model_eval,
    models_of,
};
use std::collections::BTreeMap;

const COST_RATIO: f64 = 2.0;

#[derive(Clone)]
pub(super) struct ScoredModel {
    pub(super) id: String,
    pub(super) score: f64,
    pub(super) cost: Option<f64>,
    pub(super) is_default: bool,
    pub(super) idx: usize,
    pub(super) maker: Option<&'static str>,
}

pub(super) fn uses_cost_rule(job_id: &str) -> bool {
    !matches!(job_id, ORCHESTRATE_ID | QUICK_ID | IMAGES_ID)
}

pub(super) fn scored_models(
    board: Option<&Board>,
    rules: &[Value],
    a: &dyn adapters::Adapter,
    live: &[&Value],
    job_id: &str,
) -> Vec<ScoredModel> {
    let mut out: Vec<ScoredModel> = live
        .iter()
        .enumerate()
        .filter_map(|(idx, m)| {
            let id = str_of(m, "id");
            let ev = model_eval(board, rules, a, m, job_id)?;
            Some(ScoredModel {
                id: id.into(),
                score: ev.score,
                cost: ev.cost,
                is_default: m["default"] == true,
                idx,
                maker: a.maker(id),
            })
        })
        .collect();
    out.sort_by(|a, b| better_scored(a.score, a.is_default, a.idx, b.score, b.is_default, b.idx));
    out
}

/// Picks one model from an agent's scored candidates (already sorted best-score first), stepping
/// down to cheaper models that cost at most half as much while staying within `held::CLEAR` of the
/// agent's top score so the pick never depends on input list order.
pub(super) fn pick_agent_model<'a>(
    job_id: &str,
    sorted: &'a [ScoredModel],
) -> Option<&'a ScoredModel> {
    let top = sorted.first()?;
    let mut pick = top;
    if uses_cost_rule(job_id) {
        for cand in &sorted[1..] {
            if let (Some(pc), Some(cc)) = (pick.cost, cand.cost)
                && pc >= COST_RATIO * cc
                && top.score - cand.score < held::CLEAR - 1e-6
            {
                pick = cand;
            }
        }
    }
    Some(pick)
}

/// Per-maker picks for `review`, each chosen with the same cost rule as the agent's own pick.
pub(super) fn review_by_maker(
    job_id: &str,
    scored: &[ScoredModel],
) -> Vec<(&'static str, String, f64, bool)> {
    let mut groups: BTreeMap<&'static str, Vec<ScoredModel>> = BTreeMap::new();
    for s in scored {
        if let Some(mk) = s.maker {
            groups.entry(mk).or_default().push(s.clone());
        }
    }
    let mut out: Vec<_> = groups
        .into_iter()
        .filter_map(|(mk, list)| {
            let p = pick_agent_model(job_id, &list)?;
            Some((mk, p.id.clone(), p.score, p.is_default))
        })
        .collect();
    out.sort_by(|a, b| b.2.total_cmp(&a.2).then_with(|| b.3.cmp(&a.3)));
    out
}

/// Whether `e` belongs to the best available plan access tier for `job_id` (static-seeded agents
/// and empty catalogs pass).
pub(in crate::routing::jobs) fn in_best_tier(
    rules: &[Value],
    groups: &[Value],
    job_id: &str,
    e: &Value,
) -> bool {
    let (agent, id) = (str_of(e, "agent"), str_of(e, "model"));
    let draw = job_id == IMAGES_ID;
    if !draw
        && adapters::get(agent).is_some_and(|a| a.seeds().iter().any(|(jid, ..)| *jid == job_id))
    {
        return true;
    }
    let Some(tier) = best_access_tier(rules, groups, (!draw).then_some(job_id), draw) else {
        return true;
    };
    model_of(groups, agent, id).is_some_and(|m| access_tier(m) == tier)
}

/// Same-agent models that beat `from` by the cost rule under `rules`, the agent's own pick first,
/// then the best score; empty when the cost rule does not apply, when `from` is its agent's pick,
/// or when `from` has no known score or cost.
pub(in crate::routing::jobs) fn cost_beaters(
    rules: &[Value],
    groups: &[Value],
    job_id: &str,
    from: &Value,
) -> Vec<Value> {
    if !uses_cost_rule(job_id) {
        return vec![];
    }
    let (agent, from_id) = (str_of(from, "agent"), str_of(from, "model"));
    let (Some(a), Some(ms), Some(board)) = (
        adapters::get(agent),
        models_of(groups, agent),
        load(&active_dir()),
    ) else {
        return vec![];
    };
    let best_tier = best_access_tier(rules, groups, Some(job_id), false);
    let mut allowed = allowed_models(rules, agent, ms);
    if let Some(tier) = best_tier {
        allowed.retain(|m| access_tier(m) == tier);
    }
    let live = current_models(&allowed);
    let scored = scored_models(Some(&board), rules, a, &live, job_id);
    let Some(chosen) = pick_agent_model(job_id, &scored) else {
        return vec![];
    };
    if chosen.id == from_id {
        return vec![];
    }
    let Some(from_m) = model_of(groups, agent, from_id) else {
        return vec![];
    };
    let Some(ev) = model_eval(Some(&board), rules, a, from_m, job_id) else {
        return vec![];
    };
    let Some(from_cost) = ev.cost else {
        return vec![];
    };
    let top = &scored[0];
    let mut out: Vec<&ScoredModel> = (scored.iter())
        .filter(|c| {
            c.id != from_id
                && c.cost.is_some_and(|cc| from_cost >= COST_RATIO * cc)
                && ev.score - c.score < held::CLEAR - 1e-6
                && top.score - c.score < held::CLEAR - 1e-6
        })
        .collect();
    out.sort_by_key(|c| c.id != chosen.id);
    out.into_iter()
        .map(|c| json!({"agent": agent, "model": c.id, "effort": null}))
        .collect()
}

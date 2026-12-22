//! Benchmark-backed ranking of live model catalogs for default routing jobs, with provider-neutral
//! fallback to adapter defaults and capabilities when offline or when no comparable score exists.

use super::scores::{Board, EffortCtx, ModelQuery, active_dir, job_score, load};
use super::*;
use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet};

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
    groups
        .iter()
        .find(|g| g["provider"] == agent)?
        ["models"]
        .as_array()
        .map(Vec::as_slice)
        .filter(|m| !m.is_empty())
}

fn best_access_tier(rules: &[Value], groups: &[Value], job: Option<&str>, draw: bool) -> Option<u8> {
    adapters::all()
        .into_iter()
        .filter(|a| job.is_none_or(|j| !a.seeds().iter().any(|(jid, ..)| *jid == j)))
        .filter_map(|a| {
            let ms = models_of(groups, a.name())?;
            allowed_models(rules, a.name(), ms)
                .into_iter()
                .filter(|m| !draw || m["draws"] == true)
                .map(access_tier)
                .min()
        })
        .min()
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
    rules: &[Value],
    a: &dyn adapters::Adapter,
    m: &Value,
    job_id: &str,
) -> Option<f64> {
    let b = board?;
    let id = str_of(m, "id");
    let supported: Vec<String> = (m["efforts"].as_array().into_iter().flatten())
        .filter_map(|e| e.as_str().map(String::from))
        .collect();
    let refs: Vec<&str> = supported.iter().map(String::as_str).collect();
    let limit = cap(rules, a.name(), &refs);
    let default = m["default_effort"].as_str();
    let target = if supported.is_empty() {
        None
    } else {
        let want = match job_id {
            "review" => adapters::map_effort(&supported, "high"),
            "quick" => adapters::map_effort(&supported, "low"),
            "debug" => adapters::map_effort(&supported, "medium"),
            _ => default.or_else(|| adapters::map_effort(&supported, "medium")),
        };
        match (limit, want) {
            (Some(c), Some(w))
                if supported
                    .iter()
                    .position(|e| e.as_str() == w)
                    .is_none_or(|i| i > c) =>
            {
                supported.get(c).map(String::as_str)
            }
            (Some(c), None) => supported.get(c).map(String::as_str),
            (_, w) => w,
        }
    };
    let ctx = EffortCtx {
        supported: &supported,
        target,
        default,
        cap: limit,
    };
    let q = ModelQuery {
        id,
        name: str_of(m, "name"),
        maker: a.maker(id),
        harness: a.harness(),
        label: a.label(),
        is_default: m["default"] == true,
        legacy: m["legacy"] == true,
        ctx: &ctx,
    };
    job_score(b, job_id, &q)
}

/// The score `job_id` ranks an entry's model by; None where it has none.
pub(in crate::routing) fn points(
    rules: &[Value],
    groups: &[Value],
    job_id: &str,
    e: &Value,
) -> Option<f64> {
    let (agent, id) = (str_of(e, "agent"), str_of(e, "model"));
    let m = model_of(groups, agent, id)?;
    let a = adapters::get(agent)?;
    let board = load(&active_dir());
    model_score(board.as_deref(), rules, a, m, job_id)
}

/// Whether there are fresh scores to rank by.
pub(super) fn scored() -> bool {
    load(&active_dir()).is_some()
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

/// Picks one fast/cheap allowed candidate for `quick` per agent: adapter's own `cheap()`, else
/// local CLI default (never switching a local default to a paid model), else lowest positive cost,
/// else `fast`-tier or local models, else CLI default.
fn quick_pick<'a>(
    rules: &[Value],
    allowed: &[&'a Value],
    a: &dyn adapters::Adapter,
    board: Option<&Board>,
) -> Option<&'a Value> {
    if allowed.is_empty() {
        return None;
    }
    let cli_default_local = allowed
        .iter()
        .any(|m| m["default"] == true && m["local"] == true);
    let live = current_models(allowed);
    let default_model = allowed.iter().copied().find(|m| m["default"] == true);
    let default_id = default_model
        .or_else(|| live.first().copied())
        .map(|m| str_of(m, "id"));
    let infos = to_infos(allowed);
    if let Some(id) = a.cheap(default_id, &infos)
        && !barred(rules, a.name(), &id)
        && let Some(m) = allowed.iter().copied().find(|m| str_of(m, "id") == id)
    {
        return Some(m);
    }
    if let Some(def) = default_model.filter(|m| m["local"] == true) {
        return Some(def);
    }
    let score_of = |m: &Value| model_score(board, rules, a, m, "quick");
    if !cli_default_local {
        let priced: Vec<(usize, &Value, f64)> = live
            .iter()
            .enumerate()
            .filter_map(|(i, m)| Some((i, *m, m["cost"].as_f64().filter(|c| *c > 0.0)?)))
            .collect();
        if let Some((_, m, _)) = priced.into_iter().min_by(|a, b| {
            a.2.total_cmp(&b.2)
                .then_with(|| {
                    score_of(b.1)
                        .unwrap_or(f64::NEG_INFINITY)
                        .total_cmp(&score_of(a.1).unwrap_or(f64::NEG_INFINITY))
                })
                .then_with(|| a.0.cmp(&b.0))
        }) {
            return Some(m);
        }
    }
    let pick_pool = |pred: fn(&Value) -> bool| -> Vec<(usize, &Value)> {
        live.iter()
            .enumerate()
            .filter(|(_, m)| pred(m))
            .map(|(i, m)| (i, *m))
            .collect()
    };
    let fast = pick_pool(|m| !m["fast"].is_null());
    let pool = if !fast.is_empty() {
        fast
    } else {
        let local = pick_pool(|m| m["local"] == true);
        if !local.is_empty() {
            local
        } else {
            pick_pool(|_| true)
        }
    };
    pool.into_iter()
        .min_by(|(ai, am), (bi, bm)| match (score_of(am), score_of(bm)) {
            (Some(sa), Some(sb)) => better_scored(sa, am["default"] == true, *ai, sb, bm["default"] == true, *bi),
            (Some(_), None) => Ordering::Less,
            (None, Some(_)) => Ordering::Greater,
            (None, None) => (bm["default"] == true).cmp(&(am["default"] == true)).then_with(|| ai.cmp(bi)),
        })
        .map(|(_, m)| m)
}

/// Ranks default job entries from cached benchmark scores matched to each enabled agent's live
/// catalog, skipping barred models and respecting saved effort caps. Static adapter seeds (the
/// test agent) keep their explicit order; real agents without a comparable score fall back to
/// their allowed CLI default (or fast/cheap model for `quick`).
pub(super) fn rank_job(rules: &[Value], groups: &[Value], job_id: &str) -> Vec<Value> {
    let board = load(&active_dir());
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
            allowed.retain(|m| access_tier(m) == tier);
        }
        if allowed.is_empty() {
            continue;
        }
        if job_id == "quick" {
            let Some(m) = quick_pick(rules, &allowed, a, board.as_deref()) else {
                continue;
            };
            let id = str_of(m, "id");
            let score = model_score(board.as_deref(), rules, a, m, job_id);
            dynamic.push(Candidate {
                ai,
                agent: a.name(),
                model: id.into(),
                score,
                is_default: m["default"] == true,
                maker: a.maker(id),
                by_maker: vec![],
            });
            continue;
        }
        let live = current_models(&allowed);
        let mut best: Option<(String, f64, bool, usize, Option<&'static str>)> = None;
        let mut per_maker: BTreeMap<&'static str, (String, f64, bool, usize)> = BTreeMap::new();
        if board.is_some() {
            for (idx, m) in live.iter().enumerate() {
                let id = str_of(m, "id");
                let mk = a.maker(id);
                let Some(score) = model_score(board.as_deref(), rules, a, m, job_id) else {
                    continue;
                };
                let def = m["default"] == true;
                if best.as_ref().is_none_or(|(_, bs, bd, bi, _)| {
                    better_scored(score, def, idx, *bs, *bd, *bi).is_lt()
                }) {
                    best = Some((id.into(), score, def, idx, mk));
                }
                if job_id == "review"
                    && let Some(maker) = mk
                    && per_maker.get(maker).is_none_or(|(_, bs, bd, bi)| {
                        better_scored(score, def, idx, *bs, *bd, *bi).is_lt()
                    })
                {
                    per_maker.insert(maker, (id.into(), score, def, idx));
                }
            }
        }
        if let Some((model, score, is_default, _, maker)) = best {
            let mut by_maker: Vec<_> = per_maker
                .into_iter()
                .map(|(mk, (id, s, d, _))| (mk, id, s, d))
                .collect();
            by_maker.sort_by(|a, b| b.2.total_cmp(&a.2).then_with(|| b.3.cmp(&a.3)));
            dynamic.push(Candidate {
                ai,
                agent: a.name(),
                model,
                score: Some(score),
                is_default,
                maker,
                by_maker,
            });
        } else if let Some(def) = live
            .iter()
            .copied()
            .find(|m| m["default"] == true)
            .or_else(|| allowed.iter().copied().find(|m| m["default"] == true))
            .or_else(|| live.first().copied())
        {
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

    dynamic.sort_by(|a, b| {
        cmp_opt_score((a.score, a.is_default, a.ai), (b.score, b.is_default, b.ai))
    });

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
    let mut entries: Vec<Value> = dynamic
        .into_iter()
        .map(|c| json!({"agent": c.agent, "model": c.model, "effort": null}))
        .collect();
    for (_, _, e) in static_entries {
        if !entries
            .iter()
            .any(|x| x["agent"] == e["agent"] && x["model"] == e["model"])
        {
            entries.push(e);
        }
    }
    if entries.is_empty() {
        entries.extend(default_of(groups, None));
    }
    entries
}

/// Seeds the Images job from allowed image-capable models: direct `text_to_image` benchmark
/// matches rank first, then capability fallback (`draws_first()` leading, then `overall` score,
/// then adapter order).
pub(super) fn rank_drawing(rules: &[Value], groups: &[Value], first: &Value) -> Vec<Value> {
    let board = load(&active_dir());
    struct Pick {
        ai: usize,
        agent: String,
        model: String,
        img_score: Option<f64>,
        draws_first: bool,
        overall: Option<f64>,
    }
    let best_tier = best_access_tier(rules, groups, None, true);
    let mut picks: Vec<Pick> = Vec::new();
    for (ai, a) in adapters::all().into_iter().enumerate() {
        let Some(ms) = models_of(groups, a.name()) else {
            continue;
        };
        let all_draw: Vec<&Value> = allowed_models(rules, a.name(), ms)
            .into_iter()
            .filter(|m| m["draws"] == true && best_tier.is_none_or(|t| access_tier(m) == t))
            .collect();
        if all_draw.is_empty() {
            continue;
        }
        let pool = current_models(&all_draw);
        let best = pool
            .into_iter()
            .enumerate()
            .map(|(i, m)| {
                let id = str_of(m, "id");
                let img = model_score(board.as_deref(), rules, a, m, "images");
                let overall = model_score(board.as_deref(), rules, a, m, "quick");
                (i, id, m["default"] == true, img, overall)
            })
            .min_by(|a, b| match (a.3, b.3) {
                (Some(sa), Some(sb)) => better_scored(sa, a.2, a.0, sb, b.2, b.0),
                (Some(_), None) => Ordering::Less,
                (None, Some(_)) => Ordering::Greater,
                (None, None) => {
                    b.2.cmp(&a.2)
                        .then_with(|| cmp_opt_score((a.4, a.2, a.0), (b.4, b.2, b.0)))
                }
            });
        if let Some((_, id, _, img_score, overall)) = best {
            picks.push(Pick {
                ai,
                agent: a.name().into(),
                model: id.into(),
                img_score,
                draws_first: a.draws_first(),
                overall,
            });
        }
    }
    picks.sort_by(|a, b| match (a.img_score, b.img_score) {
        (Some(sa), Some(sb)) => sb.total_cmp(&sa).then_with(|| a.ai.cmp(&b.ai)),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => b
            .draws_first
            .cmp(&a.draws_first)
            .then_with(|| cmp_opt_score((a.overall, false, a.ai), (b.overall, false, b.ai))),
    });
    let first = json!({"agent": first["agent"], "model": first["model"], "effort": null});
    let mut list: Vec<Value> = picks
        .into_iter()
        .map(|p| json!({"agent": p.agent, "model": p.model, "effort": null}))
        .filter(|e| *e != first)
        .collect();
    if first["model"].as_str().is_some_and(|m| !m.is_empty()) {
        list.insert(0, first);
    }
    list
}

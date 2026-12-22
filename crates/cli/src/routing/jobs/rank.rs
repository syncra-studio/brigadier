//! Benchmark-backed ranking of live model catalogs for default routing jobs, with provider-neutral
//! fallback to adapter defaults and capabilities when offline or when no comparable score exists.

use super::scores::{Board, EffortCtx, active_dir, job_score, load};
use super::*;
use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet};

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
    agent: &str,
    m: &Value,
    job_id: &str,
    mk: Option<&str>,
) -> Option<f64> {
    let b = board?;
    let id = str_of(m, "id");
    let supported: Vec<String> = (m["efforts"].as_array().into_iter().flatten())
        .filter_map(|e| e.as_str().map(String::from))
        .collect();
    let refs: Vec<&str> = supported.iter().map(String::as_str).collect();
    let limit = cap(rules, agent, &refs);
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
    job_score(b, job_id, id, str_of(m, "name"), mk, &ctx)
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
    let mk = adapters::get(agent)?.maker(id);
    let board = load(&active_dir());
    model_score(board.as_deref(), rules, agent, m, job_id, mk)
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
    groups: &'a [Value],
    g: &'a Value,
    a: &dyn adapters::Adapter,
    board: Option<&Board>,
) -> Option<&'a Value> {
    let ms = g["models"].as_array().filter(|m| !m.is_empty())?;
    let cli_default_local = ms
        .iter()
        .any(|m| m["default"] == true && m["local"] == true);
    let allowed = allowed_models(rules, a.name(), ms);
    if allowed.is_empty() {
        return None;
    }
    let live = current_models(&allowed);
    let default_model = allowed.iter().copied().find(|m| m["default"] == true);
    let default_id = default_model
        .or_else(|| live.first().copied())
        .map(|m| str_of(m, "id"));
    let infos = to_infos(&allowed);
    if let Some(id) = a.cheap(default_id, &infos)
        && !barred(rules, a.name(), &id)
        && let Some(m) = model_of(groups, a.name(), &id)
    {
        return Some(m);
    }
    if let Some(def) = default_model.filter(|m| m["local"] == true) {
        return Some(def);
    }
    let score_of = |m: &Value| {
        let id = str_of(m, "id");
        model_score(board, rules, a.name(), m, "quick", a.maker(id))
    };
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
    let fast: Vec<(usize, &Value)> = live
        .iter()
        .enumerate()
        .filter(|(_, m)| !m["fast"].is_null())
        .map(|(i, m)| (i, *m))
        .collect();
    let pool = if !fast.is_empty() {
        fast
    } else {
        let local: Vec<(usize, &Value)> = live
            .iter()
            .enumerate()
            .filter(|(_, m)| m["local"] == true)
            .map(|(i, m)| (i, *m))
            .collect();
        if !local.is_empty() {
            local
        } else {
            live.iter().enumerate().map(|(i, m)| (i, *m)).collect()
        }
    };
    pool.into_iter()
        .min_by(|(ai, am), (bi, bm)| match (score_of(am), score_of(bm)) {
            (Some(sa), Some(sb)) => better_scored(
                sa,
                am["default"] == true,
                *ai,
                sb,
                bm["default"] == true,
                *bi,
            ),
            (Some(_), None) => Ordering::Less,
            (None, Some(_)) => Ordering::Greater,
            (None, None) => (bm["default"] == true)
                .cmp(&(am["default"] == true))
                .then_with(|| ai.cmp(bi)),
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
        let Some(g) = groups.iter().find(|g| g["provider"] == a.name()) else {
            continue;
        };
        let Some(ms) = g["models"].as_array().filter(|m| !m.is_empty()) else {
            continue;
        };
        if job_id == "quick" {
            let Some(m) = quick_pick(rules, groups, g, a, board.as_deref()) else {
                continue;
            };
            let id = str_of(m, "id");
            let score = model_score(board.as_deref(), rules, a.name(), m, job_id, a.maker(id));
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
        let allowed = allowed_models(rules, a.name(), ms);
        if allowed.is_empty() {
            continue;
        }
        let live = current_models(&allowed);
        let mut best: Option<(String, f64, bool, usize, Option<&'static str>)> = None;
        let mut per_maker: BTreeMap<&'static str, (String, f64, bool, usize)> = BTreeMap::new();
        if board.is_some() {
            for (idx, m) in live.iter().enumerate() {
                let id = str_of(m, "id");
                let mk = a.maker(id);
                let Some(score) = model_score(board.as_deref(), rules, a.name(), m, job_id, mk)
                else {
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
                    c.model = id;
                    c.score = Some(s);
                    c.is_default = d;
                    c.maker = Some(mk);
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
    let mut picks: Vec<Pick> = Vec::new();
    for (ai, a) in adapters::all().into_iter().enumerate() {
        let Some(g) = groups.iter().find(|g| g["provider"] == a.name()) else {
            continue;
        };
        let all_draw: Vec<&Value> = g["models"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|m| m["draws"] == true && !barred(rules, a.name(), str_of(m, "id")))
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
                let mk = a.maker(id);
                let img = model_score(board.as_deref(), rules, a.name(), m, "images", mk);
                let overall = model_score(board.as_deref(), rules, a.name(), m, "quick", mk);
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

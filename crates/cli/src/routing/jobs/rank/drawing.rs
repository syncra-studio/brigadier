use super::*;

/// Seeds the Images job from allowed image-capable models: direct `text_to_image` benchmark
/// matches rank first, then capability fallback (`draws_first()` leading, then `overall` score,
/// then adapter order).
pub(in crate::routing::jobs) fn rank_drawing(
    rules: &[Value],
    groups: &[Value],
    first: &Value,
) -> Vec<Value> {
    let board = load(&core::data_dir());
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
            .filter(|m| makes_images(m))
            .filter(|m| {
                best_tier.is_none_or(|t| {
                    access_tier(m) == t
                        && !at_home_elsewhere(rules, groups, a, str_of(m, "id"), t, true)
                })
            })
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
                let img = model_score(board.as_deref(), a, m, "images");
                let overall = model_score(board.as_deref(), a, m, DEBUG_ID);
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

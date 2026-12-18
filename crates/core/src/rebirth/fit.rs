//! The lines a conversation renews and compacts at, by its model's window and price cliff.

use super::backend;
use crate::fold::Fold;
use crate::{Spec, adapters, as_run};
use serde_json::Value;

/// A model's window and the price cliff its adapter declares, each where known: the lines' inputs.
pub type Fit = (Option<u64>, Option<u64>);

/// A window this large holds a heavy turn longer before renewing pays (bench/quota ceiling sweep).
pub(super) const LARGE: u64 = 500_000;

/// The line a conversation is compacted or reborn at, after a turn ends: 120k tokens (or 60% of a
/// smaller window), 450k on a large one, for skeleton renewal; 200k / 70% for the legacy note;
/// never past 85% of a price cliff. `BRIGADIER_REBIRTH_AT` overrides it for drills.
pub fn threshold((window, cliff): Fit) -> u64 {
    let at = std::env::var("BRIGADIER_REBIRTH_AT").ok();
    if let Some(at) = at.and_then(|v| v.parse().ok()) {
        return at;
    }
    let t = match window {
        _ if !crate::handoff::skeleton::on() => {
            window.map_or(200_000, |w| (w / 10 * 7).min(200_000))
        }
        Some(LARGE..) => 450_000,
        w => w.map_or(120_000, |w| (w / 10 * 6).min(120_000)),
    };
    cliff.map_or(t, |c| t.min(c * 85 / 100))
}

/// The ceiling each CLI's own compaction waits for on a model of unknown price cliff.
pub fn ceiling(window: Option<u64>) -> u64 {
    ceiling_at((window, None))
}

/// The ceiling each CLI's own compaction waits for, the safety net for one turn that keeps growing
/// past the line: the line plus 45k, 150k on a large window (never above 85% of the window), for
/// skeleton renewal, or 1.2 × line (never above 90%) for legacy mode; always under 95% of a price cliff.
pub fn ceiling_at(fit: Fit) -> u64 {
    let (t, (window, cliff)) = (threshold(fit), fit);
    let grow = if window >= Some(LARGE) {
        150_000
    } else {
        45_000
    };
    let (c, most) = match crate::handoff::skeleton::on() {
        true => ((t + grow).max(t / 5 * 6), window.map(|w| w / 20 * 17)),
        false => (t / 5 * 6, window.map(|w| w / 10 * 9)),
    };
    let caps = most.into_iter().chain(cliff.map(|c| c / 20 * 19));
    caps.fold(c, u64::min)
}

/// The ceiling a launch of `spec` on `b` gets, by its model's (or the list's default's) window and
/// cliff: the window its CLI last reported for that model, else its list's, else a large one, as
/// each CLI caps its own compaction at its model's real window.
pub fn net(spec: &Spec, b: &str) -> u64 {
    let model = adapters::get(b).and_then(|a| a.runs(spec));
    let row = listed(spec, b, model.as_deref()).unwrap_or_default();
    let m = model.as_deref().or(row["id"].as_str()).unwrap_or_default();
    let w = seen(spec, b)
        .or(row["window"].as_u64())
        .unwrap_or(1_000_000);
    ceiling_at((Some(w), adapters::cliff(b, m)))
}

/// The window the session's CLI last reported, while its child runs the model `spec` launches on `b`.
fn seen(spec: &Spec, b: &str) -> Option<u64> {
    let f = crate::fold(&spec.dir, true).ok()?.fold;
    let ran = f.given.as_ref()?["model"].as_str().map(String::from);
    let same = backend(spec, &f) == b && ran == spec.model;
    f.context.as_ref()?["window"].as_u64().filter(|_| same)
}

/// Base lull ceiling when skeleton lull renewal is active, else None: 85k (or 45% of a smaller
/// window), 350k on a large one, never past 65% of a price cliff.
pub(super) fn lull_base((w, cliff): Fit) -> Option<u64> {
    if !crate::handoff::skeleton::on() {
        return None;
    }
    if let Ok(v) = std::env::var("BRIGADIER_LULL_AT")
        && let Ok(at) = v.parse()
    {
        return (at > 0).then_some(at);
    }
    if std::env::var_os("BRIGADIER_REBIRTH_AT").is_some() {
        return None;
    }
    let base = match w {
        Some(LARGE..) => 350_000,
        w => w.map_or(85_000, |w| (w * 45 / 100).min(85_000)),
    };
    Some(cliff.map_or(base, |c| base.min(c * 65 / 100)))
}

/// The window `model` (the default's where empty) has in `b`'s list, as Brigadier last checked
/// this folder's.
pub fn window(spec: &Spec, b: &str, model: &str) -> Option<u64> {
    listed(spec, b, Some(model).filter(|m| !m.is_empty()))?["window"].as_u64()
}

/// `model`'s row (the default's where None) in the check this folder reads, as the pickers do
/// (checked.rs) [C27]: its own id, else the longest listed id it starts with or names after a `-`,
/// as a resolved id names its alias.
fn listed(spec: &Spec, b: &str, model: Option<&str>) -> Option<Value> {
    let check = crate::checked::kept(&crate::data_of(spec), b, std::path::Path::new(&spec.cwd))?;
    let rows = check["models"].as_array()?;
    let Some(x) = model else {
        return rows.iter().find(|m| m["default"] == true).cloned();
    };
    let names = |id: &str| !id.is_empty() && (x.starts_with(id) || x.contains(&format!("-{id}")));
    let alias = || {
        (rows.iter())
            .filter(|m| m["id"].as_str().is_some_and(names))
            .max_by_key(|m| m["id"].as_str().map_or(0, str::len))
    };
    rows.iter().find(|m| m["id"] == x).or_else(alias).cloned()
}

/// The renewal line of the conversation's window, as the fold last read it.
pub fn line(spec: &Spec, f: &Fold) -> u64 {
    threshold(fit_to(spec, f, backend(spec, f), None))
}

/// The window and price cliff a fresh conversation on `to` runs under, on `model` where one was
/// picked (else the list's default): the window as the fold last read it on the same model, else
/// its list's.
pub(super) fn fit_to(spec: &Spec, f: &Fold, to: &str, model: Option<&str>) -> Fit {
    let runs = as_run(spec, f, to, None).model;
    let same = to == backend(spec, f) && model.is_none_or(|m| runs.as_deref() == Some(m));
    let read = (f.context.as_ref()).and_then(|c| c["window"].as_u64().filter(|_| same));
    let model = model.map(String::from).or(runs);
    // No model picked: the list's default, as `net` reads it.
    let row = (read.is_none() || model.is_none()).then(|| listed(spec, to, model.as_deref()));
    let row = row.flatten().unwrap_or_default();
    let w = read.or(row["window"].as_u64());
    let m = model.or_else(|| row["id"].as_str().map(String::from));
    (w, m.and_then(|m| adapters::cliff(to, &m)))
}

/// The renewal line a fresh conversation on `to` starts under, on `model` where one was picked.
pub fn line_to(spec: &Spec, f: &Fold, to: &str, model: Option<&str>) -> u64 {
    threshold(fit_to(spec, f, to, model))
}

/// The line a fresh hand-off packet is sized against on `to`: the destination's base lull line
/// when lull renewal is active (so a packet never starts past its own lull line), else `line_to`.
pub fn room_line(spec: &Spec, f: &Fold, to: &str, model: Option<&str>) -> u64 {
    let fit = fit_to(spec, f, to, model);
    let hard = threshold(fit);
    lull_base(fit).map_or(hard, |l| l.min(hard))
}

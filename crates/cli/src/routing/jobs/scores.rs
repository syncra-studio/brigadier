//! Public benchmark scores for default job ranking, cached per source in `<data>/benchmarks.json`.
//! Each source (Terminal-Bench 4.1, Epoch Capabilities Index, and LMArena agent/image boards) has
//! its own fetch timestamp so a single failing source keeps its last good copy (up to 7 days) and
//! never blocks the others. Routing reads only the local cache and never blocks on network.

mod fetch;
mod match_key;

use super::*;
use match_key::{
    canonical_key, extract_effort, match_model, model_families, norm_org, same_org, strip_parens,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, UNIX_EPOCH};

const CACHE_FILE: &str = "benchmarks.json";
const FORMAT_VERSION: u32 = 3;

const REFRESH_OK_MS: u64 = 24 * 3600 * 1000;
pub(super) const MAX_AGE_MS: u64 = 7 * REFRESH_OK_MS;
const RETRY_FAIL: Duration = Duration::from_secs(30 * 60);

/// Half of `held::CLEAR` (20.0): subtracted from fallback-only estimates so a noisy fallback
/// alignment never pushes out a model with a real main score on a small difference.
const FALLBACK_PENALTY: f64 = 10.0;

#[derive(Clone, Default, Serialize, Deserialize)]
pub(super) struct Board {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    tb: SourceBoard,
    #[serde(default)]
    eci: SourceBoard,
    #[serde(default)]
    lm_code: SourceBoard,
    #[serde(default)]
    lm_overall: SourceBoard,
    #[serde(default)]
    lm_outcome: SourceBoard,
    #[serde(default)]
    lm_image: SourceBoard,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub(super) struct SourceBoard {
    #[serde(default)]
    pub(super) fetched_ms: u64,
    #[serde(default)]
    pub(super) published: String,
    #[serde(default)]
    pub(super) models: BTreeMap<String, SourceModel>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub(super) struct SourceModel {
    #[serde(default)]
    pub(super) name: String,
    #[serde(default)]
    pub(super) org: String,
    #[serde(default)]
    pub(super) rows: Vec<ScoreRow>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub(super) struct ScoreRow {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub(super) agent: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub(super) effort: String,
    pub(super) score: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) cost: Option<f64>,
}

/// Comparable noise-normalized score and Terminal-Bench cost per trial for one model on a job.
#[derive(Clone, Copy)]
pub(super) struct ScoreEval {
    pub(super) score: f64,
    pub(super) cost: Option<f64>,
}

/// Effort context for matching a catalog model against effort-tagged benchmark variants.
pub(super) struct EffortCtx<'a> {
    pub supported: &'a [String],
    pub target: Option<&'a str>,
    pub default: Option<&'a str>,
    pub cap: Option<usize>,
}

/// Catalog metadata for scoring one model against a job's benchmark sources.
pub(super) struct ModelQuery<'a> {
    pub id: &'a str,
    pub name: &'a str,
    pub maker: Option<&'a str>,
    pub harness: &'a str,
    pub label: &'a str,
    pub is_default: bool,
    pub legacy: bool,
    pub ctx: &'a EffortCtx<'a>,
}

#[derive(Clone, Copy)]
enum SourceKind {
    Tb,
    Eci,
    LmCode,
    LmOverall,
    LmOutcome,
    LmImage,
}

impl SourceKind {
    /// Converts each source onto `held::CLEAR` (20.0) = a lead beyond that source's own noise:
    /// Terminal-Bench 4.1 (~3.1 pp 95% CI half-width -> 5 pp clear lead -> ×4.0),
    /// Epoch ECI (~3.2 frontier CI half-width -> 5 ECI clear lead -> ×4.0),
    /// LMArena (Elo/index scale -> 20 pts clear lead -> ×1.0).
    fn scale(self, raw: f64) -> f64 {
        match self {
            Self::Tb | Self::Eci => raw * 4.0,
            Self::LmCode | Self::LmOverall | Self::LmOutcome | Self::LmImage => raw,
        }
    }
}

fn job_sources(job_id: &str) -> (SourceKind, Option<SourceKind>) {
    match job_id {
        "code" | "review" => (SourceKind::Tb, Some(SourceKind::LmCode)),
        "debug" => (SourceKind::Eci, Some(SourceKind::LmOverall)),
        "orchestrate" => (SourceKind::LmOutcome, Some(SourceKind::Eci)),
        "quick" => (SourceKind::Tb, Some(SourceKind::Eci)),
        "images" => (SourceKind::LmImage, None),
        // User-created jobs have no domain axis; rank by broad general capability.
        _ => (SourceKind::Eci, Some(SourceKind::LmOverall)),
    }
}

/// Whether a source that ranks `job_id` is fresh.
pub(super) fn ranks(board: &Board, job_id: &str) -> bool {
    let (now, (main, fb)) = (log::now_ms(), job_sources(job_id));
    let fresh = |k| board.fresh_source(k, now).is_some();
    fresh(main) || fb.is_some_and(fresh)
}

fn source_fresh(src: &SourceBoard, now: u64) -> bool {
    src.fetched_ms > 0 && !src.models.is_empty() && now.saturating_sub(src.fetched_ms) < MAX_AGE_MS
}

fn needs_refresh(src: &SourceBoard, now: u64) -> bool {
    !source_fresh(src, now) || now.saturating_sub(src.fetched_ms) >= REFRESH_OK_MS
}

impl Board {
    fn source(&self, kind: SourceKind) -> &SourceBoard {
        match kind {
            SourceKind::Tb => &self.tb,
            SourceKind::Eci => &self.eci,
            SourceKind::LmCode => &self.lm_code,
            SourceKind::LmOverall => &self.lm_overall,
            SourceKind::LmOutcome => &self.lm_outcome,
            SourceKind::LmImage => &self.lm_image,
        }
    }

    fn fresh_source(&self, kind: SourceKind, now: u64) -> Option<&SourceBoard> {
        let s = self.source(kind);
        source_fresh(s, now).then_some(s)
    }

    fn all_sources(&self) -> [&SourceBoard; 6] {
        [
            &self.tb,
            &self.eci,
            &self.lm_code,
            &self.lm_overall,
            &self.lm_outcome,
            &self.lm_image,
        ]
    }

    fn any_fresh(&self, now: u64) -> bool {
        self.all_sources().into_iter().any(|s| source_fresh(s, now))
    }

    fn any_needs_refresh(&self, now: u64) -> bool {
        self.all_sources()
            .into_iter()
            .any(|s| needs_refresh(s, now))
    }
}

type FileStamp = (PathBuf, u64, u64);
static ACTIVE_DIR: Mutex<Option<PathBuf>> = Mutex::new(None);
static CACHED: Mutex<Option<(FileStamp, Arc<Board>)>> = Mutex::new(None);
static LAST_TRY: Mutex<Option<Instant>> = Mutex::new(None);
static IN_FLIGHT: AtomicBool = AtomicBool::new(false);

/// Records the active data directory so `jobs::seeds` reads the right cache without changing its signature.
pub(in crate::routing) fn use_dir(data: &Path) {
    *ACTIVE_DIR.lock().unwrap_or_else(|e| e.into_inner()) = Some(data.to_path_buf());
}

pub(super) fn active_dir() -> PathBuf {
    ACTIVE_DIR
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
        .unwrap_or_else(core::data_dir)
}

fn file_stamp(path: &Path) -> Option<(u64, u64)> {
    let m = fs::metadata(path).ok()?;
    let t = (m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_nanos() as u64);
    Some((t, m.len()))
}

/// Change stamp for `benchmarks.json`, used to refresh unsaved default views when fresh scores land.
pub(in crate::routing) fn stamp(data: &Path) -> u64 {
    file_stamp(&data.join(CACHE_FILE)).map_or(0, |(t, len)| t ^ len.rotate_left(17))
}

/// Non-blocking load of fresh cached benchmark scores, memoized in memory by `(path, mtime, len)`.
/// Returns `None` if no source is within `MAX_AGE_MS` or the file uses an older format.
pub(super) fn load(data: &Path) -> Option<Arc<Board>> {
    let path = data.join(CACHE_FILE);
    let (t, len) = file_stamp(&path)?;
    let key = (path.clone(), t, len);
    let now = log::now_ms();
    if let Some((k, board)) = CACHED.lock().unwrap_or_else(|e| e.into_inner()).as_ref()
        && *k == key
    {
        return board.any_fresh(now).then(|| board.clone());
    }
    let bytes = fs::read(&path).ok()?;
    let board: Arc<Board> = Arc::new(serde_json::from_slice(&bytes).ok()?);
    if board.version != FORMAT_VERSION || !board.any_fresh(now) {
        return None;
    }
    *CACHED.lock().unwrap_or_else(|e| e.into_inner()) = Some((key, board.clone()));
    Some(board)
}

/// Triggers an asynchronous background refresh when any source is missing or older than 24 h.
/// Each source refreshes independently, keeping its last good copy on failure, and backs off for
/// 30 min after any attempt.
pub(in crate::routing) fn maybe_refresh(data: &Path) {
    use_dir(data);
    let mut last = LAST_TRY.lock().unwrap_or_else(|e| e.into_inner());
    if IN_FLIGHT.load(Ordering::Relaxed) || last.is_some_and(|at| at.elapsed() < RETRY_FAIL) {
        return;
    }
    let now = log::now_ms();
    if let Some(board) = load(data)
        && !board.any_needs_refresh(now)
    {
        return;
    }
    IN_FLIGHT.store(true, Ordering::Relaxed);
    *last = Some(Instant::now());
    let dir = data.to_path_buf();
    thread::spawn(move || {
        refresh_into(&dir);
        IN_FLIGHT.store(false, Ordering::Release);
    });
}

fn refresh_into(dir: &Path) {
    let path = dir.join(CACHE_FILE);
    let now = log::now_ms();
    let raw = fs::read(&path).ok();
    let (mut board, upgraded) = match raw
        .as_deref()
        .and_then(|b| serde_json::from_slice::<Board>(b).ok())
        .filter(|b| b.version == FORMAT_VERSION)
    {
        Some(b) => (b, false),
        None => {
            let mut b = Board {
                version: FORMAT_VERSION,
                ..Default::default()
            };
            if let Some(img) = raw
                .as_deref()
                .and_then(|r| fetch::migrate_v2_images(r, now))
            {
                b.lm_image = img;
            }
            (b, true)
        }
    };
    let mut changed = false;
    let mut try_update = |slot: &mut SourceBoard, get: fn() -> Option<SourceBoard>| {
        if needs_refresh(slot, now) {
            if let Some(fresh) = get() {
                *slot = fresh;
                changed = true;
            } else if !source_fresh(slot, now) && !slot.models.is_empty() {
                *slot = SourceBoard::default();
                changed = true;
            }
        }
    };
    try_update(&mut board.tb, fetch::fetch_tb);
    try_update(&mut board.eci, fetch::fetch_eci);
    try_update(&mut board.lm_code, || {
        fetch::fetch_lmarena("agent_capability", "code", "index_score")
    });
    try_update(&mut board.lm_overall, || {
        fetch::fetch_lmarena("agent_capability", "overall", "index_score")
    });
    try_update(&mut board.lm_outcome, || {
        fetch::fetch_lmarena("agent_task_outcome", "overall", "index_score")
    });
    try_update(&mut board.lm_image, || {
        fetch::fetch_lmarena("text_to_image", "overall", "rating")
    });
    if (changed || upgraded) && board.any_fresh(now) {
        let _ = fs::create_dir_all(dir);
        if let Ok(bytes) = serde_json::to_vec(&board) {
            let _ = core::write_atomic(&path, &bytes);
        }
    }
}

fn variant_allowed(vkey: &str, ctx: &EffortCtx<'_>) -> bool {
    let (Some(cap_idx), false) = (ctx.cap, ctx.supported.is_empty()) else {
        return true;
    };
    let want = if vkey.is_empty() {
        ctx.default.unwrap_or("medium")
    } else {
        vkey
    };
    let Some(mapped) = adapters::map_effort(ctx.supported, want) else {
        return false;
    };
    ctx.supported
        .iter()
        .position(|e| e.as_str() == mapped)
        .is_some_and(|i| i <= cap_idx)
}

fn effort_key(effort: &str, ctx: &EffortCtx<'_>) -> (u8, usize, usize) {
    let target = ctx.target.unwrap_or("");
    if effort.eq_ignore_ascii_case(target) {
        return (0, 0, 0);
    }
    if effort.is_empty() {
        return (1, 0, 0);
    }
    let r = adapters::canonical_effort_rank(effort);
    if ctx.target.is_none() {
        return (2, 0, r.unwrap_or(usize::MAX));
    }
    let rank = adapters::canonical_effort_rank(target).unwrap_or(3);
    let r = r.unwrap_or(3);
    (2, r.abs_diff(rank), r)
}

/// Picks the best row: prefers rows within any saved effort cap (falling back to the lowest-effort
/// row only when a benchmark tested a model exclusively above the cap), and prefers rows run under
/// the adapter's own harness, matching closest effort and breaking ties by highest score.
fn pick_row<'a>(
    rows: &'a [ScoreRow],
    ctx: &EffortCtx<'_>,
    harness: &str,
    label: &str,
) -> Option<&'a ScoreRow> {
    if rows.is_empty() {
        return None;
    }
    let within_cap: Vec<&ScoreRow> = rows
        .iter()
        .filter(|r| variant_allowed(&r.effort, ctx))
        .collect();
    let eligible: Vec<&ScoreRow> = if !within_cap.is_empty() {
        within_cap
    } else {
        rows.iter().collect()
    };
    let matches_agent = |r: &&ScoreRow| {
        !r.agent.is_empty()
            && (r.agent.eq_ignore_ascii_case(harness) || r.agent.eq_ignore_ascii_case(label))
    };
    let matched: Vec<&ScoreRow> = eligible.iter().copied().filter(matches_agent).collect();
    let pool = if matched.is_empty() {
        eligible
    } else {
        matched
    };
    pool.into_iter().min_by(|a, b| {
        effort_key(&a.effort, ctx)
            .cmp(&effort_key(&b.effort, ctx))
            .then_with(|| b.score.total_cmp(&a.score))
    })
}

/// Best allowed row of an older model from the same family and maker, for a brand-new default
/// model that has no direct benchmark score yet.
fn family_predecessor<'a>(src: &'a SourceBoard, q: &ModelQuery<'_>) -> Option<&'a ScoreRow> {
    let maker = q.maker?;
    let target_fvs = model_families(q.name, q.id);
    if target_fvs.is_empty() {
        return None;
    }
    src.models
        .values()
        .filter(|m| same_org(&m.org, maker))
        .filter(|m| {
            let fvs = model_families(&m.name, "");
            fvs.iter()
                .any(|(bf, bv)| target_fvs.iter().any(|(tf, tv)| tf == bf && bv < tv))
        })
        .filter_map(|m| pick_row(&m.rows, q.ctx, q.harness, q.label))
        .max_by(|a, b| a.score.total_cmp(&b.score))
}

// Align fallback-only models onto the main source's scale by linear z-score over overlapping
// models, minus half a clear lead so a noisy fallback estimate never displaces a main-scored model
// on a small margin.
fn z_align(
    main: &SourceBoard,
    main_kind: SourceKind,
    fb: &SourceBoard,
    fb_kind: SourceKind,
    fb_scaled: f64,
) -> Option<f64> {
    let best_in = |m: &SourceModel| m.rows.iter().map(|r| r.score).reduce(f64::max);
    let pairs: Vec<(f64, f64)> = main
        .models
        .iter()
        .filter_map(|(k, mm)| {
            let fm = match_model(fb, k, &mm.name, Some(&mm.org))?;
            Some((main_kind.scale(best_in(mm)?), fb_kind.scale(best_in(fm)?)))
        })
        .collect();
    if pairs.len() < 3 {
        return None;
    }
    let n = pairs.len() as f64;
    let mean_m = pairs.iter().map(|(m, _)| *m).sum::<f64>() / n;
    let mean_f = pairs.iter().map(|(_, f)| *f).sum::<f64>() / n;
    let std_m = (pairs.iter().map(|(m, _)| (m - mean_m).powi(2)).sum::<f64>() / n).sqrt();
    let std_f = (pairs.iter().map(|(_, f)| (f - mean_f).powi(2)).sum::<f64>() / n).sqrt();
    if std_m <= 1e-6 || std_f <= 1e-6 {
        return None;
    }
    Some(mean_m + (fb_scaled - mean_f) * (std_m / std_f) - FALLBACK_PENALTY)
}

/// Returns the comparable noise-normalized benchmark score and Terminal-Bench cost per trial for
/// `job_id` at the model's allowed effort; a brand-new default non-legacy model that borrows its
/// predecessor's score borrows its Terminal-Bench cost too.
pub(super) fn job_eval(board: &Board, job_id: &str, q: &ModelQuery<'_>) -> Option<ScoreEval> {
    let now = log::now_ms();
    let (main_kind, fb_kind) = job_sources(job_id);
    let main = board.fresh_source(main_kind, now);
    let fb = fb_kind.and_then(|k| board.fresh_source(k, now).map(|s| (k, s)));
    let direct = |kind: SourceKind, src: &SourceBoard| {
        let m = match_model(src, q.id, q.name, q.maker)?;
        pick_row(&m.rows, q.ctx, q.harness, q.label).map(|r| kind.scale(r.score))
    };
    let resolve = |eval: &dyn Fn(SourceKind, &SourceBoard) -> Option<f64>| match (main, fb) {
        (Some(m_src), Some((fk, f_src))) => eval(main_kind, m_src)
            .or_else(|| z_align(m_src, main_kind, f_src, fk, eval(fk, f_src)?)),
        (Some(m_src), None) => eval(main_kind, m_src),
        (None, Some((fk, f_src))) => eval(fk, f_src),
        (None, None) => None,
    };
    let (score, borrowed) = match resolve(&direct) {
        Some(s) => (s, false),
        None if q.is_default && !q.legacy => (
            resolve(&|k, s| family_predecessor(s, q).map(|r| k.scale(r.score)))?,
            true,
        ),
        None => return None,
    };
    let cost = board.fresh_source(SourceKind::Tb, now).and_then(|tb| {
        if let Some(m) = match_model(tb, q.id, q.name, q.maker) {
            pick_row(&m.rows, q.ctx, q.harness, q.label)?.cost
        } else if borrowed {
            family_predecessor(tb, q)?.cost
        } else {
            None
        }
    });
    Some(ScoreEval { score, cost })
}

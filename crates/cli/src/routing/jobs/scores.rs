//! Public benchmark scores for default job ranking, fetched asynchronously from LMArena's
//! official Hugging Face dataset (`lmarena-ai/leaderboard-dataset`, keyless Datasets Server API)
//! and cached in `<data>/benchmarks.json`. Routing reads only the local cache and never blocks on
//! network.

use super::*;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const SOURCE: &str = "lmarena-ai/leaderboard-dataset";
const SOURCE_URL: &str = "https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset";
const API: &str = "https://datasets-server.huggingface.co/filter";
const CACHE_FILE: &str = "benchmarks.json";
const FORMAT_VERSION: u32 = 2;

const REFRESH_OK_MS: u64 = 24 * 3600 * 1000;
const MAX_AGE_MS: u64 = 7 * REFRESH_OK_MS;
const RETRY_FAIL: Duration = Duration::from_secs(30 * 60);
const PAGE_SIZE: usize = 100;
const MAX_PAGES: usize = 6;
const MAX_BYTES: u64 = 2 << 20;
const FETCH_SECS: u64 = 10;

/// Non-identity tokens stripped when matching live catalog models to benchmark rows.
const NOISE: &[&str] = &[
    "preview", "exp", "experimental", "instruct", "chat", "latest", "free", "thinking", "auto",
    "fast", "it", "fp8", "fp16", "bf16", "int4", "int8", "nvfp4", "gguf", "mlx",
];

#[derive(Clone, Default, Serialize, Deserialize)]
pub(super) struct Board {
    version: u32,
    source: String,
    url: String,
    published: String,
    fetched_ms: u64,
    models: BTreeMap<String, ModelScores>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct ModelScores {
    org: String,
    variants: BTreeMap<String, Scores>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct Scores {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    coding: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    hard_prompts: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    expert: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    overall: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    text_to_image: Option<f64>,
}

/// Effort context for matching a catalog model against effort-tagged benchmark variants.
pub(super) struct EffortCtx<'a> {
    pub supported: &'a [String],
    pub target: Option<&'a str>,
    pub default: Option<&'a str>,
    pub cap: Option<usize>,
}

#[derive(Clone, Copy)]
enum Axis { Coding, HardPrompts, Expert, Overall, TextToImage }

const AXES: [(Axis, &str, &str); 5] = [
    (Axis::Coding, "text", "coding"),
    (Axis::HardPrompts, "text", "hard_prompts"),
    (Axis::Expert, "text", "expert"),
    (Axis::Overall, "text", "overall"),
    (Axis::TextToImage, "text_to_image", "overall"),
];

type FileStamp = (PathBuf, u64, u64);
static ACTIVE_DIR: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();
static CACHED: OnceLock<Mutex<Option<(FileStamp, Board)>>> = OnceLock::new();
static LAST_TRY: OnceLock<Mutex<Option<Instant>>> = OnceLock::new();
static IN_FLIGHT: AtomicBool = AtomicBool::new(false);

/// Records the active data directory so `jobs::seeds` reads the right cache without changing its signature.
pub(in crate::routing) fn use_dir(data: &Path) {
    *ACTIVE_DIR
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = Some(data.to_path_buf());
}

pub(super) fn active_dir() -> PathBuf {
    ACTIVE_DIR
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
        .unwrap_or_else(core::data_dir)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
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

fn is_fresh(board: &Board) -> bool {
    board.fetched_ms > 0 && now_ms().saturating_sub(board.fetched_ms) < MAX_AGE_MS
}

/// Non-blocking load of fresh cached benchmark scores, memoized in memory by `(path, mtime, len)`.
/// Returns `None` once scores exceed `MAX_AGE_MS` so offline installs fall back cleanly.
pub(super) fn load(data: &Path) -> Option<Board> {
    let path = data.join(CACHE_FILE);
    let (t, len) = file_stamp(&path)?;
    let key = (path.clone(), t, len);
    let slot = CACHED.get_or_init(Default::default);
    if let Some((k, board)) = slot.lock().unwrap_or_else(|e| e.into_inner()).as_ref()
        && *k == key
    {
        return is_fresh(board).then(|| board.clone());
    }
    let bytes = fs::read(&path).ok()?;
    let board: Board = serde_json::from_slice(&bytes).ok()?;
    if board.version != FORMAT_VERSION || board.models.is_empty() || !is_fresh(&board) {
        return None;
    }
    *slot.lock().unwrap_or_else(|e| e.into_inner()) = Some((key, board.clone()));
    Some(board)
}

fn maybe_lock_elapsed() -> bool {
    LAST_TRY
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .is_some_and(|at| at.elapsed() < RETRY_FAIL)
}

/// Triggers an asynchronous background refresh when cached scores are missing or older than 24 h.
/// Never blocks the caller and backs off for 30 min after a failed/offline attempt.
pub(in crate::routing) fn maybe_refresh(data: &Path) {
    use_dir(data);
    if IN_FLIGHT.load(Ordering::Relaxed) || maybe_lock_elapsed() {
        return;
    }
    if let Some(board) = load(data)
        && now_ms().saturating_sub(board.fetched_ms) < REFRESH_OK_MS
    {
        return;
    }
    if IN_FLIGHT.swap(true, Ordering::AcqRel) {
        return;
    }
    *LAST_TRY
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
    let dir = data.to_path_buf();
    thread::spawn(move || {
        if let Some(board) = fetch_board() {
            let _ = fs::create_dir_all(&dir);
            if let Ok(bytes) = serde_json::to_vec(&board) {
                let _ = core::write_atomic(&dir.join(CACHE_FILE), &bytes);
            }
        }
        IN_FLIGHT.store(false, Ordering::Release);
    });
}

fn fetch_json(url: &str) -> Option<Value> {
    let mut cmd = Command::new(brigadier_frames::curl());
    let (secs, bytes) = (FETCH_SECS.to_string(), MAX_BYTES.to_string());
    cmd.args(["-sSfL", "--max-time", &secs, "--max-filesize", &bytes, "--", url]);
    let out = adapters::setup::run(&mut cmd, FETCH_SECS + 5).ok()?;
    out.status
        .success()
        .then(|| serde_json::from_slice(&out.stdout).ok())
        .flatten()
}

fn fetch_axis(
    cfg: &str,
    cat: &str,
    axis: Axis,
    models: &mut BTreeMap<String, ModelScores>,
    published: &mut String,
) -> bool {
    let mut off = 0usize;
    let mut kept = 0usize;
    for _ in 0..MAX_PAGES {
        let url = format!(
            "{API}?dataset=lmarena-ai%2Fleaderboard-dataset&config={cfg}&split=latest&where=%22category%22%3D%27{cat}%27&offset={off}&length={PAGE_SIZE}"
        );
        let Some(page) = fetch_json(&url) else {
            return false;
        };
        let Some(rows) = page["rows"].as_array() else {
            return false;
        };
        for item in rows {
            let row = &item["row"];
            let name = row["model_name"].as_str().unwrap_or("");
            let Some(rating) = row["rating"].as_f64().filter(|r| r.is_finite()) else {
                continue;
            };
            let key = canonical_key(name);
            if key.is_empty() {
                continue;
            }
            let effort = extract_effort(name);
            if let Some(date) = row["leaderboard_publish_date"].as_str()
                && date > published.as_str()
            {
                *published = date.to_string();
            }
            let org = norm_org(row["organization"].as_str().unwrap_or(""));
            let entry = models.entry(key).or_default();
            if entry.org.is_empty() && !org.is_empty() {
                entry.org = org;
            }
            let scores = entry.variants.entry(effort.to_string()).or_default();
            let slot = match axis {
                Axis::Coding => &mut scores.coding,
                Axis::HardPrompts => &mut scores.hard_prompts,
                Axis::Expert => &mut scores.expert,
                Axis::Overall => &mut scores.overall,
                Axis::TextToImage => &mut scores.text_to_image,
            };
            if slot.is_none_or(|cur| rating > cur) {
                *slot = Some(rating);
            }
            kept += 1;
        }
        let total = page["num_rows_total"].as_u64().unwrap_or(0) as usize;
        off += rows.len();
        if rows.len() < PAGE_SIZE || (total > 0 && off >= total) {
            break;
        }
    }
    kept > 0
}

fn fetch_board() -> Option<Board> {
    let mut models = BTreeMap::new();
    let mut published = String::new();
    for (axis, cfg, cat) in AXES {
        let ok = fetch_axis(cfg, cat, axis, &mut models, &mut published);
        if !ok && !matches!(axis, Axis::TextToImage) {
            return None;
        }
    }
    (!models.is_empty()).then(|| Board {
        version: FORMAT_VERSION,
        source: SOURCE.into(),
        url: SOURCE_URL.into(),
        published,
        fetched_ms: now_ms(),
        models,
    })
}

fn norm_org(org: &str) -> String {
    org.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

/// Extracts a canonical effort label from parenthetical tags (e.g. `(Max)` -> `"max"`,
/// `(High, 32K, 20251101)` -> `"high"`, `(Instant)` / `(Non-Thinking)` -> `"none"`,
/// `(Thinking)` -> `"high"`); returns `""` when unlabelled.
fn extract_effort(raw: &str) -> &'static str {
    let (mut fallback, mut rest) = ("", raw);
    while let Some(open) = rest.find(['(', '[']) {
        let after = &rest[open + 1..];
        let Some(close) = after.find([')', ']']) else { break };
        for tok in after[..close].split(|c: char| c == ',' || c == '/' || c.is_whitespace()) {
            match tok.to_ascii_lowercase().as_str() {
                "none" => return "none",
                "minimal" => return "minimal",
                "low" => return "low",
                "medium" => return "medium",
                "high" => return "high",
                "xhigh" => return "xhigh",
                "max" => return "max",
                "non-thinking" | "non-reasoning" | "instant" => fallback = "none",
                "thinking" | "reasoning" if fallback.is_empty() => fallback = "high",
                _ => {}
            }
        }
        rest = &after[close + 1..];
    }
    fallback
}

fn strip_parens(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut depth = 0usize;
    for ch in raw.chars() {
        match ch {
            '(' | '[' => depth += 1,
            ')' | ']' => depth = depth.saturating_sub(1),
            _ if depth == 0 => out.push(ch),
            _ => {}
        }
    }
    out
}

fn is_quant(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() >= 3
        && b[0] == b'q'
        && (b'2'..=b'8').contains(&b[1])
        && (b[2] == b'_' || b[2..].iter().all(|c| matches!(c, b'k' | b'm' | b's' | b'l' | b'0'..=b'9')))
}

fn is_date(s: &str) -> bool {
    s.len() == 8 && s.bytes().all(|b| b.is_ascii_digit()) && (s.starts_with("202") || s.starts_with("203"))
}

fn push_alnum_parts(seg: &str, out: &mut Vec<String>) {
    for raw in seg.split(|c: char| !c.is_ascii_alphanumeric()) {
        if raw.is_empty() || NOISE.contains(&raw) || is_date(raw) || is_quant(raw) {
            continue;
        }
        // Split `<word><digits>` (e.g. `qwen3` -> `qwen 3`) while keeping short prefix codes
        // (`v4`, `k3`, `m4`, `o3`) and parameter sizes (`27b`, `128e`).
        let split_at = raw.find(|c: char| c.is_ascii_digit());
        if let Some(i) = split_at
            && i >= 2
            && raw[..i].bytes().all(|b| b.is_ascii_alphabetic())
            && raw[i..].bytes().all(|b| b.is_ascii_digit())
        {
            out.push(raw[..i].to_string());
            out.push(raw[i..].to_string());
        } else {
            out.push(raw.to_string());
        }
    }
}

/// Normalizes a model ID or display name into space-separated identity tokens, stripping provider
/// paths, parenthetical effort/date notes, and local quantization tags while preserving version
/// and parameter-size identity.
fn canonical_key(raw: &str) -> String {
    let mut s = raw.trim();
    if let Some((_, tail)) = s.rsplit_once('/') {
        s = tail;
    }
    if let Some((prefix, rest)) = s.split_once('.')
        && !prefix.is_empty()
        && prefix.bytes().all(|b| b.is_ascii_alphabetic())
        && rest.contains('-')
    {
        s = rest;
    }
    let clean = strip_parens(s).to_ascii_lowercase();
    let mut tokens = Vec::new();
    for segment in clean.split(':') {
        for piece in segment.split('-') {
            if !is_quant(piece) && !NOISE.contains(&piece) {
                push_alnum_parts(piece, &mut tokens);
            }
        }
    }
    tokens.join(" ")
}

fn match_model<'a>(
    board: &'a Board,
    id: &str,
    name: &str,
    maker: Option<&str>,
) -> Option<&'a ModelScores> {
    let keys = [canonical_key(name), canonical_key(id)];
    for k in &keys {
        if !k.is_empty()
            && let Some(m) = board.models.get(k)
        {
            return Some(m);
        }
    }
    // Match vendor-omitted display names (e.g. `"Opus 5.5"` with maker `"Anthropic"` -> `"claude opus 5 5"`).
    let org = norm_org(maker?);
    if org.is_empty() {
        return None;
    }
    keys.iter().filter(|k| k.contains(' ')).find_map(|k| {
        board.models.iter().find_map(|(bk, m)| {
            let tail = bk.split_once(' ')?.1;
            (m.org == org && tail == k.as_str()).then_some(m)
        })
    })
}

fn axis_score(s: &Scores, job_id: &str) -> Option<f64> {
    match job_id {
        "code" => s.coding,
        "debug" | "web" => s.expert,
        "orchestrate" => s.hard_prompts,
        "review" => match (s.coding, s.hard_prompts) {
            (Some(c), Some(h)) => Some((c + h) * 0.5),
            _ => None,
        },
        "quick" | "drive" => s.overall,
        "images" => s.text_to_image,
        _ => None,
    }
}

fn variant_allowed(vkey: &str, ctx: &EffortCtx<'_>) -> bool {
    let (Some(cap_idx), false) = (ctx.cap, ctx.supported.is_empty()) else {
        return true;
    };
    let want = if vkey.is_empty() { ctx.default.unwrap_or("medium") } else { vkey };
    let Some(mapped) = adapters::map_effort(ctx.supported, want) else {
        return false;
    };
    ctx.supported.iter().position(|e| e.as_str() == mapped).is_some_and(|i| i <= cap_idx)
}

/// Returns the comparable benchmark score for `job_id` at the model's effective/allowed effort;
/// never guesses or uses a score from an effort above a saved cap.
pub(super) fn job_score(
    board: &Board,
    job_id: &str,
    id: &str,
    name: &str,
    maker: Option<&str>,
    ctx: &EffortCtx<'_>,
) -> Option<f64> {
    let m = match_model(board, id, name, maker)?;
    let avail: Vec<(&str, f64)> = m
        .variants
        .iter()
        .filter(|(k, _)| variant_allowed(k, ctx))
        .filter_map(|(k, s)| Some((k.as_str(), axis_score(s, job_id)?)))
        .collect();
    if avail.is_empty() {
        return None;
    }
    let Some(target) = ctx.target else {
        return avail
            .iter()
            .copied()
            .find(|(k, _)| k.is_empty())
            .or_else(|| {
                avail
                    .iter()
                    .copied()
                    .min_by_key(|(k, _)| adapters::canonical_effort_rank(k).unwrap_or(usize::MAX))
            })
            .map(|(_, s)| s);
    };
    let tr = adapters::canonical_effort_rank(target).unwrap_or(3);
    avail
        .iter()
        .copied()
        .find(|(k, _)| k.eq_ignore_ascii_case(target))
        .or_else(|| avail.iter().copied().find(|(k, _)| k.is_empty()))
        .or_else(|| {
            avail.iter().copied().min_by_key(|(k, _)| {
                let r = adapters::canonical_effort_rank(k).unwrap_or(3);
                (r.abs_diff(tr), r)
            })
        })
        .map(|(_, s)| s)
}

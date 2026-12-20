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
const FORMAT_VERSION: u32 = 1;

const REFRESH_OK_MS: u64 = 24 * 3600 * 1000;
const RETRY_FAIL: Duration = Duration::from_secs(30 * 60);
const PAGE_SIZE: usize = 100;
const MAX_PAGES: usize = 6;
const MAX_BYTES: u64 = 2 << 20;
const FETCH_SECS: u64 = 10;

/// Non-identity tokens stripped when matching live catalog models to benchmark rows.
const NOISE: &[&str] = &[
    "preview",
    "exp",
    "experimental",
    "instruct",
    "chat",
    "latest",
    "free",
    "thinking",
    "auto",
    "fast",
    "it",
    "fp8",
    "fp16",
    "bf16",
    "int4",
    "int8",
    "nvfp4",
    "gguf",
    "mlx",
];

#[derive(Clone, Default, Serialize, Deserialize)]
pub(super) struct Board {
    version: u32,
    source: String,
    url: String,
    published: String,
    fetched_ms: u64,
    models: BTreeMap<String, Scores>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct Scores {
    org: String,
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

#[derive(Clone, Copy)]
enum Axis {
    Coding,
    HardPrompts,
    Expert,
    Overall,
    TextToImage,
}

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
    let mut guard = ACTIVE_DIR
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    *guard = Some(data.to_path_buf());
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
    let t = m
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_nanos() as u64);
    Some((t, m.len()))
}

/// Change stamp for `benchmarks.json`, used to refresh unsaved default views when fresh scores land.
pub(in crate::routing) fn stamp(data: &Path) -> u64 {
    file_stamp(&data.join(CACHE_FILE)).map_or(0, |(t, len)| t ^ len.rotate_left(17))
}

/// Non-blocking load of cached benchmark scores, memoized in memory by `(path, mtime, len)`.
pub(super) fn load(data: &Path) -> Option<Board> {
    let path = data.join(CACHE_FILE);
    let (t, len) = file_stamp(&path)?;
    let key = (path.clone(), t, len);
    let slot = CACHED.get_or_init(Default::default);
    if let Some((k, board)) = slot.lock().unwrap_or_else(|e| e.into_inner()).as_ref()
        && *k == key
    {
        return Some(board.clone());
    }
    let bytes = fs::read(&path).ok()?;
    let board: Board = serde_json::from_slice(&bytes).ok()?;
    if board.version != FORMAT_VERSION || board.models.is_empty() {
        return None;
    }
    *slot.lock().unwrap_or_else(|e| e.into_inner()) = Some((key, board.clone()));
    Some(board)
}

/// Triggers an asynchronous background refresh when cached scores are missing or older than 24 h.
/// Never blocks the caller and backs off for 30 min after a failed/offline attempt.
pub(in crate::routing) fn maybe_refresh(data: &Path) {
    use_dir(data);
    if IN_FLIGHT.load(Ordering::Relaxed) {
        return;
    }
    if let Some(at) = *LAST_TRY
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        && at.elapsed() < RETRY_FAIL
    {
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
    cmd.args([
        "-sSfL",
        "--max-time",
        &FETCH_SECS.to_string(),
        "--max-filesize",
        &MAX_BYTES.to_string(),
        "--",
        url,
    ]);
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
    models: &mut BTreeMap<String, Scores>,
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
            let slot = match axis {
                Axis::Coding => &mut entry.coding,
                Axis::HardPrompts => &mut entry.hard_prompts,
                Axis::Expert => &mut entry.expert,
                Axis::Overall => &mut entry.overall,
                Axis::TextToImage => &mut entry.text_to_image,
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
        && (b[2] == b'_'
            || b[2..]
                .iter()
                .all(|c| matches!(c, b'k' | b'm' | b's' | b'l' | b'0'..=b'9')))
}

fn is_date(s: &str) -> bool {
    s.len() == 8
        && s.bytes().all(|b| b.is_ascii_digit())
        && (s.starts_with("202") || s.starts_with("203"))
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

fn match_scores<'a>(
    board: &'a Board,
    id: &str,
    name: &str,
    maker: Option<&str>,
) -> Option<&'a Scores> {
    let keys = [canonical_key(name), canonical_key(id)];
    for k in &keys {
        if !k.is_empty()
            && let Some(s) = board.models.get(k)
        {
            return Some(s);
        }
    }
    // Match vendor-omitted display names (e.g. `"Opus 5.5"` with maker `"Anthropic"` -> `"claude opus 5 5"`).
    let org = norm_org(maker?);
    if org.is_empty() {
        return None;
    }
    for k in &keys {
        if !k.contains(' ') {
            continue;
        }
        let found = board.models.iter().find_map(|(bk, scores)| {
            let tail = bk.split_once(' ')?.1;
            (scores.org == org && tail == k.as_str()).then_some(scores)
        });
        if found.is_some() {
            return found;
        }
    }
    None
}

/// Returns the comparable benchmark score for `job_id` if this model has one; never guesses.
pub(super) fn job_score(
    board: &Board,
    job_id: &str,
    id: &str,
    name: &str,
    maker: Option<&str>,
) -> Option<f64> {
    let s = match_scores(board, id, name, maker)?;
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

//! Unified Two-Regime Verbatim O(1) Hand-Off (zero model-written summaries; user words verbatim):
//! - Regime 1 (`<= 300 KB` talk): incremental O(1) delta KEEP (`helper-kept.json` under
//!   `helper-kept.lock`) + deterministic safety pins + background pre-indexing after ~70% of line.
//! - Regime 2 (`> 300 KB` talk): automatic O(1) pre-flight multi-hop Porter FTS5 retrieval.
//!
//! Helper model chosen by a provider-neutral rule (`pick.rs`, zero hardcoded model names).

mod assemble;
mod delta;
mod fts;
mod keep;
mod pick;
mod preflight;
mod text;

use super::estimate::tokens;
use super::records::upto;
use crate::adapters::Adapter;
use crate::{Run, Spec, fold::Fold};
pub use pick::parse_models_dev_prices;
use serde_json::{Value, json};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Total verbatim talk bytes above which a session switches automatically to Regime 2 pre-flight.
const REGIME2_TALK_BYTES: usize = 300_000;
/// Only expose a live "Refreshing memory…" marker when a hand-off actually waits this long.
const REFRESH_SHOW_AFTER: Duration = Duration::from_millis(500);
/// Poll interval for cooperative Stop / session-removal cancellation.
const CANCEL_POLL: Duration = Duration::from_millis(50);

const BANK: &str = "\n=== 2. OLDER CONVERSATION (FACT BANK) ===\n";
const HISTORY: &str = "\n=== 3. RECENT CONVERSATION ";
const POINTERS: &str = "\n## Where everything else is\n";
const CURRENT: &str = "\n\n=== CURRENT INPUT ===";

/// Result of enhancing a hand-off packet.
pub struct Outcome {
    pub packet: String,
    /// True when cancelled mid-flight by Stop or session removal — caller aborts launch cleanly.
    pub stopped: bool,
}

/// Resolves helper setting: `"auto"` by default, `"off"` when disabled, or `<model>:<effort>`.
fn setting() -> Option<String> {
    let raw = std::env::var("BRIGADIER_HELPER").unwrap_or_else(|_| "auto".into());
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case("off")
        || trimmed.eq_ignore_ascii_case("0")
        || trimmed.eq_ignore_ascii_case("false")
    {
        return None;
    }
    Some(trimmed.to_string())
}

/// Whether `helper.jsonl` timing/usage telemetry should be recorded in `<session>/helper.jsonl`.
fn log_enabled() -> bool {
    std::env::var_os("BRIGADIER_DUMP_RENEWAL").is_some()
        || std::env::var_os("BRIGADIER_HELPER_LOG").is_some()
}

pub(super) fn merge_usage(dst: &mut serde_json::Map<String, Value>, src: &Value) {
    for (model, kinds) in src.as_object().into_iter().flatten() {
        for (kind, n) in kinds.as_object().into_iter().flatten() {
            let had = dst.get(model).map_or(0, |m| m[kind].as_u64().unwrap_or(0));
            dst.entry(model.clone()).or_insert_with(|| json!({}))[kind] =
                (had + n.as_u64().unwrap_or(0)).into();
        }
    }
}

fn now_ns() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos())
}

fn cancelled_on_disk(dir: &Path, started_ns: u128) -> bool {
    if !dir.join("session.json").is_file() {
        return true;
    }
    let Ok(body) = std::fs::read_to_string(dir.join("helper-cancel")) else {
        return false;
    };
    let mut parts = body.split_whitespace();
    let Some(ts) = parts.next().and_then(|s| s.parse::<u128>().ok()) else {
        return false;
    };
    let active = parts.next() == Some("active");
    ts >= started_ns || (active && now_ns().saturating_sub(ts) < 10_000_000_000)
}

/// Watches `<session>/helper-cancel`, session deletion, and any external `AtomicBool` so Stop
/// or deletion interrupts in-flight helper subprocesses within ~50 ms (even if Stop itself finishes
/// in a few milliseconds).
struct CancelWatch {
    stop: Arc<AtomicBool>,
    done: Option<mpsc::Sender<()>>,
    worker: Option<thread::JoinHandle<()>>,
}

impl CancelWatch {
    fn start(dir: &Path, external: Option<Arc<AtomicBool>>) -> Self {
        let started_ns = now_ns();
        let already = external.as_ref().is_some_and(|c| c.load(Ordering::SeqCst))
            || cancelled_on_disk(dir, started_ns);
        let stop = Arc::new(AtomicBool::new(already));
        if already {
            return Self {
                stop,
                done: None,
                worker: None,
            };
        }
        let (tx, rx) = mpsc::channel();
        let watch_dir = dir.to_path_buf();
        let flag = Arc::clone(&stop);
        let worker = thread::spawn(move || {
            while rx.recv_timeout(CANCEL_POLL) == Err(RecvTimeoutError::Timeout) {
                if external.as_ref().is_some_and(|c| c.load(Ordering::SeqCst))
                    || cancelled_on_disk(&watch_dir, started_ns)
                {
                    flag.store(true, Ordering::SeqCst);
                    break;
                }
            }
        });
        Self {
            stop,
            done: Some(tx),
            worker: Some(worker),
        }
    }
}

impl Drop for CancelWatch {
    fn drop(&mut self) {
        self.done.take();
        if let Some(h) = self.worker.take() {
            let _ = h.join();
        }
    }
}

/// Writes `<session>/refreshing` (holding `pid start_us`) only if the foreground hand-off waits
/// > 500 ms and the session still exists, removing it on Drop so fast renewals never flicker.
struct RefreshGuard {
    cancel: Option<mpsc::Sender<()>>,
    worker: Option<thread::JoinHandle<()>>,
    path: PathBuf,
}

impl RefreshGuard {
    fn start(dir: &Path, stop: Arc<AtomicBool>) -> Self {
        let path = dir.join("refreshing");
        let (tx, rx) = mpsc::channel();
        let dir_owned = dir.to_path_buf();
        let at = path.clone();
        let worker = thread::spawn(move || {
            if rx.recv_timeout(REFRESH_SHOW_AFTER) == Err(RecvTimeoutError::Timeout)
                && !stop.load(Ordering::SeqCst)
                && dir_owned.join("session.json").is_file()
            {
                let pid = std::process::id() as i32;
                let start_us = brigadier_frames::procs::info(pid).map_or(0, |p| p.start_us);
                let body = format!("{pid} {start_us}\n");
                let _ = crate::write_atomic(&at, body.as_bytes());
            }
        });
        Self {
            cancel: Some(tx),
            worker: Some(worker),
            path,
        }
    }
}

impl Drop for RefreshGuard {
    fn drop(&mut self) {
        self.cancel.take();
        if let Some(h) = self.worker.take() {
            let _ = h.join();
        }
        let _ = std::fs::remove_file(&self.path);
    }
}

/// Enhances a freshly built skeleton `packet` with verbatim Regime 1 (incremental KEEP) or
/// Regime 2 (O(1) Porter FTS5 pre-flight retrieval). Falls back cleanly to `packet` on any error
/// or when the adapter has no `ask_once`. Sets `stopped: true` on Stop or session removal.
#[allow(clippy::too_many_arguments)]
pub fn enhance(
    spec: &Spec,
    f: &Fold,
    a: &dyn Adapter,
    run: &Run,
    account_id: Option<&str>,
    to_model: Option<&str>,
    packet: String,
    why: &str,
    after: &str,
) -> Outcome {
    if !a.can_ask_once() {
        return Outcome {
            packet,
            stopped: false,
        };
    }
    let Some(set) = setting() else {
        return Outcome {
            packet,
            stopped: false,
        };
    };
    let watch = CancelWatch::start(&spec.dir, None);
    if watch.stop.load(Ordering::SeqCst) {
        return Outcome {
            packet,
            stopped: true,
        };
    }
    let began = Instant::now();
    let _guard = RefreshGuard::start(&spec.dir, Arc::clone(&watch.stop));
    let mut row = json!({
        "ts": brigadier_frames::log::now_ms(),
        "why": why,
        "renewal": f.generation + 1,
        "helper": set,
        "mode": "unified-v2",
    });
    let made = swapped(
        spec,
        f,
        a,
        run,
        account_id,
        to_model,
        &packet,
        after,
        &set,
        &watch.stop,
        &mut row,
    );
    if watch.stop.load(Ordering::SeqCst) {
        return Outcome {
            packet,
            stopped: true,
        };
    }
    let Some(made) = made.transpose() else {
        return Outcome {
            packet,
            stopped: false,
        };
    };
    row["ms"] = (began.elapsed().as_millis() as u64).into();
    row["fallback"] = made.is_err().into();
    let out = made.unwrap_or_else(|e| {
        row["error"] = upto(&e, 100).unwrap_or(&e).into();
        packet
    });
    if log_enabled() && spec.dir.join("session.json").is_file() {
        row["packet_tokens"] = tokens(&out).into();
        row["packet_bytes"] = out.len().into();
        if let Err(e) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(spec.dir.join("helper.jsonl"))
            .and_then(|mut w| writeln!(w, "{row}"))
        {
            eprintln!("helper.jsonl: {e}");
        }
    }
    Outcome {
        packet: out,
        stopped: false,
    }
}

/// Runs Regime 1 incremental delta KEEP silently in the background once context crosses ~70% of
/// the session's renewal line, so the next renewal assembles in < 5 ms with zero wait.
pub fn preindex(spec: &crate::Ready, f: &Fold, cancel: Arc<AtomicBool>) {
    let Some(set) = setting() else { return };
    if f.turn.is_some() || cancel.load(Ordering::SeqCst) || cancelled_on_disk(&spec.dir, now_ns()) {
        return;
    }
    let b = crate::rebirth::backend(spec, f);
    let line = crate::rebirth::room_line(spec, f, b, None);
    let used = f
        .context
        .as_ref()
        .and_then(|c| c["used"].as_u64())
        .unwrap_or(0);
    if used < line * 70 / 100 {
        return;
    }
    let Ok((msgs, pieces)) = keep::talk(spec) else {
        return;
    };
    let total_talk_bytes: usize = pieces.iter().map(|p| p.text.len()).sum();
    if total_talk_bytes == 0 || total_talk_bytes > REGIME2_TALK_BYTES {
        return;
    }
    let idx = keep::load_index(&spec.dir, &msgs);
    if idx.last_msg >= msgs.len() {
        return;
    }
    let Some(a) = crate::adapters::get(b).filter(|a| a.can_ask_once()) else {
        return;
    };
    let Some(run) = crate::account::first_run(spec, f, b, None) else {
        return;
    };
    let account_id = f.accounts.get(b).map(String::as_str);
    let Ok(choice) = pick::choose(spec, a, &run, account_id, &set) else {
        return;
    };
    let watch = CancelWatch::start(&spec.dir, Some(cancel));
    if watch.stop.load(Ordering::SeqCst) {
        return;
    }
    let mut row = json!({});
    let _ = keep::update_delta(
        spec,
        a,
        &run,
        &choice,
        &msgs,
        &pieces,
        &watch.stop,
        &mut row,
    );
}

fn last_user_message(msgs: &[keep::Msg], pieces: &[keep::Piece]) -> Option<String> {
    let last_idx = msgs.iter().rposition(|m| m.from == "user")?;
    let text: String = pieces
        .iter()
        .filter(|p| p.msg == last_idx)
        .map(|p| p.text.as_str())
        .collect();
    let trimmed = text.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

#[allow(clippy::too_many_arguments)]
fn swapped(
    spec: &Spec,
    f: &Fold,
    a: &dyn Adapter,
    run: &Run,
    account_id: Option<&str>,
    to_model: Option<&str>,
    packet: &str,
    after: &str,
    set: &str,
    stop: &AtomicBool,
    row: &mut Value,
) -> Result<Option<String>, String> {
    let cut = (|| {
        let p = packet.rfind(POINTERS).unwrap_or(packet.len());
        let h = packet[..p].rfind(HISTORY)?;
        let b = packet[..h].rfind(BANK)?;
        Some((b, h, p))
    })();
    let (bank, history, ptrs) = cut.ok_or("the packet has no sections")?;
    let (before_s, history_mid, history_s) =
        (&packet[..bank], &packet[history..ptrs], &packet[history..]);

    let mut helper_run = run.clone();
    if let Some(m) = to_model {
        helper_run.model = Some(m.to_string());
    }
    let choice = pick::choose(spec, a, &helper_run, account_id, set)?;
    row["picked_model"] = choice.model.clone().into();
    row["picked_via"] = choice.via.into();

    let (msgs, pieces) = keep::talk(spec).map_err(|e| e.to_string())?;
    let total_talk_bytes: usize = pieces.iter().map(|p| p.text.len()).sum();
    if total_talk_bytes > REGIME2_TALK_BYTES {
        let trimmed = after.trim();
        let needs_ctx = trimmed.is_empty()
            || trimmed.len() < 80
            || trimmed.split_whitespace().count() < 5
            || trimmed.starts_with("Worker ")
            || trimmed.starts_with("[Workers ");
        let query = match (
            trimmed.is_empty(),
            needs_ctx,
            last_user_message(&msgs, &pieces),
        ) {
            (true, _, u) => u,
            (false, true, Some(u)) if u != trimmed => {
                Some(format!("{trimmed}\n\nLatest user message:\n{u}"))
            }
            (false, _, _) => Some(trimmed.to_string()),
        };
        let Some(query) = query else {
            // Never fall back into full-session Regime 1 scans on a >300 KB session.
            return Ok(None);
        };
        return run_regime2(
            spec,
            f,
            a,
            &helper_run,
            to_model,
            &choice,
            before_s,
            history_s,
            after,
            &query,
            stop,
            row,
        );
    }

    keep::run_regime1(
        spec,
        f,
        a,
        &helper_run,
        to_model,
        &choice,
        before_s,
        history_mid,
        history_s,
        after,
        &msgs,
        &pieces,
        stop,
        row,
    )
}

#[allow(clippy::too_many_arguments)]
fn run_regime2(
    spec: &Spec,
    f: &Fold,
    a: &dyn Adapter,
    run: &Run,
    to_model: Option<&str>,
    choice: &pick::HelperChoice,
    before_s: &str,
    history_s: &str,
    after: &str,
    query: &str,
    stop: &AtomicBool,
    row: &mut Value,
) -> Result<Option<String>, String> {
    let room_tok = crate::handoff::room::room(spec, f, a.name(), to_model, after);
    let hard_tok = crate::handoff::room::hard_room(spec, f, a.name(), to_model, after);
    let base_tok = tokens(before_s) + tokens(history_s);
    let eff_room = if base_tok + 2_000 <= room_tok {
        room_tok
    } else {
        hard_tok
    };
    if eff_room <= base_tok + 300 {
        return Ok(None);
    }
    let rem_tok = eff_room.saturating_sub(base_tok);
    let room_bytes = keep::MAX_SEC2_BYTES.min(rem_tok.saturating_mul(3));
    let ret = preflight::retrieve(spec, a, run, choice, query, room_bytes, rem_tok, stop, row)?;
    let (tail_before_cur, tail_cur) = match history_s.rfind(CURRENT) {
        Some(pos) => (&history_s[..pos], &history_s[pos..]),
        None => (history_s, ""),
    };
    let out = format!(
        "{before_s}{}{tail_before_cur}{}{tail_cur}",
        ret.section_2, ret.tail_check
    );
    if tokens(&out) > eff_room {
        return Ok(None);
    }
    row["section_tokens"] = tokens(&ret.section_2).into();
    Ok(Some(out))
}

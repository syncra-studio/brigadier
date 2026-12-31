//! Regime 1: O(1) incremental delta KEEP with cancel-aware advisory lockfile (`helper-kept.lock`),
//! atomic persistence (`helper-kept.json` v2), deterministic safety pins (40-char commit hashes,
//! card answers, peer/worker messages), and commentary-walk prompt pairing.

use super::delta::{ask_keeps, parts_in, section, stands};
use super::pick::HelperChoice;
use crate::adapters::Adapter;
use crate::handoff::estimate::tokens;
use crate::handoff::records::upto;
use crate::{Run, Spec, fold::Fold};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashMap};
use std::fs::{File, OpenOptions, TryLockError};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

const PIECE: usize = 1_200;
/// Regime 1 Section 2 ceiling in estimated tokens (~14.5k real tokens) and max Section 2 bytes.
const FILL_REGIME1: usize = 20_000;
pub(super) const MAX_SEC2_BYTES: usize = 60_000;
/// Maximum unpicked recent tail pieces appended only when history is otherwise empty.
const RECENT_TAIL: usize = 2;

pub(super) struct Piece {
    pub id: String,
    pub msg: usize,
    pub nth: usize,
    pub of: usize,
    pub text: String,
}

pub(super) struct Msg {
    pub at: String,
    pub from: &'static str,
    pub who: String,
    pub ts: u64,
}

/// Persisted incremental index in `<session>/helper-kept.json`: piece IDs only, zero summaries.
#[derive(Default, Serialize, Deserialize)]
pub(super) struct KeptIndex {
    #[serde(default)]
    pub v: u32,
    /// Number of talk messages already scanned for KEEP.
    #[serde(default)]
    pub last_msg: usize,
    /// Frame reference of `msgs[last_msg - 1]` so rewinds invalidate stale indices cleanly.
    #[serde(default)]
    pub last_at: String,
    /// Piece IDs kept so far (append-only union, preserving first-seen order).
    #[serde(default)]
    pub kept: Vec<String>,
    /// Verified `(old_piece_id, new_piece_id)` pairs where `new` completely supersedes `old`.
    #[serde(default)]
    pub superseded: Vec<(String, String)>,
}

/// Whether `text` holds a 40-character lowercase hex commit hash (word-bounded, mixed digits+hex).
pub(super) fn has_commit_hash(text: &str) -> bool {
    text.split(|c: char| !c.is_ascii_alphanumeric()).any(|w| {
        w.len() == 40
            && w.bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            && w.bytes().any(|b| b.is_ascii_digit())
            && w.bytes().any(|b| (b'a'..=b'f').contains(&b))
    })
}

/// Strips Brigadier's synthetic worker-conflict banner and internal-only footer from archived
/// worker reports so settled conflict lists don't bloat Section 2.
fn clean_worker(text: &str) -> String {
    let mut out = Vec::new();
    let mut in_conflict = false;
    for l in text.lines() {
        let t = l.trim();
        if in_conflict {
            if l.starts_with("Worker ") || l.starts_with("The user messaged your worker ") {
                in_conflict = false;
            } else {
                if t.ends_with(']') {
                    in_conflict = false;
                }
                continue;
            }
        }
        if t.starts_with("[Workers ")
            && (t.contains("changed the same files") || t.contains("may conflict"))
        {
            if !t.ends_with(']') {
                in_conflict = true;
            }
            continue;
        }
        if t.starts_with("Only you see this, never the user.") {
            continue;
        }
        out.push(l);
    }
    out.join("\n").trim().to_string()
}

/// Streams only talk entries (`user|answer|agent|worker|peer`) from the active archive, skipping
/// tool calls, tool outputs, errors, and notes so large logs don't allocate megabytes of junk.
pub(super) fn talk(spec: &Spec) -> std::io::Result<(Vec<Msg>, Vec<Piece>)> {
    let (mut msgs, mut pieces, mut in_summary) = (vec![], vec![], false);
    let withdrawn = crate::handoff::records::withdrawn(&spec.dir)?;
    crate::archive::each(&spec.dir, |item, at| {
        let cid = item["cid"].as_str().unwrap_or("");
        if crate::archive::summary(item, &mut in_summary)
            || (item["kind"] == "input" && withdrawn.cids.contains(cid))
        {
            return;
        }
        let kind = item["kind"].as_str().unwrap_or("");
        if !matches!(kind, "input" | "text" | "draw_page") {
            return;
        }
        let (from, who, text, ts) = if let Some(e) = crate::archive::entry(item, at.clone()) {
            let e = crate::archive::pasted(&spec.dir, e);
            if !matches!(e.from, "user" | "agent" | "worker" | "peer") {
                return;
            }
            let body = if e.from == "worker" {
                clean_worker(&e.text)
            } else {
                e.text
            };
            (e.from, e.who, body, e.ts)
        } else if kind == "input"
            && item["control"].is_object()
            && !item["control"]["by"].is_null()
            && let Some(ans) = crate::archive::answer(item)
        {
            let by = item["control"]["by"].as_str().unwrap_or("").to_string();
            ("answer", by, ans, item["ts"].as_u64().unwrap_or(0))
        } else {
            return;
        };
        if text.trim().is_empty() {
            return;
        }
        let parts = cut(&text);
        let (msg, of) = (msgs.len(), parts.len());
        for (i, chunk) in parts.into_iter().enumerate() {
            let id = match of {
                1 => format!("{}", msg + 1),
                _ => format!("{}.{}", msg + 1, i + 1),
            };
            pieces.push(Piece {
                id,
                msg,
                nth: i + 1,
                of,
                text: chunk,
            });
        }
        msgs.push(Msg { at, from, who, ts });
    })?;
    Ok((msgs, pieces))
}

/// Loads `helper-kept.json`, resetting cleanly if missing, older version, or invalidated by rewind.
pub(super) fn load_index(dir: &Path, msgs: &[Msg]) -> KeptIndex {
    let file = dir.join("helper-kept.json");
    let idx: KeptIndex = std::fs::read(&file)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .filter(|k: &KeptIndex| k.v == 3)
        .unwrap_or_default();
    let valid = idx.last_msg <= msgs.len()
        && (idx.last_msg == 0
            || idx.last_at.is_empty()
            || msgs[idx.last_msg - 1].at == idx.last_at);
    if valid {
        KeptIndex { v: 3, ..idx }
    } else {
        KeptIndex {
            v: 3,
            last_msg: 0,
            last_at: String::new(),
            kept: vec![],
            superseded: vec![],
        }
    }
}

pub(super) struct TempDir(pub std::path::PathBuf);
impl TempDir {
    pub(super) fn new(session_dir: &Path, path: std::path::PathBuf) -> Result<Self, String> {
        if !session_dir.join("session.json").is_file() {
            return Err("session removed".into());
        }
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(path.join("cwd")).map_err(|e| e.to_string())?;
        Ok(Self(path))
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Acquires `helper-kept.lock` without blocking Stop or resurrecting a deleted session folder.
fn lock_kept(dir: &Path, stop: &AtomicBool) -> Result<File, String> {
    if stop.load(Ordering::SeqCst) {
        return Err("stopped".into());
    }
    if !dir.join("session.json").is_file() {
        return Err("session removed".into());
    }
    let f = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(false)
        .open(dir.join("helper-kept.lock"))
        .map_err(|e| e.to_string())?;
    loop {
        match f.try_lock() {
            Ok(()) => {
                if stop.load(Ordering::SeqCst) {
                    return Err("stopped".into());
                }
                if !dir.join("session.json").is_file() {
                    return Err("session removed".into());
                }
                return Ok(f);
            }
            Err(TryLockError::WouldBlock) => {
                if stop.load(Ordering::SeqCst) {
                    return Err("stopped".into());
                }
                if !dir.join("session.json").is_file() {
                    return Err("session removed".into());
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(TryLockError::Error(e)) => return Err(e.to_string()),
        }
    }
}

/// Runs incremental delta KEEP under `helper-kept.lock`, persisting updated piece IDs atomically.
/// Returns `Ok(None)` if the adapter has no `ask_once`.
#[allow(clippy::too_many_arguments)]
pub(super) fn update_delta(
    spec: &Spec,
    a: &dyn Adapter,
    run: &Run,
    choice: &HelperChoice,
    msgs: &[Msg],
    pieces: &[Piece],
    stop: &AtomicBool,
    row: &mut Value,
) -> Result<Option<(KeptIndex, Vec<usize>)>, String> {
    let log_len_before = std::fs::metadata(spec.dir.join("log")).map_or(0, |m| m.len());
    let _guard = lock_kept(&spec.dir, stop)?;
    let mut idx = load_index(&spec.dir, msgs);
    let start_piece = pieces
        .iter()
        .position(|p| p.msg >= idx.last_msg)
        .unwrap_or(pieces.len());
    let delta_range = start_piece..pieces.len();
    row["delta_pieces"] = delta_range.len().into();
    let mut unindexed_fallback: Vec<usize> = vec![];
    if delta_range.is_empty() {
        row["parts"] = 0.into();
        row["calls"] = 0.into();
        row["uncounted_calls"] = 0.into();
        row["by_model"] = json!({});
        row["lost_calls"] = json!([]);
        return Ok(Some((idx, unindexed_fallback)));
    }
    let mut keep_run = run.clone();
    keep_run.model = Some(choice.model.clone());
    keep_run.effort = choice.keep_effort.clone();
    let keep_run = keep_run.ruled(a.name())?;
    let delta_parts = parts_in(pieces, msgs, delta_range.clone());
    let tmp = TempDir::new(&spec.dir, spec.dir.join("helper-keep.tmp"))?;
    let asked = ask_keeps(a, &keep_run, &tmp.0, &delta_parts, pieces, msgs, stop, row);
    drop(tmp);
    if stop.load(Ordering::SeqCst) {
        return Err("stopped".into());
    }
    match asked {
        Ok(None) => return Ok(None),
        Ok(Some(found)) => {
            for id in found.kept {
                if !idx.kept.contains(&id) {
                    idx.kept.push(id);
                }
            }
            for pair in found.superseded {
                if !idx.superseded.contains(&pair) {
                    idx.superseded.push(pair);
                }
            }
            if !found.any_lost {
                idx.last_msg = msgs.len();
                idx.last_at = msgs.last().map_or_else(String::new, |m| m.at.clone());
            } else {
                unindexed_fallback.extend(delta_range);
            }
            let log_len_now = std::fs::metadata(spec.dir.join("log")).map_or(0, |m| m.len());
            if !spec.dir.join("session.json").is_file() {
                return Err("session removed".into());
            }
            // Don't persist pre-rewind indices if the session log was truncated mid-call.
            if log_len_now >= log_len_before
                && let Ok(bytes) = serde_json::to_vec(&idx)
            {
                let _ = crate::write_atomic(&spec.dir.join("helper-kept.json"), &bytes);
            }
        }
        Err(e) => {
            row["delta_error"] = upto(&e, 100).unwrap_or(&e).into();
            unindexed_fallback.extend(delta_range);
        }
    }
    Ok(Some((idx, unindexed_fallback)))
}

/// Runs Regime 1 end-to-end: updates any unindexed delta under lock, pins hashes/answers/peers/
/// workers, prioritizes user pieces over assistant chatter, and assembles Section 2 verbatim.
#[allow(clippy::too_many_arguments)]
pub(super) fn run_regime1(
    spec: &Spec,
    f: &Fold,
    a: &dyn Adapter,
    run: &Run,
    to_model: Option<&str>,
    choice: &HelperChoice,
    before_s: &str,
    history_mid: &str,
    history_s: &str,
    after: &str,
    msgs: &[Msg],
    pieces: &[Piece],
    stop: &AtomicBool,
    row: &mut Value,
) -> Result<Option<String>, String> {
    let Some((idx, unindexed_fallback)) =
        update_delta(spec, a, run, choice, msgs, pieces, stop, row)?
    else {
        return Ok(None);
    };
    let mut id_map: HashMap<&str, usize> = HashMap::with_capacity(pieces.len());
    for (i, p) in pieces.iter().enumerate() {
        id_map.insert(p.id.as_str(), i);
    }
    let mut kept_indices: Vec<usize> = vec![];
    let mut seen = BTreeSet::new();
    let mut push = |i: usize| {
        if seen.insert(i) {
            kept_indices.push(i);
        }
    };
    let bare_count = |text: &str| {
        let t = text.trim();
        !t.is_empty() && t.len() <= 8 && t.bytes().all(|b| b.is_ascii_digit())
    };
    for &i in unindexed_fallback.iter().rev() {
        push(i);
    }
    for (i, p) in pieces.iter().enumerate().rev() {
        if has_commit_hash(&p.text) || matches!(msgs[p.msg].from, "answer" | "peer" | "worker") {
            push(i);
        }
    }
    for id in idx.kept.iter().rev() {
        if let Some(&i) = id_map.get(id.as_str())
            && msgs[pieces[i].msg].from == "user"
        {
            push(i);
        }
    }
    for id in idx.kept.iter().rev() {
        if let Some(&i) = id_map.get(id.as_str()) {
            let p = &pieces[i];
            if msgs[p.msg].from != "user" && !bare_count(&p.text) {
                push(i);
            }
        }
    }
    row["picked"] = 0.into();
    row["kept"] = kept_indices.len().into();

    let room = crate::handoff::room::room(spec, f, a.name(), to_model, after);
    let hard_room = crate::handoff::room::hard_room(spec, f, a.name(), to_model, after);

    // Only when the decisions block whole (with pastes already shrunk) pushes Section 1 + tail
    // past `hard_room` by size alone: replace user messages ONLY when EVERY piece is superseded by
    // a strictly newer shown message (printed with one explicit pointer line), preserving all
    // orientation and open-work blocks around `## Decisions...`.
    let mut before_owned = before_s.to_string();
    if !idx.superseded.is_empty()
        && let Some(dec_pos) = before_s.find(crate::handoff::skeleton::DECISIONS_HEAD)
        && let Some(rel_next) = before_s[dec_pos..].rfind(crate::handoff::skeleton::NEXT_HEAD)
    {
        let next_pos = dec_pos + rel_next;
        let pre = &before_s[..dec_pos];
        let post = &before_s[next_pos..];
        let empty = HashMap::new();
        if let Ok(full_dec) = crate::handoff::section1(spec, &empty, None)
            && tokens(pre) + tokens(&full_dec) + tokens(post) + tokens(history_s) > hard_room
        {
            let sup_map = super::delta::verified_superseded(&idx.superseded, pieces, msgs, &id_map);
            if !sup_map.is_empty() {
                let budget =
                    hard_room.saturating_sub(tokens(pre) + tokens(post) + tokens(history_s));
                if let Ok(rebuilt) = crate::handoff::section1(spec, &sup_map, Some(budget)) {
                    before_owned = format!("{pre}{rebuilt}{post}");
                }
            }
        }
    }
    let before_s = before_owned.as_str();

    let rest_tok = tokens(before_s) + tokens(history_s);
    let eff_room = if rest_tok + 1_000 <= room {
        room
    } else {
        hard_room
    };
    let cap = FILL_REGIME1.min(eff_room.saturating_sub(rest_tok));
    let max_sec_bytes = MAX_SEC2_BYTES.min(cap.saturating_mul(4));

    let stands_here = |p: &Piece, allow_dup_s1: bool| {
        stands(history_mid, p)
            || (p.of == 1 && after == p.text)
            || (!allow_dup_s1 && msgs[p.msg].from == "user" && before_s.contains(p.text.trim()))
    };
    // Pair short/hash assistant replies with their preceding user prompt, walking past any
    // intermediate assistant commentary messages.
    let before = |i: usize| {
        let agent = |j: usize| msgs[pieces[j].msg].from == "agent";
        let short_or_hash = has_commit_hash(&pieces[i].text) || pieces[i].text.trim().len() <= 80;
        (pieces[i].nth == 1 && agent(i) && short_or_hash)
            .then(|| (0..i).rev().find(|&j| !agent(j)))
            .flatten()
    };

    let mut chosen = BTreeSet::new();
    let add_piece = |i: usize, chosen: &mut BTreeSet<usize>, allow_dup_s1: bool| -> bool {
        let p = &pieces[i];
        let twin = |&j: &usize| p.text.len() > 200 && pieces[j].text == p.text;
        if chosen.contains(&i) || stands_here(p, allow_dup_s1) || chosen.iter().any(twin) {
            return true;
        }
        chosen.insert(i);
        let rendered = section(spec, chosen, pieces, msgs);
        if tokens(&rendered) > cap || rendered.len() > max_sec_bytes {
            chosen.remove(&i);
            return false;
        }
        true
    };
    for &i in &kept_indices {
        if !add_piece(i, &mut chosen, false) {
            continue;
        }
        if let Some(j) = before(i) {
            let _ = add_piece(j, &mut chosen, true);
        }
    }
    if chosen.len() < RECENT_TAIL {
        for i in (0..pieces.len()).rev().take(RECENT_TAIL * 2) {
            if chosen.len() >= RECENT_TAIL {
                break;
            }
            let _ = add_piece(i, &mut chosen, false);
        }
    }
    let sec = section(spec, &chosen, pieces, msgs);
    let out = format!("{before_s}{sec}{history_s}");
    if tokens(&out) > eff_room {
        return Ok(None);
    }
    row["mode"] = "regime1-keep".into();
    row["pasted"] = chosen.len().into();
    row["section_tokens"] = tokens(&sec).into();
    Ok(Some(out))
}

fn cut(text: &str) -> Vec<String> {
    let mut rest: Vec<char> = text.chars().collect();
    let mut out = vec![];
    while rest.len() > PIECE {
        let half = PIECE / 2..PIECE;
        let line = half.clone().rev().find(|&i| rest[i] == '\n');
        let stop = (half.start..PIECE - 1).rfind(|&i| rest[i] == '.' && rest[i + 1] == ' ');
        let at = line.max(stop).map_or(PIECE, |i| i + 1);
        out.push(rest.drain(..at).collect());
    }
    out.push(rest.into_iter().collect());
    out
}

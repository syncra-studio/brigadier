//! Helper calls and verbatim Section 2 rendering for Regime 1 incremental delta KEEP.

use super::keep::{Msg, Piece};
use crate::adapters::Adapter;
use crate::handoff::records::{upto, when};
use crate::{Run, Spec};
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashMap};
use std::ops::Range;
use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

const HEAD: &str = include_str!("head.txt");
const KEEPS: &str = include_str!("keep.txt");
const PART: usize = 88_000;
const SIDE: usize = 12;
const WAIT: Duration = Duration::from_secs(60);

pub(super) struct DeltaFound {
    pub kept: Vec<String>,
    pub superseded: Vec<(String, String)>,
    pub any_lost: bool,
}

fn line(p: &Piece, msgs: &[Msg]) -> String {
    format!("#{} {}: {}\n", p.id, msgs[p.msg].from, p.text.trim())
}

pub(super) fn parts_in(pieces: &[Piece], msgs: &[Msg], range: Range<usize>) -> Vec<Range<usize>> {
    let slice = &pieces[range.clone()];
    let (mut out, mut from, mut got, mut base) = (vec![], 0usize, 0usize, range.start);
    for of in slice.chunk_by(|a, b| a.msg == b.msg) {
        let size: usize = of.iter().map(|p| line(p, msgs).len()).sum();
        if got > 0 && got + size > PART {
            out.push(base..base + from);
            base += from;
            (from, got) = (0, 0);
        }
        from += of.len();
        got += size;
    }
    if from > 0 {
        out.push(base..base + from);
    }
    out
}

#[allow(clippy::too_many_arguments)]
pub(super) fn ask_keeps(
    a: &dyn Adapter,
    run: &Run,
    dir: &Path,
    parts: &[Range<usize>],
    pieces: &[Piece],
    msgs: &[Msg],
    stop: &AtomicBool,
    row: &mut Value,
) -> Result<Option<DeltaFound>, String> {
    let run = run.clone().ruled(a.name())?;
    let until = Instant::now() + WAIT;
    let (next, off) = (AtomicUsize::new(0), AtomicUsize::new(0));
    let (calls, used) = (AtomicUsize::new(0), Mutex::new(Vec::<Value>::new()));
    let one = |n: usize| -> Result<(Vec<usize>, Vec<(usize, usize)>), String> {
        if stop.load(Ordering::SeqCst) {
            return Err("stopped".into());
        }
        let part: String = (pieces[parts[n].clone()].iter())
            .map(|p| line(p, msgs))
            .collect();
        let system = dir.join(format!("delta-{}.txt", n + 1));
        let words = format!("{}\n\n<old_chat>\n{part}\n</old_chat>", HEAD.trim_end());
        std::fs::write(&system, words).map_err(|e| e.to_string())?;
        let mut error = String::new();
        for _ in 0..2 {
            if stop.load(Ordering::SeqCst) {
                return Err("stopped".into());
            }
            let left = until.saturating_duration_since(Instant::now()).as_secs();
            if left == 0 {
                return Err(format!("delta {}: out of time; {error}", n + 1));
            }
            let Some(said) = a.ask_once(&run, &dir.join("cwd"), &system, KEEPS, left, stop) else {
                off.fetch_add(1, Ordering::Relaxed);
                return Err("can't be asked".into());
            };
            calls.fetch_add(1, Ordering::Relaxed);
            if stop.load(Ordering::SeqCst) {
                return Err("stopped".into());
            }
            let said = said.and_then(|(reply, tokens)| {
                (used.lock().unwrap_or_else(|e| e.into_inner())).push(tokens);
                reply
            });
            match said.and_then(|s| named_keep(&s, pieces, parts[n].clone())) {
                Ok(ids) => return Ok(ids),
                Err(e) => error = e,
            }
        }
        Err(format!("delta {}: {error}", n + 1))
    };
    let mut panicked = false;
    let mut got: Vec<(usize, Result<(Vec<usize>, Vec<(usize, usize)>), String>)> =
        Vec::with_capacity(parts.len());
    std::thread::scope(|s| {
        let lanes: Vec<_> = (0..SIDE.min(parts.len()))
            .map(|_| {
                s.spawn(|| {
                    let mut mine = vec![];
                    loop {
                        if stop.load(Ordering::SeqCst) {
                            return mine;
                        }
                        let n = next.fetch_add(1, Ordering::Relaxed);
                        if n >= parts.len() {
                            return mine;
                        }
                        mine.push((n, one(n)));
                    }
                })
            })
            .collect();
        for l in lanes {
            match l.join() {
                Ok(mine) => got.extend(mine),
                Err(_) => panicked = true,
            }
        }
    });
    if stop.load(Ordering::SeqCst) {
        return Err("stopped".into());
    }
    if off.into_inner() > 0 {
        return Ok(None);
    }
    let calls = calls.into_inner();
    let used = used.into_inner().unwrap_or_else(|e| e.into_inner());
    row["parts"] = parts.len().into();
    row["calls"] = calls.into();
    row["uncounted_calls"] = (calls - used.len()).into();
    let mut by_model = serde_json::Map::new();
    for u in &used {
        super::merge_usage(&mut by_model, u);
    }
    row["by_model"] = by_model.into();
    got.sort_by_key(|g| g.0);
    let mut lost: Vec<String> = got
        .iter()
        .filter_map(|g| g.1.as_ref().err().cloned())
        .collect();
    if panicked {
        lost.push("delta worker panicked".into());
    }
    if got.len() < parts.len() {
        lost.push("incomplete delta parts".into());
    }
    row["lost_calls"] = json!(lost);
    if !parts.is_empty() && got.iter().all(|g| g.1.is_err()) {
        return Err(lost.into_iter().next().unwrap_or_default());
    }
    let mut kept = vec![];
    let mut superseded = vec![];
    for (_, r) in got {
        if let Ok((ids, sup)) = r {
            for i in ids {
                kept.push(pieces[i].id.clone());
            }
            for (old, new) in sup {
                superseded.push((pieces[old].id.clone(), pieces[new].id.clone()));
            }
        }
    }
    Ok(Some(DeltaFound {
        kept,
        superseded,
        any_lost: !lost.is_empty(),
    }))
}

fn named_keep(
    reply: &str,
    pieces: &[Piece],
    part: Range<usize>,
) -> Result<(Vec<usize>, Vec<(usize, usize)>), String> {
    let mut ids: HashMap<String, usize> = HashMap::new();
    for i in part {
        ids.insert(pieces[i].id.clone(), i);
        if pieces[i].nth == 1 {
            ids.insert((pieces[i].msg + 1).to_string(), i);
        }
    }
    let line = (reply.lines())
        .find_map(|l| (l.trim_start_matches(|c: char| !c.is_alphanumeric())).strip_prefix("KEEP"))
        .ok_or_else(|| format!("no KEEP line in: {}", upto(reply, 40).unwrap_or(reply)))?;
    let tail = line.trim_start_matches([':', ' ', '\t']).trim();
    let mut out = vec![];
    for w in tail.split(|c: char| !c.is_ascii_digit() && c != '.') {
        if let Some(&i) = ids.get(w.trim_matches('.'))
            && !out.contains(&i)
        {
            out.push(i);
        }
    }
    if out.is_empty() && !tail.is_empty() && !tail.to_ascii_lowercase().starts_with("none") {
        return Err(format!(
            "no valid piece ids in KEEP line: {}",
            upto(tail, 40).unwrap_or(tail)
        ));
    }
    let mut superseded = vec![];
    if let Some(sup_line) = reply.lines().find_map(|l| {
        l.trim_start_matches(|c: char| !c.is_alphanumeric())
            .strip_prefix("SUPERSEDED")
    }) {
        let sup_tail = sup_line.trim_start_matches([':', ' ', '\t']).trim();
        for tok in sup_tail.split([',', ';', ' ']) {
            if let Some((a, b)) = tok.trim().split_once("->")
                && let (Some(&old), Some(&new)) = (
                    ids.get(a.trim().trim_matches('.')),
                    ids.get(b.trim().trim_matches('.')),
                )
                && pieces[new].msg > pieces[old].msg
                && !superseded.contains(&(old, new))
            {
                superseded.push((old, new));
            }
        }
    }
    Ok((out, superseded))
}

pub(super) fn stands(history: &str, p: &Piece) -> bool {
    let text = p.text.replace(crate::fold::WAKE, "");
    let text = text.trim();
    match p.of {
        1 => ["\n", " [ref"]
            .iter()
            .any(|end| history.contains(&format!("]\n{text}{end}"))),
        _ => history.contains(text),
    }
}

pub(super) fn section(
    spec: &Spec,
    chosen: &BTreeSet<usize>,
    pieces: &[Piece],
    msgs: &[Msg],
) -> String {
    let id = spec.id.as_str();
    let mut out = format!(
        "\n=== 2. OLDER CONVERSATION (VERBATIM KEPT MESSAGES) ===\nThese are the original older messages of this conversation, word for word and oldest first, picked for the new message and for later; where two disagree, the newest wins. Not all are here: find any other with `brigadier search \"<1-3 words>\" --in {id}`.\n"
    );
    if chosen.is_empty() {
        out += "None picked.\n";
    }
    let mut last = None;
    for &i in chosen {
        let (p, m) = (&pieces[i], &msgs[pieces[i].msg]);
        if i.checked_sub(1) != last || p.nth == 1 {
            if last.is_some() && !out.ends_with('\n') {
                out.push('\n');
            }
            let who = match (m.from, m.who.as_str()) {
                ("user", _) => "User".to_string(),
                ("answer", _) => "Answer given for the user".to_string(),
                ("agent", _) => "Assistant".to_string(),
                ("worker", w) => format!("Worker {w}"),
                (_, w) => format!("Session {w}"),
            };
            let part = match p.of {
                1 => String::new(),
                n => format!(" | from part {} of {n}", p.nth),
            };
            out += &format!(
                "\n[{} | {} | `brigadier read {id}#{}`{part}]\n",
                when(m.ts),
                who.trim_end(),
                m.at
            );
        }
        out += &p.text;
        last = Some(i);
    }
    if !out.ends_with('\n') {
        out.push('\n');
    }
    out
}

/// Resolves verified superseded user messages (`old_at -> new_at`): omits a user message ONLY when
/// EVERY piece of it is superseded by a strictly newer user message that itself stays shown.
pub(super) fn verified_superseded(
    superseded: &[(String, String)],
    pieces: &[Piece],
    msgs: &[Msg],
    id_map: &HashMap<&str, usize>,
) -> HashMap<String, String> {
    let mut by_piece: HashMap<usize, Vec<usize>> = HashMap::new();
    for (old_id, new_id) in superseded {
        if let (Some(&oi), Some(&ni)) = (id_map.get(old_id.as_str()), id_map.get(new_id.as_str()))
            && msgs[pieces[oi].msg].from == "user"
            && msgs[pieces[ni].msg].from == "user"
            && pieces[ni].msg > pieces[oi].msg
        {
            by_piece.entry(oi).or_default().push(pieces[ni].msg);
        }
    }
    let mut msg_pieces: Vec<Vec<usize>> = vec![vec![]; msgs.len()];
    for (pi, p) in pieces.iter().enumerate() {
        msg_pieces[p.msg].push(pi);
    }
    let mut rep_msg: HashMap<usize, usize> = HashMap::new();
    for mi in (0..msgs.len()).rev() {
        if msgs[mi].from != "user" || msg_pieces[mi].is_empty() {
            continue;
        }
        let mut newest_shown = None;
        let all_covered = msg_pieces[mi].iter().all(|pi| {
            by_piece.get(pi).is_some_and(|cands| {
                cands.iter().any(|&nm| {
                    let mut target = nm;
                    while let Some(&next) = rep_msg.get(&target) {
                        target = next;
                    }
                    if target > mi {
                        newest_shown = Some(newest_shown.map_or(target, |x: usize| x.max(target)));
                        true
                    } else {
                        false
                    }
                })
            })
        });
        if all_covered && let Some(target) = newest_shown {
            rep_msg.insert(mi, target);
        }
    }
    rep_msg
        .into_iter()
        .map(|(old_m, new_m)| (msgs[old_m].at.clone(), msgs[new_m].at.clone()))
        .collect()
}

//! `brigadier now`: live single-page factual state of the caller's own session (plus `--json`).
//! Reuses `past()`, `state`, `note`, `board`, `open`, `repos`, `pointers`, and `live` with zero
//! verdicts or hardcoded command rules.

mod state;
pub(super) mod steps;

use super::records::{key, real_reply};
use super::skeleton::{peer_body, todo_split, words};
use super::text::{clock, snap_head};
use super::{Past, note, pointers};
use crate::{Spec, fold::Fold};
use serde_json::{Value, json};
use std::io;

/// Target character ceiling for a single `brigadier now` page.
const PAGE_BUDGET: usize = 7_800;
/// Uniform cut ceiling for the newest message (with explicit inline read pointer when longer).
const NEWEST_CUT: usize = 1_500;
/// Secondary newest user/lead message ceiling when a worker report or peer message came later.
const USER_CUT: usize = 400;
/// Reply excerpt ceiling on the `now` page (with explicit inline read pointer when longer).
const REPLY_CUT: usize = 600;

fn cut_head(s: &str, max: usize, id: &str, at: &str) -> (String, bool) {
    let trimmed = s.trim();
    let n = trimmed.chars().count();
    if n <= max {
        return (trimmed.to_string(), false);
    }
    let kept = snap_head(trimmed, max);
    let cut = n.saturating_sub(kept.chars().count());
    (
        format!("{kept} ...[truncated {cut} chars; full: `brigadier read {id}#{at}`]"),
        true,
    )
}

struct MsgInfo {
    entry_idx: usize,
    at: String,
    ts: u64,
    from: String,
    text: String,
    turn_status: String,
}

fn turn_status(id: &str, p: &Past, at: &str) -> String {
    let Some(t) = p.turns.iter().rev().find(|t| t.took.iter().any(|x| x == at)) else {
        return "no turn started for it yet".into();
    };
    match t.end {
        "" => "turn open".into(),
        "done" => match t.reply.and_then(|i| p.entries.get(i)) {
            Some(r) => format!(
                "its turn ended with reply {id}#{} ({})",
                r.at,
                clock(r.ts, p.end)
            ),
            None if t.ended_silent => "its turn ended without a visible reply (NO_REPLY)".into(),
            None => "its turn ended without a reply".into(),
        },
        "stopped" => {
            let who = if t.by.is_empty() { "unknown" } else { &t.by };
            format!("its turn was stopped by {who}")
        }
        "cut" => {
            let who = if t.by.is_empty() { "Brigadier" } else { &t.by };
            format!("its turn was cut by {who}")
        }
        "failed" => {
            if t.by.is_empty() {
                "its turn failed".into()
            } else {
                format!("its turn failed ({})", t.by)
            }
        }
        other => format!("its turn ended ({other})"),
    }
}

fn newest_incoming(spec: &Spec, p: &Past) -> Option<MsgInfo> {
    let id = spec.id.as_str();
    let entry_hit = p.entries.iter().enumerate().rfind(|(_, e)| {
        (e.from == "user" && e.who.is_empty()) || matches!(e.from, "peer" | "worker")
    });
    let answer_hit = p
        .answers
        .iter()
        .filter(|a| a.2.is_empty())
        .max_by_key(|a| a.3);
    if let Some(a) = answer_hit
        && entry_hit.is_none_or(|(_, e)| a.3 > key(&e.at))
    {
        let ts = p.answered.get(&a.0).copied().unwrap_or(p.end);
        let idx = p
            .entries
            .iter()
            .position(|e| key(&e.at) > a.3)
            .unwrap_or(p.entries.len());
        return Some(MsgInfo {
            entry_idx: idx,
            at: a.0.clone(),
            ts,
            from: "user answer".into(),
            text: a.1.trim().to_string(),
            turn_status: turn_status(id, p, &a.0),
        });
    }
    let (idx, e) = entry_hit?;
    let full = words(&spec.dir, e);
    let (from, text) = match e.from {
        "user" => ("user".into(), full),
        "peer" => (
            if e.who.is_empty() {
                "peer".into()
            } else {
                format!("peer {}", e.who)
            },
            peer_body(&e.who, &full),
        ),
        _ => (format!("worker {}", e.who), full),
    };
    Some(MsgInfo {
        entry_idx: idx,
        at: e.at.clone(),
        ts: e.ts,
        from,
        text: text.trim().to_string(),
        turn_status: turn_status(id, p, &e.at),
    })
}

fn newest_user_or_lead(spec: &Spec, p: &Past, skip_at: &str) -> Option<(String, MsgInfo)> {
    let id = spec.id.as_str();
    let lead = note::lead(spec);
    let label = if lead.is_some() {
        "Newest lead message"
    } else {
        "Newest user message"
    };
    let entry_hit = p.entries.iter().enumerate().rfind(|(_, e)| {
        (e.from == "user" && e.who.is_empty())
            || (e.from == "peer" && lead.as_deref().is_some_and(|l| l == e.who))
    });
    let answer_hit = p
        .answers
        .iter()
        .filter(|a| a.2.is_empty())
        .max_by_key(|a| a.3);
    let info = if let Some(a) = answer_hit
        && entry_hit.is_none_or(|(_, e)| a.3 > key(&e.at))
    {
        let ts = p.answered.get(&a.0).copied().unwrap_or(p.end);
        let idx = p
            .entries
            .iter()
            .position(|e| key(&e.at) > a.3)
            .unwrap_or(p.entries.len());
        MsgInfo {
            entry_idx: idx,
            at: a.0.clone(),
            ts,
            from: "user answer".into(),
            text: a.1.trim().to_string(),
            turn_status: turn_status(id, p, &a.0),
        }
    } else {
        let (idx, e) = entry_hit?;
        let full = words(&spec.dir, e);
        let text = if e.from == "peer" {
            peer_body(&e.who, &full)
        } else {
            full
        };
        let from = if e.from == "peer" {
            format!("lead {}", e.who)
        } else {
            "user".into()
        };
        MsgInfo {
            entry_idx: idx,
            at: e.at.clone(),
            ts: e.ts,
            from,
            text: text.trim().to_string(),
            turn_status: turn_status(id, p, &e.at),
        }
    };
    (info.at != skip_at).then(|| (label.into(), info))
}

fn identity_line(spec: &Spec, f: &Fold, p: &Past) -> (String, Value) {
    let backend = crate::rebirth::backend(spec, f);
    let model = f
        .models
        .get(backend)
        .map(String::as_str)
        .or_else(|| (backend == spec.backend).then_some(spec.model.as_deref()).flatten())
        .unwrap_or("");
    let effort = f.efforts.get(backend).map(String::as_str);
    let on = format!("{backend} {model}").trim().to_string();
    let eff = effort.map_or(String::new(), |e| format!(", effort {e}"));
    let as_of = if p.end > 0 {
        clock(p.end, p.end)
    } else {
        "now".into()
    };
    let line = format!("Session {} · {on}{eff} · as of {as_of}\n", spec.id);
    let j = json!({"id": spec.id, "agent": backend, "model": model, "effort": effort, "as_of_ms": p.end});
    (line, j)
}

/// Builds the live factual `brigadier now` payload (`text` + structured fields for `--json`).
pub fn now(spec: &Spec, f: &Fold) -> io::Result<Value> {
    let p = super::past(spec)?;
    let id = spec.id.as_str();
    let theirs = (p.before.as_ref()).filter(|_| f.plan.written.is_none());
    let forked = theirs.map(|steps| {
        let mut f = f.clone();
        f.plan.wrote(steps);
        f
    });
    let f = forked.as_ref().unwrap_or(f);
    let was = crate::fork::record(&spec.dir)
        .and_then(|r| r["cwd"].as_str().map(brigadier_frames::plain))
        .filter(|w| *w != spec.cwd);

    let (head_line, session_json) = identity_line(spec, f, &p);

    // 1. Newest message (+ newest user/lead message if a worker/peer message came later).
    let newest = newest_incoming(spec, &p);
    let mut msg_block = String::new();
    let newest_json = if let Some(m) = &newest {
        let (shown, cut) = cut_head(&m.text, NEWEST_CUT, id, &m.at);
        msg_block += &format!(
            "Newest message ({}, {id}#{}, {} — {}):\n{shown}\n",
            m.from,
            m.at,
            clock(m.ts, p.end),
            m.turn_status
        );
        json!({
            "ref": format!("{id}#{}", m.at),
            "from": m.from,
            "ts": m.ts,
            "turn_status": m.turn_status,
            "text": shown,
            "truncated": cut,
        })
    } else {
        msg_block += "Newest message: none yet.\n";
        Value::Null
    };
    let mut user_msg_json = Value::Null;
    if let Some(m) = &newest
        && let Some((label, um)) = newest_user_or_lead(spec, &p, &m.at)
    {
        let (shown, cut) = cut_head(&um.text, USER_CUT, id, &um.at);
        msg_block += &format!(
            "\n{label} ({id}#{}, {} — {}):\n{shown}\n",
            um.at,
            clock(um.ts, p.end),
            um.turn_status
        );
        user_msg_json = json!({
            "ref": format!("{id}#{}", um.at),
            "from": um.from,
            "ts": um.ts,
            "turn_status": um.turn_status,
            "text": shown,
            "truncated": cut,
        });
    }

    // 2. Last reply that ended a turn + any newer text written mid-turn.
    let last_turn_reply_idx = p
        .turns
        .iter()
        .rev()
        .filter(|t| t.end == "done")
        .find_map(|t| t.reply);
    let mid_start = last_turn_reply_idx.map_or(0, |r| r + 1);
    let mid_turn_idx = p
        .entries
        .iter()
        .enumerate()
        .skip(mid_start)
        .rev()
        .find(|(_, e)| real_reply(e))
        .map(|(i, _)| i);

    let mut reply_block = String::new();
    let last_reply_json = if let Some(ri) = last_turn_reply_idx
        && let Some(e) = p.entries.get(ri)
    {
        let (shown, cut) = cut_head(&e.text, REPLY_CUT, id, &e.at);
        reply_block += &format!(
            "Last reply that ended a turn ({id}#{}, {}):\n{shown}\n",
            e.at,
            clock(e.ts, p.end)
        );
        json!({"ref": format!("{id}#{}", e.at), "ts": e.ts, "text": shown, "truncated": cut})
    } else {
        reply_block += "Last reply that ended a turn: none yet.\n";
        Value::Null
    };
    let mid_reply_json = if let Some(mi) = mid_turn_idx
        && let Some(e) = p.entries.get(mi)
    {
        let (shown, cut) = cut_head(&e.text, REPLY_CUT, id, &e.at);
        reply_block += &format!(
            "\nLast text written mid-turn ({id}#{}, {}, did not end a turn):\n{shown}\n",
            e.at,
            clock(e.ts, p.end)
        );
        json!({"ref": format!("{id}#{}", e.at), "ts": e.ts, "text": shown, "truncated": cut})
    } else {
        Value::Null
    };

    // 3. Running & waiting, Open to-dos, Git (measured first so Steps fits cleanly in PAGE_BUDGET).
    let (running_block, running_json) = state::render_running(spec, f, &p);
    let (open_todo, _) = todo_split(f, &p, usize::MAX);
    let todo_block = open_todo.trim_start_matches('\n').replacen("## ", "", 1);
    let todos_json = json!({
        "written": pointers::written(&p),
        "steps": f.plan.written.clone().unwrap_or(Value::Null),
    });
    let (git_block, git_json) = state::render_git(spec, &p, was.as_deref());

    // 4. Steps anchored on the last reply that ended a turn.
    let (anchor_idx, anchor_label) = match (last_turn_reply_idx, &newest) {
        (Some(r), Some(m)) if r + 1 < m.entry_idx => (
            r + 1,
            format!("since last turn-ending reply {id}#{}", p.entries[r].at),
        ),
        (Some(_), Some(m)) => (m.entry_idx, format!("since {id}#{}", m.at)),
        (Some(r), None) => (r + 1, format!("since {id}#{}", p.entries[r].at)),
        (None, _) => (0, "in this session (no turn-ending reply yet)".into()),
    };

    let fixed_len = head_line.len()
        + msg_block.len()
        + reply_block.len()
        + running_block.len()
        + todo_block.len()
        + git_block.len()
        + 12;
    let steps_budget = PAGE_BUDGET.saturating_sub(fixed_len).max(1_800);
    let (steps_block, steps_json, earlier_json) =
        steps::render(id, &p.steps, anchor_idx, &anchor_label, p.end, steps_budget);

    let text = format!(
        "{head_line}\n{msg_block}\n{reply_block}\n{steps_block}\n{running_block}\n{todo_block}\n{git_block}"
    );
    Ok(json!({
        "ok": true,
        "session": session_json,
        "newest_message": newest_json,
        "newest_user_message": user_msg_json,
        "last_reply": last_reply_json,
        "mid_turn_text": mid_reply_json,
        "steps": steps_json,
        "earlier_steps_omitted": earlier_json,
        "running": running_json,
        "todos": todos_json,
        "git": git_json,
        "text": text,
    }))
}

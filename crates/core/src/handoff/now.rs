//! `brigadier now`: live single-page factual state of the caller's own session (plus `--json`).
//! Reuses `past()`, `state`, `note`, `board`, `open`, `repos`, and `pointers` with zero verdicts
//! or hardcoded command rules.

mod state;
pub(super) mod steps;

use super::records::{key, real_reply};
use super::skeleton::{peer_body, strip_worker_boilerplate, words};
use super::text::{clock, head, snap_head};
use super::{Past, pointers};
use crate::{Spec, fold::Fold};
use serde_json::{Value, json};
use std::io;

/// Target character ceiling for a single `brigadier now` page.
const PAGE_BUDGET: usize = 12_000;
/// Uniform cut ceiling for the newest message (with explicit inline read pointer when longer).
const NEWEST_CUT: usize = 1_500;
/// Preview length for each earlier incoming message since the last turn-ending reply.
const MSG_LINE_CUT: usize = 120;
/// Maximum earlier incoming messages listed before folding older ones into a count and range.
const MAX_SINCE_MSGS: usize = 12;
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

fn one_line(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

struct MsgInfo {
    ord: (u8, u64),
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

/// All incoming messages (user, peer, worker, user card answers) in chronological order.
fn incoming_messages(spec: &Spec, p: &Past) -> Vec<MsgInfo> {
    let id = spec.id.as_str();
    let mut out = Vec::new();
    for e in &p.entries {
        let is_user = e.from == "user" && e.who.is_empty();
        if !is_user && !matches!(e.from, "peer" | "worker") {
            continue;
        }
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
        out.push(MsgInfo {
            ord: key(&e.at),
            at: e.at.clone(),
            ts: e.ts,
            from,
            text: text.trim().to_string(),
            turn_status: turn_status(id, p, &e.at),
        });
    }
    for a in p.answers.iter().filter(|a| a.2.is_empty()) {
        let ts = p.answered.get(&a.0).copied().unwrap_or(p.end);
        out.push(MsgInfo {
            ord: a.3,
            at: a.0.clone(),
            ts,
            from: "user answer".into(),
            text: a.1.trim().to_string(),
            turn_status: turn_status(id, p, &a.0),
        });
    }
    out.sort_by_key(|m| m.ord);
    out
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

    // Last reply that ended a `done` turn + any newer text written mid-turn.
    let last_turn_reply_idx = p
        .turns
        .iter()
        .rev()
        .filter(|t| t.end == "done")
        .find_map(|t| t.reply);
    let last_reply_key = last_turn_reply_idx
        .and_then(|i| p.entries.get(i))
        .map(|e| key(&e.at));
    let mid_start = last_turn_reply_idx.map_or(0, |r| r + 1);
    let mid_turn_idx = p
        .entries
        .iter()
        .enumerate()
        .skip(mid_start)
        .rev()
        .find(|(_, e)| real_reply(e))
        .map(|(i, _)| i);

    // 1. Newest message + every earlier message since the last turn-ending reply.
    let all_msgs = incoming_messages(spec, &p);
    let newest = all_msgs.last();
    let mut msg_block = String::new();
    let newest_json = if let Some(m) = newest {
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

    let since_others: Vec<&MsgInfo> = if let Some(nm) = newest {
        all_msgs
            .iter()
            .filter(|m| m.at != nm.at && last_reply_key.is_none_or(|rk| m.ord > rk))
            .collect()
    } else {
        vec![]
    };
    let mut since_msgs_json = Vec::new();
    let mut omitted_msgs_json = Value::Null;
    if !since_others.is_empty() {
        let total = since_others.len();
        let heading = match last_turn_reply_idx.and_then(|i| p.entries.get(i)) {
            Some(r) => format!(
                "\nEarlier messages since last turn-ending reply {id}#{} ({total} total):\n",
                r.at
            ),
            None => format!("\nEarlier messages before newest (no turn-ending reply yet; {total} total):\n"),
        };
        msg_block += &heading;
        let omit = total.saturating_sub(MAX_SINCE_MSGS);
        if omit > 0 {
            let (first_at, last_at) = (&since_others[0].at, &since_others[omit - 1].at);
            let cmd = format!("brigadier read {id}#{first_at} --to {last_at}");
            msg_block += &format!("({omit} earlier messages: `{cmd}`)\n");
            omitted_msgs_json = json!({"count": omit, "from": format!("{id}#{first_at}"), "to": format!("{id}#{last_at}"), "read": cmd});
        }
        for m in &since_others[omit..] {
            let clean_text = if m.from.starts_with("worker ") {
                strip_worker_boilerplate(&m.text)
            } else {
                m.text.clone()
            };
            let preview = head(&one_line(&clean_text), MSG_LINE_CUT);
            let when = clock(m.ts, p.end);
            msg_block += &format!(
                "- {id}#{} ({}, {when} — {}): {preview}\n",
                m.at, m.from, m.turn_status
            );
            since_msgs_json.push(json!({
                "ref": format!("{id}#{}", m.at),
                "from": m.from,
                "ts": m.ts,
                "turn_status": m.turn_status,
                "preview": preview,
            }));
        }
    }

    // 2. Last reply that ended a turn + any newer text written mid-turn.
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
    let todo_block = state::render_todos(f, &p);
    let todos_json = json!({
        "written": pointers::written(&p),
        "steps": f.plan.written.clone().unwrap_or(Value::Null),
    });
    let (git_block, git_json) = state::render_git(spec, &p, was.as_deref());

    // 4. Steps anchored on the last reply that ended a turn (one rule for all cases).
    let (anchor_idx, anchor_label) = match last_turn_reply_idx {
        Some(r) => (
            r + 1,
            format!("since last turn-ending reply {id}#{}", p.entries[r].at),
        ),
        None => (0, "in this session (no turn-ending reply yet)".into()),
    };

    let fixed_len = head_line.len()
        + msg_block.len()
        + reply_block.len()
        + running_block.len()
        + todo_block.len()
        + git_block.len()
        + 12;
    let steps_budget = PAGE_BUDGET.saturating_sub(fixed_len).max(2_400);
    let (steps_block, steps_json, earlier_json) =
        steps::render(id, &p.steps, anchor_idx, &anchor_label, p.end, steps_budget);

    let text = format!(
        "{head_line}\n{msg_block}\n{reply_block}\n{steps_block}\n{running_block}\n{todo_block}\n{git_block}"
    );
    Ok(json!({
        "ok": true,
        "session": session_json,
        "newest_message": newest_json,
        "messages_since_last_reply": since_msgs_json,
        "earlier_messages_omitted": omitted_msgs_json,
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

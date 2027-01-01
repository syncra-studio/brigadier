//! Session identity header and incoming message turn-status helpers for `brigadier now`.

use super::super::Past;
use super::super::records::key;
use super::super::skeleton::{peer_body, strip_worker_boilerplate, words};
use super::super::text::clock;
use crate::{Spec, fold::Fold};
use serde_json::{Value, json};

/// Preview length for each earlier incoming message since the last turn-ending reply.
pub(super) const MSG_LINE_CUT: usize = 120;
pub(super) const NO_REPLY_STATUS: &str = "its turn ended without a visible reply (NO_REPLY)";

pub(super) fn one_line(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub(super) struct MsgInfo {
    pub ord: (u8, u64),
    pub at: String,
    pub ts: u64,
    pub from: String,
    pub text: String,
    pub turn_status: String,
}

fn turn_status(id: &str, p: &Past, at: &str) -> String {
    let Some(t) = p
        .turns
        .iter()
        .rev()
        .find(|t| t.took.iter().any(|x| x == at))
    else {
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
            None if t.ended_silent => NO_REPLY_STATUS.into(),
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
pub(super) fn incoming_messages(spec: &Spec, p: &Past) -> Vec<MsgInfo> {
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
                strip_worker_boilerplate(&peer_body(&e.who, &full)),
            ),
            _ => (format!("worker {}", e.who), strip_worker_boilerplate(&full)),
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

pub(super) fn identity_line(
    spec: &Spec,
    f: &Fold,
    p: &Past,
    target: Option<super::super::Target<'_>>,
) -> (String, Value) {
    let backend = target.map_or_else(|| crate::rebirth::backend(spec, f), |t| t.backend);
    let model = target
        .and_then(|t| t.model)
        .or_else(|| {
            f.models.get(backend).map(String::as_str).or_else(|| {
                (backend == spec.backend)
                    .then_some(spec.model.as_deref())
                    .flatten()
            })
        })
        .unwrap_or("");
    let effort = target
        .and_then(|t| t.effort)
        .or_else(|| f.efforts.get(backend).map(String::as_str));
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

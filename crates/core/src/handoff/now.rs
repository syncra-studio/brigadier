//! `brigadier now`: live paged factual state of the caller's own session (plus `--json`).
//! Order (S2):
//!   (a) newest message & its status, earlier messages since last turn-ending reply, reply pointers
//!   (b) every user word, decision, rule, card answer, kept line, and worker brief whole
//!   (c) open to-dos
//!   (d) earlier turn-ending replies (1 line each) + recent talk (words only, last reply whole)
//!   (e) last steps (with real-state reminder), running & waiting, git
//!   (f) where older things are and how to search them.
//! Enforces each adapter's real shell byte ceiling (`Adapter::shell_output_bytes()`): steps yield
//! first, then older talk, then long worker reports; decisions, answers, kept lines, and open
//! to-dos NEVER give way and flow onto `--page 2`, `--page 3`, ... whole.

mod results;
mod state;
pub(super) mod steps;
mod talk;
pub(super) use talk::{add_banners, save_cached_pages, split_pages};

use super::records::{key, real_reply};
use super::skeleton::{decisions_all, peer_body, strip_worker_boilerplate, words};
use super::text::{clock, head};
use super::{Past, note, pointers, skills};
use crate::{Spec, fold::Fold};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io;

/// Preview length for each earlier incoming message since the last turn-ending reply.
const MSG_LINE_CUT: usize = 120;
/// Maximum earlier incoming messages listed before folding older ones into a count and range.
const MAX_SINCE_MSGS: usize = 12;
/// Standard unpaged render budget used when inlining the whole `now` page into a starting text.
const INLINE_PAGE_BYTES: usize = 24_000;
const NO_REPLY_STATUS: &str = "its turn ended without a visible reply (NO_REPLY)";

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

fn identity_line(
    spec: &Spec,
    f: &Fold,
    p: &Past,
    target: Option<super::Target<'_>>,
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

/// Builds the live factual `brigadier now` payload for 1-indexed `page` (`text` + JSON fields).
pub fn now(spec: &Spec, f: &Fold, page: usize) -> io::Result<Value> {
    if let Some(cached) = talk::load_cached_page(spec, page) {
        return Ok(cached);
    }
    let backend = crate::rebirth::backend(spec, f);
    let page_bytes =
        crate::adapters::get(backend).map_or(INLINE_PAGE_BYTES, |a| a.shell_output_bytes());
    let (full, mut payload) = render_full(spec, f, page_bytes, None, None)?;
    let pages = talk::paginate(&full, page_bytes);
    let total_pages = pages.len();
    if page == 1 {
        talk::save_cached_pages(spec, page_bytes, &pages);
    }
    if page == 0 || page > total_pages {
        return Ok(json!({
            "ok": false,
            "error": format!("Page {page} does not exist (this session has {total_pages} page{}).", if total_pages == 1 { "" } else { "s" }),
            "pages": total_pages,
        }));
    }
    payload["page"] = page.into();
    payload["pages"] = total_pages.into();
    payload["page_bytes"] = page_bytes.into();
    payload["next_page"] = (page < total_pages).then_some(page + 1).into();
    payload["text"] = pages[page - 1].clone().into();
    Ok(payload)
}

/// Renders the whole `brigadier now` page without shell pagination markers, addressed to `target`.
pub(super) fn render_whole(
    spec: &Spec,
    f: &Fold,
    target: super::Target<'_>,
    skip_cid: Option<&str>,
) -> io::Result<String> {
    render_full(spec, f, INLINE_PAGE_BYTES, Some(target), skip_cid).map(|(full, _)| full)
}

fn render_full(
    spec: &Spec,
    f: &Fold,
    page_bytes: usize,
    target: Option<super::Target<'_>>,
    skip_cid: Option<&str>,
) -> io::Result<(String, Value)> {
    let p = super::past(spec, skip_cid)?;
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

    let (head_line, session_json) = identity_line(spec, f, &p, target);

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

    // (b) Decisions, rules, card answers, kept lines, user wishes & worker brief — NEVER cut/dropped.
    let empty = HashMap::new();
    let (dec_body, dec_whole_ats, dec_present_ats) = decisions_all(spec, &p, &empty);
    let skill_block = skills::section(spec, &p);
    let sec_b = format!(
        "## Decisions, rules, answers & kept lines\n{}{skill_block}",
        dec_body.trim_start_matches('\n')
    );

    // (a) Current status & messages — compact 1-line index; pointers name where each text really stands.
    let all_msgs = incoming_messages(spec, &p);
    let newest = all_msgs.last();
    let newest_whole_in_decisions = newest.is_some_and(|m| dec_whole_ats.contains(&m.at));
    let newest_in_decisions = newest.is_some_and(|m| dec_present_ats.contains(&m.at));
    let newest_json = if let Some(m) = newest {
        json!({
            "ref": format!("{id}#{}", m.at),
            "from": m.from,
            "ts": m.ts,
            "turn_status": m.turn_status,
        })
    } else {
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
    let mut sec_a_since = String::new();
    let mut since_msgs_json = Vec::new();
    let mut omitted_msgs_json = Value::Null;
    if !since_others.is_empty() {
        let total = since_others.len();
        let omit = total.saturating_sub(MAX_SINCE_MSGS);
        let shown_slice = &since_others[omit..];
        let silent_n = shown_slice
            .iter()
            .filter(|m| m.turn_status == NO_REPLY_STATUS)
            .count();
        let open_n = shown_slice
            .iter()
            .filter(|m| m.turn_status == "turn open")
            .count();
        let default_status = if silent_n >= 2 && silent_n >= open_n {
            Some((NO_REPLY_STATUS, "turns ended with NO_REPLY unless noted"))
        } else if open_n >= 2 {
            Some(("turn open", "turn open unless noted"))
        } else {
            None
        };
        let note_tag = default_status.map_or(String::new(), |(_, lbl)| format!("; {lbl}"));
        let heading = match last_turn_reply_idx.and_then(|i| p.entries.get(i)) {
            Some(r) => format!(
                "Earlier messages since last turn-ending reply {id}#{} ({total} total{note_tag}):\n",
                r.at
            ),
            None => format!(
                "Earlier messages before newest (no turn-ending reply yet; {total} total{note_tag}):\n"
            ),
        };
        sec_a_since += &heading;
        if omit > 0 {
            let (first_at, last_at) = (&since_others[0].at, &since_others[omit - 1].at);
            let cmd = format!("brigadier read {id}#{first_at} --to {last_at}");
            sec_a_since += &format!("({omit} earlier messages: `{cmd}`)\n");
            omitted_msgs_json = json!({"count": omit, "from": format!("{id}#{first_at}"), "to": format!("{id}#{last_at}"), "read": cmd});
        }
        for m in shown_slice {
            let preview = head(&one_line(&m.text), MSG_LINE_CUT);
            let when = clock(m.ts, p.end);
            let status_part = match default_status {
                Some((def, _)) if m.turn_status == def => String::new(),
                _ => format!(" — {}", m.turn_status),
            };
            sec_a_since += &format!(
                "- {id}#{} ({}, {when}{status_part}): {preview}\n",
                m.at, m.from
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

    let (last_reply_line, last_reply_json) = if let Some(ri) = last_turn_reply_idx
        && let Some(e) = p.entries.get(ri)
    {
        (
            format!(
                "Last reply that ended a turn: {id}#{} ({}; shown whole in Recent talk below)\n",
                e.at,
                clock(e.ts, p.end)
            ),
            json!({"ref": format!("{id}#{}", e.at), "ts": e.ts}),
        )
    } else {
        (
            "Last reply that ended a turn: none yet.\n".into(),
            Value::Null,
        )
    };
    let mid_reply_json = mid_turn_idx.and_then(|mi| p.entries.get(mi)).map_or(
        Value::Null,
        |e| json!({"ref": format!("{id}#{}", e.at), "ts": e.ts}),
    );

    let build_sec_a = |newest_in_talk: bool, mid_in_talk: bool| -> String {
        let mut s = String::from("## Status & messages\n");
        if let Some(m) = newest {
            let loc = if newest_whole_in_decisions {
                "text in Decisions below".to_string()
            } else if newest_in_talk {
                "text in Recent talk below".to_string()
            } else if newest_in_decisions {
                "text in Decisions below".to_string()
            } else {
                format!("full text: `brigadier read {id}#{}`", m.at)
            };
            s += &format!(
                "Newest message: {id}#{} ({}, {} — {}; {loc})\n",
                m.at,
                m.from,
                clock(m.ts, p.end),
                m.turn_status
            );
        } else {
            s += "Newest message: none yet.\n";
        }
        s += &sec_a_since;
        s += &last_reply_line;
        if let Some(mi) = mid_turn_idx
            && let Some(e) = p.entries.get(mi)
        {
            let loc = if mid_in_talk {
                "shown in Recent talk below".to_string()
            } else {
                format!("read with `brigadier read {id}#{}`", e.at)
            };
            s += &format!(
                "Last text written mid-turn: {id}#{} ({}, did not end a turn; {loc})\n",
                e.at,
                clock(e.ts, p.end)
            );
        }
        s
    };

    // (c) Open to-dos — NEVER cut/dropped.
    let sec_c = format!("## {}", state::render_todos(f, &p));
    let todos_json = json!({
        "written": pointers::written(&p),
        "steps": f.plan.written.clone().unwrap_or(Value::Null),
    });

    // (f) Pointers & search commands.
    let sec_f = pointers::section(id, &p, note::CONVERSATIONS)
        .trim_start_matches('\n')
        .to_string();

    // (e) Running & waiting, Git.
    let (running_block, running_json) = state::render_running(spec, f, &p);
    let (git_block, git_json) = state::render_git(spec, &p, was.as_deref());
    let (earlier_replies, replies_json) = talk::render_earlier_replies(id, &p, last_turn_reply_idx);

    let (anchor_idx, anchor_label) = match last_turn_reply_idx {
        Some(r) => (
            r + 1,
            format!("since last turn-ending reply {id}#{}", p.entries[r].at),
        ),
        None => (0, "in this session (no turn-ending reply yet)".into()),
    };

    // Fit into one page by yielding steps -> older talk -> long worker reports.
    let fixed_bytes = head_line.len()
        + build_sec_a(true, true).len()
        + sec_b.len()
        + sec_c.len()
        + earlier_replies.len()
        + running_block.len()
        + git_block.len()
        + sec_f.len()
        + 96;
    let r_hi = (page_bytes / 5).clamp(1_600, results::DEFAULT_BUDGET);
    let try_budgets: Vec<(usize, usize, usize, usize)> = if fixed_bytes + 1_200 <= page_bytes {
        let flex = page_bytes - fixed_bytes;
        let t_hi = (flex * 3 / 5).clamp(1_800, 7_500);
        let s_hi = flex.saturating_sub(t_hi).clamp(1_000, 6_000);
        vec![
            (s_hi, t_hi, talk::TALK_WORKER_CAP, r_hi),
            (s_hi.min(2_400), t_hi, talk::TALK_WORKER_CAP, r_hi),
            (
                1_400,
                t_hi.min(2_800),
                talk::TALK_WORKER_CAP,
                r_hi.min(1_800),
            ),
            (1_000, 1_800, 900, r_hi.min(1_500)),
        ]
    } else {
        vec![(2_800, 3_600, 1_400, r_hi)]
    };

    let newest_at = newest.map(|m| m.at.as_str());
    let pin_newest_at = newest
        .filter(|_| !newest_in_decisions)
        .map(|m| m.at.as_str());
    let mut first_render = None;
    let mut chosen = None;
    for &(s_cap, t_cap, w_cap, r_cap) in &try_budgets {
        let tr = talk::render_recent_talk(
            spec,
            &p,
            last_turn_reply_idx,
            newest_at,
            pin_newest_at,
            mid_turn_idx,
            &dec_whole_ats,
            t_cap,
            w_cap,
        );
        let (res_block, res_json, res_omitted_json) =
            results::render(spec, &p, &tr.shown_ats, r_cap);
        let sec_a = build_sec_a(tr.newest_in_talk, tr.mid_in_talk);
        let sec_res = if res_block.is_empty() {
            String::new()
        } else {
            format!("\n{res_block}")
        };
        let sec_d = if earlier_replies.is_empty() {
            format!("## Recent talk\n{}", tr.text)
        } else {
            format!("## Recent talk\n{earlier_replies}\n{}", tr.text)
        };
        let (steps_block, steps_json, earlier_json) =
            steps::render(id, &p.steps, anchor_idx, &anchor_label, p.end, s_cap);
        let sec_e = format!("## Steps, running & git\n{steps_block}\n{running_block}\n{git_block}");
        let full =
            format!("{head_line}\n{sec_a}\n{sec_b}\n{sec_c}{sec_res}\n{sec_d}\n{sec_e}\n{sec_f}");
        if full.len() <= page_bytes {
            chosen = Some((full, res_json, res_omitted_json, steps_json, earlier_json));
            break;
        }
        if first_render.is_none() {
            first_render = Some((full, res_json, res_omitted_json, steps_json, earlier_json));
        }
    }
    let (full, res_json, res_omitted_json, steps_json, earlier_json) =
        chosen.or(first_render).unwrap();
    Ok((
        full,
        json!({
            "ok": true,
            "session": session_json,
            "newest_message": newest_json,
            "messages_since_last_reply": since_msgs_json,
            "earlier_messages_omitted": omitted_msgs_json,
            "last_reply": last_reply_json,
            "mid_turn_text": mid_reply_json,
            "earlier_replies": replies_json,
            "results": res_json,
            "earlier_results_omitted": res_omitted_json,
            "steps": steps_json,
            "earlier_steps_omitted": earlier_json,
            "running": running_json,
            "todos": todos_json,
            "git": git_json,
        }),
    ))
}

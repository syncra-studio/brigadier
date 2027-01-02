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
mod status;
pub(super) mod steps;
mod talk;
pub(super) use state::stopped_line;
pub(super) use talk::{add_banners, save_cached_pages, split_pages};

use self::status::{
    MSG_LINE_CUT, MsgInfo, NO_REPLY_STATUS, identity_line, incoming_messages, one_line,
};
use super::records::{key, real_reply};
use super::skeleton::decisions_all;
use super::text::{clock, head};
use super::{note, pointers, skills};
use crate::{Spec, fold::Fold};
use serde_json::{Value, json};
use std::io;

/// Maximum earlier incoming messages listed before folding older ones into a count and range.
const MAX_SINCE_MSGS: usize = 12;
/// Standard unpaged render budget used when inlining the whole `now` page into a starting text.
const INLINE_PAGE_BYTES: usize = 24_000;

/// Steps, talk, worker report and results budgets, and the last reply's cap, for a next agent whose
/// window is too small for the whole page.
const TIGHT: [((usize, usize, usize, usize), usize); 2] =
    [((1_000, 1_800, 900, 1_500), 6_000), ((0, 0, 400, 0), 2_000)];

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

/// Renders the whole `brigadier now` page without shell pagination markers, addressed to `target`,
/// and what its start stops. Recent talk and steps shrink if it then `fits`.
pub(super) fn render_whole(
    spec: &Spec,
    f: &Fold,
    target: super::Target<'_>,
    skip_cid: Option<&str>,
    fits: &dyn Fn(&str) -> bool,
) -> io::Result<(String, Value)> {
    let to = Some((target, fits));
    let (full, mut payload) = render_full(spec, f, INLINE_PAGE_BYTES, to, skip_cid)?;
    Ok((full, payload["running"]["stopped"].take()))
}

/// Who reads the page, and whether a text fits them.
type Reader<'a> = (super::Target<'a>, &'a dyn Fn(&str) -> bool);

fn render_full(
    spec: &Spec,
    f: &Fold,
    page_bytes: usize,
    to: Option<Reader<'_>>,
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

    let (head_line, session_json) = identity_line(spec, f, &p, to.map(|t| t.0));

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
    let agent = to.map_or_else(|| crate::rebirth::backend(spec, f), |(t, _)| t.backend);
    let (dec_body, dec_whole_ats, dec_present_ats) = decisions_all(spec, &p);
    let skill_block = skills::section(spec, agent, &p);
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

    let last_reply = |cap: usize| {
        if let Some(ri) = last_turn_reply_idx
            && let Some(e) = p.entries.get(ri)
        {
            let shown = match e.text.trim().chars().count() > cap {
                true => format!(
                    "over {cap} characters, so cut in Recent talk below; whole: `brigadier read {id}#{} --raw`",
                    e.at
                ),
                false => "shown whole in Recent talk below".into(),
            };
            (
                format!(
                    "Last reply that ended a turn: {id}#{} ({}; {shown})\n",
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
        }
    };
    let mid_reply_json = mid_turn_idx.and_then(|mi| p.entries.get(mi)).map_or(
        Value::Null,
        |e| json!({"ref": format!("{id}#{}", e.at), "ts": e.ts}),
    );

    let last_reply_json = last_reply(0).1;
    let build_sec_a = |newest_in_talk: bool, mid_in_talk: bool, reply_cap: usize| -> String {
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
        s += &last_reply(reply_cap).0;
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
    let (running_block, running_json) = state::render_running(spec, f, &p, to.is_some());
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
        + build_sec_a(true, true, talk::LAST_REPLY_CAP).len()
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
    let draw = |(s_cap, t_cap, w_cap, r_cap): (usize, usize, usize, usize), reply_cap: usize| {
        let tr = talk::render_recent_talk(
            spec,
            &p,
            &talk::TalkArgs {
                last_reply_idx: last_turn_reply_idx,
                newest_at,
                pin_newest_at,
                mid_turn_idx,
                dec_whole_ats: &dec_whole_ats,
                budget_bytes: t_cap,
                worker_cap: w_cap,
                reply_cap,
            },
        );
        let (res_block, res_json, res_omitted_json) =
            results::render(spec, &p, &tr.shown_ats, r_cap);
        let sec_a = build_sec_a(tr.newest_in_talk, tr.mid_in_talk, reply_cap);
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
        (full, res_json, res_omitted_json, steps_json, earlier_json)
    };
    // What a long last reply adds to a start takes nothing from its steps and talk.
    let long = last_turn_reply_idx.map_or(0, |i| p.entries[i].text.len().saturating_sub(6_000));
    let room = page_bytes + if to.is_some() { long } else { 0 };
    let mut first = None;
    let mut chosen = None;
    for &budget in &try_budgets {
        let made = draw(budget, talk::LAST_REPLY_CAP);
        if made.0.len() <= room {
            chosen = Some(made);
            break;
        }
        first.get_or_insert(made);
    }
    let mut made = chosen.or(first).unwrap();
    // One that fits at no size is paged as it is: its later pages have room for all of it.
    if let Some((_, fits)) = to
        && !fits(&made.0)
        && let Some(small) = (TIGHT.into_iter().map(|(b, cap)| draw(b, cap))).find(|m| fits(&m.0))
    {
        made = small;
    }
    let (full, res_json, res_omitted_json, steps_json, earlier_json) = made;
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

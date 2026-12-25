//! A review's words: the counts its messages say, and the line its worker's result carries.

use super::{Link, is_fix, result, same_turn};
use brigadier_core::{self as core, fold::Fold};
use brigadier_frames::log;
use serde_json::Value;
use std::path::Path;

pub(super) use brigadier_core::fold::plan::count;

pub(super) fn cut(mut s: String, most: usize) -> String {
    if s.len() > most {
        let mut at = most;
        while !s.is_char_boundary(at) {
            at -= 1;
        }
        s.truncate(at);
        s += "\n[cut]";
    }
    s
}

/// An active review's phase, and minutes in it since `state_at`; None once it's over.
fn phase(r: &Value) -> Option<(&'static str, u64)> {
    let word = match r["state"].as_str()? {
        "glancing" => "Glancing",
        "running" | "sending" => "Reviewing",
        "sent" => "Fixing",
        _ => return None,
    };
    let at = r["state_at"].as_u64().unwrap_or(0);
    Some((
        word,
        log::now_ms().saturating_sub(at) / 60_000 * u64::from(at > 0),
    ))
}

/// A worker's review while it runs or its fix pass does, its row's one line in place of its own
/// [D48, D60, D63]: "Reviewing · Opus 5.5 High · 4 min", its phase, reviewer, effort and time in
/// it. None otherwise: the result is on its page [D64].
pub(crate) fn live(data: &Path, r: &Value) -> Option<String> {
    let (word, mins) = phase(r)?;
    let by = (r["by"].as_str()).and_then(|by| super::link(data, by));
    let effort = (by.as_ref()).and_then(|x| x.ran["effort"].as_str().map(crate::routing::level));
    let by = by.map(|x| super::deliver::name(&x));
    let who = [by, effort]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join(" ");
    let who = (!who.is_empty() && word == "Reviewing").then(|| format!(" · {who}"));
    let mins = (mins > 0).then(|| format!(" · {mins} min"));
    Some(format!(
        "{word}{}{}",
        who.unwrap_or_default(),
        mins.unwrap_or_default()
    ))
}

/// The same for its lead: "in review by w12, reviewing for 4 min · Opus 5.5 · 0 compactions ·
/// `brigadier read w12`".
pub(crate) fn now(data: &Path, r: &Value) -> Option<String> {
    let (word, mins) = phase(r)?;
    let at = format!("{} for {mins} min", word.to_lowercase());
    let Some(by) = r["by"].as_str().filter(|b| !b.is_empty()) else {
        return Some(format!("in review, {at}"));
    };
    let model = super::link(data, by).map(|x| format!(" · {}", super::deliver::name(&x)));
    let f = core::fold(&core::session_dir(data, by), true).map(|f| f.fold.compactions);
    let n = f.map_or(String::new(), |n| {
        format!(" · {n} compaction{}", if n == 1 { "" } else { "s" })
    });
    Some(format!(
        "in review by {by}, {at}{}{n} · `brigadier read {by}`",
        model.unwrap_or_default()
    ))
}

/// How a turn ended, in the reviewer's or fix turn's words.
pub(super) fn word(how: &str) -> &'static str {
    match how {
        "stopped" => "was stopped",
        "limit" => "stopped at a usage limit",
        "refused" => "was refused by its provider",
        "context" => "ran out of context",
        _ => "failed",
    }
}

/// Findings dropped unread, their quoted line not in the reviewed code [D13]: "; 1 dropped: …".
pub(super) fn dropped(n: u64) -> String {
    match n {
        0 => String::new(),
        1 => "; 1 dropped: its quoted line isn't in the code".into(),
        n => format!("; {n} dropped: their quoted lines aren't in the code"),
    }
}

/// A review's one status line, on its worker's row and in its result to the lead: its verdict, the
/// count and how the author answered, its time and cost where known, and where its findings are.
/// "Reviewed by ‹model› because it changes `package.json` (‹id›): 4 findings, 3 fixed, 1 rejected
/// · 3.2 min · 41k in, 6k out tokens · $0.41 · findings: `brigadier read ‹id›`" [D46].
pub(super) fn status(r: &Value, fixed: Option<u64>, rejected: Option<u64>) -> String {
    let mut r = r.clone();
    let by = r["by"].as_str().unwrap_or("").to_string();
    let model = r["model"].as_str().unwrap_or("another model").to_string();
    let why = r["why"]
        .as_str()
        .map_or(String::new(), |w| format!(" because {w}"));
    let spent = spent(&r["spent"]);
    let dropped = dropped(r["dropped"].as_u64().unwrap_or(0));
    if r["verdict"] == "nothing" {
        let range = r["range"].as_str().filter(|x| !x.is_empty());
        let range = range.map_or(String::new(), |x| format!(" in {x}"));
        let checks = r["checks"].as_str().unwrap_or("none");
        return format!(
            "Reviewed by {model}{why} ({by}): no findings{range}; checks: {checks}{dropped}{spent}"
        );
    }
    r["model"] = format!("{model}{why} ({by})").into();
    let line = brigadier_core::fold::plan::reviewed("Reviewed by", &r, fixed, rejected);
    let note = if fixed.is_some() || rejected.is_some() {
        " (author-reported, not re-checked)"
    } else {
        ""
    };
    format!("{line}{note}{dropped}{spent} · findings: `brigadier read {by}`")
}

/// " · 3.2 min · 41k in, 6k out tokens · $0.41", each part only where it was measured or reported.
pub(super) fn spent(s: &Value) -> String {
    let k = |n: u64| match n {
        n if n >= 10_000 => format!("{}k", n / 1000),
        n if n >= 1000 => format!("{:.1}k", n as f64 / 1000.0),
        n => n.to_string(),
    };
    let mut out = String::new();
    if let Some(ms) = s["ms"].as_u64() {
        out += &format!(" · {:.1} min", ms as f64 / 60_000.0);
    }
    let (i, o) = (
        s["tokens"]["input_tokens"].as_u64(),
        s["tokens"]["output_tokens"].as_u64(),
    );
    match (i, o) {
        (Some(i), Some(o)) => out += &format!(" · {} in, {} out tokens", k(i), k(o)),
        (Some(n), None) | (None, Some(n)) => out += &format!(" · {} tokens", k(n)),
        _ => {}
    }
    if let Some(c) = s["cost_usd"].as_f64() {
        out += &format!(" · ${c:.2}");
    }
    out
}

/// The findings its author rejected in earlier reviews, with its reasons: not raised again unless
/// the code they concern changed.
pub(super) fn rejected(list: &Value) -> String {
    let lines: Vec<String> = (list.as_array().into_iter().flatten())
        .map(|f| {
            format!(
                "- {}:{} — {}: {}",
                f["path"].as_str().unwrap_or(""),
                f["line"],
                f["title"].as_str().unwrap_or(""),
                f["reason"]
                    .as_str()
                    .filter(|r| !r.is_empty())
                    .unwrap_or("no reason given")
            )
        })
        .collect();
    match lines.is_empty() {
        true => String::new(),
        false => format!(
            "\n\nIts author rejected these findings of earlier reviews, or kept their code on purpose, for the reasons given; don't raise them again unless the code they concern changed since:\n{}",
            cut(lines.join("\n"), 4 << 10)
        ),
    }
}

/// Loads a saved thread checkpoint read-only when present, avoiding a full log replay.
fn saved_thread(dir: &Path) -> Option<core::thread::Thread> {
    dir.join("thread/state.json")
        .exists()
        .then(|| crate::answers::read(dir).ok())
        .flatten()
}

/// True when `f` has no turn, output, or end after `until`, so the saved thread matches a replay
/// capped at `until`.
fn within(f: &Fold, until: u64) -> bool {
    until == u64::MAX
        || (f.turn.is_none()
            && f.finished <= until
            && f.last_out <= until
            && (f.last.as_ref().and_then(|l| l["ts"].as_u64())).is_none_or(|ts| ts <= until)
            && (f.ends.values().flatten()).all(|e| e.at <= until && e.began <= until))
}

fn thread_until(dir: &Path, until: u64) -> core::thread::Thread {
    let mut thread = core::thread::Thread::default();
    let _ = core::rewind::read_active(dir, |i| {
        if i["ts"].as_u64().is_none_or(|ts| ts <= until) {
            thread.push(i);
        }
    });
    thread
}

/// A turn's own last message, by the turn's stable id: its own rows, a wake's or a rebirth's
/// carry-on of it included, over the whole thread [D88, D118].
pub(crate) fn last_of_turn(data: &Path, id: &str, turn: &str) -> Option<String> {
    last_by(data, id, turn, u64::MAX)
}

/// The same, as it was at `until` (ms).
pub(crate) fn last_by(data: &Path, id: &str, turn: &str, until: u64) -> Option<String> {
    let dir = core::session_dir(data, id);
    if let Some(thread) = saved_thread(&dir).filter(|t| within(t.status_fold(), until)) {
        let got = thread.last_said(turn);
        if !thread.items.broken() {
            return got;
        }
    }
    thread_until(&dir, until).last_said(turn)
}

fn collect_said(thread: &core::thread::Thread, turns: &[String]) -> Option<String> {
    let mut seen = std::collections::BTreeSet::new();
    for turn in turns {
        let Some(at) = thread.starts.iter().position(|s| s.0 == turn.as_str()) else {
            continue;
        };
        let (_, block, from, _) = &thread.starts[at];
        let next = thread.starts[at + 1..].iter().find(|s| !s.3);
        let to = next.map_or(thread.items.len(), |s| s.2);
        thread.items.warm(*from..to);
        for idx in *from..to {
            let i = &thread.items[idx];
            if i["kind"] == "message"
                && i["role"] == "assistant"
                && core::thread::in_block(i, block)
            {
                seen.insert(idx);
            }
        }
    }
    let said: Vec<&str> = seen
        .into_iter()
        .filter_map(|idx| thread.items[idx]["text"].as_str())
        .collect();
    (!said.is_empty()).then(|| said.join("\n"))
}

/// All `id` said across `turns` (a fix turn and its carry-ons), oldest first [D76].
pub(crate) fn said_in(data: &Path, id: &str, turns: &[String]) -> Option<String> {
    let dir = core::session_dir(data, id);
    if let Some(thread) = saved_thread(&dir) {
        let got = collect_said(&thread, turns);
        if !thread.items.broken() {
            return got;
        }
    }
    collect_said(&thread_until(&dir, u64::MAX), turns)
}

/// The job turn a review held, when `turn` is its fix turn (or a carry-on of it) and the review is done.
pub(in crate::workers) fn held<'a>(l: &'a Link, turn: &str, f: &Fold) -> Option<&'a str> {
    let r = &l.review;
    (r["turn"].as_str()).filter(|_| is_fix(r, f, turn) && r["state"] == "done")
}

/// What a reviewed worker's result says of its review, onto `text`: its one status line, the full
/// findings left in the review's record. After a fix turn, the last message its result carries is
/// the one of the turn its review held, which no result carried yet, then the fix turn's own; a
/// result written since that job ended said newer words, so the job's are left out.
pub(in crate::workers) fn said(
    data: &Path,
    l: &Link,
    wid: &str,
    turn: &str,
    f: &Fold,
    text: &mut String,
) -> Option<String> {
    let r = &l.review;
    // Only the result of the job it decided, or of its fix turn (carried too): never a later job's.
    let line = (r["line"].as_str())
        .filter(|_| same_turn(f, r["turn"].as_str(), turn) || is_fix(r, f, turn))?;
    // The early review's before it, when what came after was reviewed too [D48].
    if let Some(e) = r["earlier"].as_str() {
        *text += &format!("{e}.\n");
    }
    *text += &format!("{line}.\n");
    let job = held(l, turn, f)?;
    let end = f.end(job).map_or(0, |e| e.at);
    // Asks and UI-only notes aren't results: never a sign the job's was replaced.
    let stale = (result::all(data, &l.parent).iter()).any(|(_, x)| {
        x.wid == wid
            && x.state != "noted"
            && x.how != "asks"
            && x.turn != job
            && x.turn != turn
            && x.at > end
    });
    let dir = core::session_dir(data, wid);
    let pair = |t: &core::thread::Thread| {
        (
            (!stale).then(|| t.last_said(job)).flatten(),
            t.last_said(turn),
        )
    };
    let (job, fix) = match saved_thread(&dir) {
        Some(t) => {
            let got = pair(&t);
            if !t.items.broken() {
                got
            } else {
                pair(&thread_until(&dir, u64::MAX))
            }
        }
        None => pair(&thread_until(&dir, u64::MAX)),
    };
    match (job, fix) {
        (Some(job), Some(fix)) => Some(format!("{job}\n\nAfter its review's fix turn:\n{fix}")),
        (job, fix) => job.or(fix),
    }
}

//! The note after a compaction, for any agent: what was decided, newest first, where the agent was,
//! the state now, and the commands that read the rest. Short enough that every CLI's hook output
//! takes it whole.

use super::super::text::{clock, head_lines, tail_lines};
use super::super::{Past, board, estimate, note, open, pointers, records, room, skills, state};
use super::blocks::{clean, peer_body, receipt, words};
use super::fact::{FactOpen, report};
use super::live::{checks, shares};
use super::rules::ruling;
use super::waiting;
use crate::archive::Entry;
use crate::{Spec, fold::Fold};
use serde_json::Value;

/// The note's most, in characters, and the least it's cut to for a small window.
const MOST: usize = 9_000;
const LEAST: usize = 4_000;
/// What the state now keeps when decisions would fill the note, and what the line saying what's
/// left out may take.
const STATE: usize = 2_000;
const LEFT_OUT: usize = 400;
/// What the newest messages share, and the user's opening goal gets, however much came since.
const NEWEST: usize = 800;
const GOAL: usize = 400;
/// The most Overnight's line may take: what the user said yes to has no limit of its own.
const NIGHT: usize = 1_000;
/// How many of the newest checks and worker reports get a line each.
const RECENT: usize = 3;
/// The most one decision may take, and what a long one is cut to before the oldest are left out.
const LONG: usize = 1_000;
const SHORT: usize = 240;
const MID_TURN: &str = "This compaction came in the middle of your turn, and the turn goes on: carry on from where you were. Step outputs, files and images you read before it are no longer in context: read again what you need before you use or describe it. Keep every promise you made in this turn.\n";

/// A text's length as the CLIs count it.
fn len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// `s` on one line, within `max` characters: a long one by its start and its end.
pub(super) fn cut(s: &str, max: usize) -> String {
    let s = clean(s);
    let n = s.chars().count();
    if n <= max {
        return s;
    }
    let end: String = s.chars().skip(n - max / 3).collect();
    let end = end.split_once(' ').map_or(end.as_str(), |(_, e)| e);
    format!("{} {end}", state::short(&s, max - max / 3 - 2))
}

/// What was decided or asked: kept lines first in line for the room, then card answers, then the
/// rules and corrections in messages with all of a lead's to its worker, then the other messages.
struct Said {
    rank: usize,
    ts: u64,
    /// Its reference; empty for a kept line.
    at: String,
    /// Whether `--user` reads it.
    user: bool,
    label: String,
    asked: String,
    text: String,
    /// What it always gets, as one of the newest messages or the opening goal.
    sure: Option<usize>,
}

impl Said {
    fn line(&self, end: u64, max: usize) -> String {
        let when = match self.ts {
            0 => String::new(),
            ts => format!(", {}", clock(ts, end)),
        };
        let asked = match self.asked.is_empty() {
            true => String::new(),
            false => format!("you asked \"{}\": ", cut(&self.asked, max / 2)),
        };
        format!("- [{}{when}] {asked}{}\n", self.label, cut(&self.text, max))
    }
}

/// Every decision, newest first, but the message that `brought` the brief; `last`, the newest
/// messages, always get their room, as does the user's first when no brief says the goal.
fn said(
    spec: &Spec,
    p: &Past,
    lead: Option<&str>,
    brought: Option<&Entry>,
    last: &[&Entry],
) -> Vec<Said> {
    // An Overnight decision may be logged late: its time is that of what it was made after.
    let made = |ord: &(u8, u64)| {
        let before = p.entries.iter().rfind(|e| records::key(&e.at) <= *ord);
        before.map_or(0, |e| e.ts)
    };
    let kept = (crate::keeps::list(&spec.dir).into_iter().enumerate()).map(|(k, l)| Said {
        rank: 0,
        ts: l.ts,
        at: String::new(),
        user: false,
        label: format!("kept {}", k + 1),
        asked: String::new(),
        text: l.text,
        sure: None,
    });
    let answers = p.answers.iter().map(|(at, text, by, ord)| Said {
        rank: 1,
        ts: p.answered.get(at).copied().unwrap_or_else(|| made(ord)),
        at: at.clone(),
        user: by.is_empty(),
        label: match by.as_str() {
            "" => format!("#{at} the user's answer"),
            by => format!("#{at} answer from {}", note::by(by)),
        },
        asked: cut(p.asked.get(at).map_or("", |a| a), LONG),
        text: cut(text, LONG),
        sure: None,
    });
    let goal = (p.entries.iter()).find(|e| lead.is_none() && by_user(e));
    let messages = (p.entries.iter())
        .filter(|e| by_user(e) || from_lead(e, lead))
        .filter(|e| brought.is_none_or(|b| b.at != e.at))
        .map(|e| {
            let text = body(spec, e);
            let user = e.from == "user";
            let who = match (user, goal.is_some_and(|g| g.at == e.at)) {
                (true, true) => "user, their opening goal",
                (true, _) => "user",
                _ => "your lead",
            };
            let sure = match last.iter().any(|l| l.at == e.at) {
                true => Some(NEWEST / last.len()),
                false => goal.filter(|g| g.at == e.at).map(|_| GOAL),
            };
            Said {
                rank: if !user || ruling(&text) { 2 } else { 3 },
                ts: e.ts,
                at: e.at.clone(),
                user,
                label: format!("#{} {who}", e.at),
                asked: String::new(),
                text: cut(&text, LONG),
                sure,
            }
        });
    let mut all: Vec<Said> = kept.chain(answers).chain(messages).collect();
    // Stable, so of two with one time the later comes first.
    all.reverse();
    all.sort_by_key(|s| std::cmp::Reverse(s.ts));
    all
}

/// A message the user wrote, not a `!` command they ran.
fn by_user(e: &Entry) -> bool {
    e.from == "user" && e.who.is_empty()
}

pub(super) fn from_lead(e: &Entry, lead: Option<&str>) -> bool {
    e.from == "peer" && lead == Some(e.who.as_str())
}

/// A message's own words, what it pasted among them, or its files' names when it's only files.
pub(super) fn body(spec: &Spec, e: &Entry) -> String {
    let text = peer_body("", &words(&spec.dir, e));
    match text.is_empty() {
        true => format!("(only files: {})", e.sent.join(", ")),
        false => text,
    }
}

/// `all` within `max` characters: each rank's newest, long ones cut before any is left out, and
/// one line saying how many were and what reads them.
fn decided(id: &str, all: &[Said], end: u64, max: usize) -> String {
    let size = |i: usize, most: usize| len(&all[i].line(end, most));
    let mut most: Vec<Option<usize>> = all.iter().map(|s| s.sure).collect();
    let sure = |most: &[Option<usize>]| -> usize {
        (0..all.len()).filter_map(|i| Some(size(i, most[i]?))).sum()
    };
    // Those sure of their room share what there is when it's short.
    let room = max.saturating_sub(LEFT_OUT);
    if sure(&most) > room {
        let each = room / most.iter().flatten().count().max(1);
        let each = each.saturating_sub(60).max(80);
        (most.iter_mut().flatten()).for_each(|m| *m = each.min(*m));
    }
    let mut left = room.saturating_sub(sure(&most));
    for rank in 0..4 {
        let mine: Vec<usize> = (0..all.len())
            .filter(|&i| all[i].rank == rank && all[i].sure.is_none())
            .collect();
        // The ranks after it keep up to a third.
        let after = (0..all.len()).filter(|&i| all[i].rank > rank && all[i].sure.is_none());
        let after: usize = after.map(|i| size(i, LONG)).sum();
        let room = left - after.min(left / 3);
        let mut used = 0;
        let fits = mine.iter().take_while(|&&i| {
            used += size(i, SHORT);
            used <= room
        });
        let fits = fits.count();
        let total = |most: usize| mine[..fits].iter().map(|&i| size(i, most)).sum();
        let Some(longest) = super::fit_ceiling(SHORT, LONG, room, total) else {
            continue;
        };
        left -= total(longest);
        mine[..fits].iter().for_each(|&i| most[i] = Some(longest));
    }
    let mut out: String = (all.iter().zip(&most))
        .filter_map(|(s, most)| Some(s.line(end, (*most)?)))
        .collect();
    let gone: Vec<&Said> = (all.iter().zip(&most))
        .filter_map(|(s, most)| most.is_none().then_some(s))
        .collect();
    let mut parts = vec![];
    let kept = gone.iter().filter(|s| s.at.is_empty()).count();
    if kept > 0 {
        parts.push(format!(
            "{kept} of the kept lines, `brigadier keep --json` lists all"
        ));
    }
    for (user, what, flag) in [
        (true, "of the user's messages and answers", " --user"),
        (false, "of the messages and answers from others", ""),
    ] {
        let mut of: Vec<&str> = (gone.iter())
            .filter(|s| !s.at.is_empty() && s.user == user)
            .map(|s| s.at.as_str())
            .collect();
        of.sort_by_key(|at| records::key(at));
        if let (Some(a), Some(b)) = (of.first(), of.last()) {
            let n = of.len();
            parts.push(format!(
                "{n} {what}, `brigadier read {id}#{a} --to {b}{flag}`"
            ));
        }
    }
    if !parts.is_empty() {
        out += &format!("(Left out for length: {}.)\n", parts.join("; "));
    }
    out
}

/// The newest messages, where the turn stood, the last thing another session said since, and the
/// newest worker reports and checks, but nothing from those in `waiting`.
fn here(
    spec: &Spec,
    f: &Fold,
    p: &Past,
    last: &[&Entry],
    lead: Option<&str>,
    waiting: &[(String, String)],
) -> String {
    let mut out = String::from("\n## Where you were\n");
    for e in last {
        let who = match e.from {
            "user" => "The user's",
            _ => "Your lead's",
        };
        let answered = match state::answered(p, &e.at) {
            Some(at) => format!("you answered it in #{at}"),
            None => "no finished turn has answered it yet".into(),
        };
        let folder = crate::message::sent(&spec.dir);
        let files = match e.sent.is_empty() {
            true => String::new(),
            false => format!(
                " [files in {}: {}]",
                folder.display(),
                cut(&e.sent.join(", "), 300)
            ),
        };
        out += &format!(
            "- {who} last message is #{} above; {answered}{files}\n",
            e.at
        );
    }
    let after = last.iter().map(|e| records::key(&e.at)).max();
    let since = (p.entries.iter())
        .rfind(|e| e.from == "peer" && !from_lead(e, lead) && !waiting.iter().any(|w| w.0 == e.who))
        .filter(|e| after.is_none_or(|l| records::key(&e.at) > l));
    if let Some(e) = since {
        out += &format!(
            "- From session {} since then, the newest (#{}, {}): {}\n",
            e.who,
            e.at,
            clock(e.ts, p.end),
            cut(&body(spec, e), 300)
        );
    }
    // One message may bring several workers' reports, the oldest first.
    let reports = (p.entries.iter().rev())
        .filter(|e| e.from == "worker" && !waiting.iter().any(|w| w.0 == e.who))
        .flat_map(|e| match report(e) {
            FactOpen::Worker { items, .. } => items.into_iter().rev().map(|i| (e, i)).collect(),
            _ => vec![],
        });
    let reports: Vec<_> = reports.take(RECENT).collect();
    if !reports.is_empty() {
        out += "- The newest worker reports, the newest first:\n";
    }
    for (e, (head, words)) in reports {
        out += &format!(
            "  - #{}, {}: {} {}\n",
            e.at,
            clock(e.ts, p.end),
            cut(&head, 120),
            cut(&words, 160)
        );
    }
    let checks = checks(&spec.id, p);
    if !checks.is_empty() {
        out += "- Your newest checks, the newest first:\n";
    }
    for (cmd, verdict) in checks.iter().rev().take(RECENT) {
        out += &format!("  - `{}`: {verdict}\n", cut(cmd, 100));
    }
    if let Some(e) = p.entries.iter().rfind(|e| e.from == "agent") {
        let at = clock(e.ts, p.end);
        out += &format!(
            "- Your last words (#{}, {at}): {}\n",
            e.at,
            cut(&e.text, 400)
        );
    }
    if f.turn.is_some() {
        let steps = (p.entries.iter())
            .filter(|e| matches!(e.from, "tool" | "error" | "cut" | "stopped" | "led"));
        let steps: Vec<&Entry> = steps.collect();
        let steps = &steps[steps.len().saturating_sub(4)..];
        if !steps.is_empty() {
            out += "- Your last steps, the newest last:\n";
        }
        for e in steps {
            out += &format!("  {}\n", cut(&receipt(spec, e, false), 220));
        }
    }
    out + &waiting::section(waiting)
}

/// The state now, each part apart, for `shares`.
fn now(spec: &Spec, f: &Fold, p: &Past) -> Vec<String> {
    let steps = f.plan.written.as_ref().and_then(Value::as_array);
    let steps = steps.map_or(&[][..], |s| s);
    let open: Vec<&Value> = (steps.iter())
        .filter(|s| s["status"] != "completed")
        .collect();
    let mut todo = format!(
        "\n## Your to-do list: {} of {} open\n",
        open.len(),
        steps.len()
    );
    for s in open {
        let of = |k: &str| s[k].as_str().unwrap_or("");
        todo += &format!("- [{}] {}\n", of("status"), cut(of("text"), 200));
    }
    let stop = match (p.stopped, p.led) {
        (true, _) => "The user pressed Stop on",
        (_, true) => "Your lead stopped",
        _ => "",
    };
    let stop = match stop {
        "" => String::new(),
        who => format!(
            "- {who} a turn of yours since the user's last message. That's no refusal: a step it cut may have run in part or in full.\n"
        ),
    };
    let waiting = board::now(spec, f, None);
    let waiting = waiting.trim_start_matches("\n## You now\n");
    let (work, others, _) = state::work(spec, p, None, false);
    vec![
        format!(
            "\n## The state now ({})\n{waiting}{}{stop}",
            records::when(p.end),
            state::running(spec, f, p)
        ),
        note::workers(spec, f, p).0,
        match steps.is_empty() {
            true => String::new(),
            false => todo,
        },
        match work.is_empty() && others.is_empty() {
            true => String::new(),
            false => format!("\n## The work\n{work}{others}"),
        },
        skills::section(spec, p),
    ]
}

/// What reads the rest.
fn rest(spec: &Spec, p: &Past) -> String {
    let id = spec.id.as_str();
    let mut out = String::from("\n## Read the rest when you need it\n");
    let user = pointers::user(p);
    if let (Some(a), Some(b)) = (user.first(), user.last()) {
        out += &format!(
            "- all the user's messages and card answers, the oldest first, in pages: `brigadier read {id}#{a} --to {b} --user`\n"
        );
    }
    if !open::workers(&spec.dir, &p.entries).is_empty() {
        out += "- where your workers and their reviews stand: `brigadier sessions`; a worker's result: `brigadier read <its id>`\n";
    }
    out + &format!(
        "- the kept lines, whole: `brigadier keep --json`\n- anything said or done here: `brigadier search \"<words>\" --in {id}`\n- the long note, with more of the to-do list, the files changed and the last turns: `brigadier read {id} --note`\n"
    )
}

pub(in super::super) fn recovery(spec: &Spec, f: &Fold, p: &Past) -> String {
    let id = spec.id.as_str();
    let link = note::link(spec).unwrap_or_default();
    let lead = link["parent"].as_str();
    let brief = note::brief(spec);
    // The message that brought the brief, for its reference: said once, in its own part.
    let brought = brief.as_ref().and_then(|b| {
        let first = b.lines().next().unwrap_or("");
        (p.entries.iter()).find(|e| from_lead(e, lead) && e.text.contains(first))
    });
    let newest = |of: &dyn Fn(&Entry) -> bool| p.entries.iter().rfind(|e| of(e));
    let mut last: Vec<&Entry> = [
        newest(&by_user),
        newest(&|e| from_lead(e, lead) && brought.is_none_or(|b| b.at != e.at)),
    ]
    .into_iter()
    .flatten()
    .collect();
    last.sort_by_key(|e| std::cmp::Reverse(records::key(&e.at)));
    let all = said(spec, p, lead, brought, &last);
    let whole: usize = all.iter().map(|s| len(&s.line(p.end, LONG))).sum();

    let mut top = format!(
        "[Brigadier, after this compaction: what was decided in session {id}, where you were, and the state now. `brigadier read {id}#<n> --around 0` opens entry #n alone, and `--raw` in place of `--around 0` writes it whole to a file; \"…\" marks a cut.]\n"
    );
    if f.turn.is_some() {
        top += MID_TURN;
        // Said once a conversation: between turns the next message says them again itself.
        let reads = spec.opts.get("reads").map(String::as_str);
        let note = (spec.opts.get("note")).map(|n| crate::message::notes::lead(n, reads));
        let night = crate::overnight::load(&spec.dir).lead().map(|l| match len(&l) > NIGHT {
            true => format!(
                "{} (\"…\" marks where it's cut: `brigadier search \"overnight ready\" --in {id}` finds all you may do alone; read it before you do any of it.)",
                cut(&l, NIGHT)
            ),
            false => l,
        });
        for line in [note, night] {
            top += &line.map_or(String::new(), |l| format!("{l}\n"));
        }
    }
    top += "\n## Decided, the newest first: a newer line wins over an older one\n";
    let here = here(spec, f, p, &last, lead, &waiting::list(spec, p, lead));
    let (now, rest) = (now(spec, f, p), rest(spec, p));
    let state: usize = now.iter().map(|s| s.len()).sum();
    let draw = |most: usize| {
        let left = most.saturating_sub(len(&top) + len(&here) + len(&rest));
        // The newest messages and the goal go before the state.
        let least = left.min(LEFT_OUT + NEWEST + GOAL);
        let mut room = left.saturating_sub(state.min(STATE)).max(least);
        let brief = brief.as_ref().map_or(String::new(), |b| {
            let at = brought.map_or(String::new(), |e| format!(" (#{})", e.at));
            let head =
                format!("\nYour brief from your lead{at}, the oldest: a line above wins over it\n");
            // What the decisions leave, and two fifths at least.
            let most = (room.saturating_sub(whole + LEFT_OUT)).max(room * 2 / 5);
            format!("{head}{}\n", ends(b, most.saturating_sub(len(&head) + 1)))
        });
        room = room.saturating_sub(len(&brief));
        let mut said = decided(id, &all, p.end, room);
        if said.is_empty() && brief.is_empty() {
            said = "Nothing kept or answered yet.\n".into();
        }
        let state = shares(&now, left.saturating_sub(len(&said) + len(&brief)));
        format!("{top}{said}{brief}{here}{state}{rest}")
    };
    // Never more than half the room a fresh conversation has, so it doesn't fill this one again.
    let room = room::room(spec, f, crate::rebirth::backend(spec, f), None, "") / 2;
    (LEAST..=MOST)
        .rev()
        .step_by(1_000)
        .map(draw)
        .find(|note| estimate::tokens(note) <= room)
        .unwrap_or_else(|| {
            format!("[Brigadier, after this compaction: `brigadier read {id} --note` shows session {id}'s rules, conversation and live state.]")
        })
}

/// A brief's start and end within `max`, whole lines where they fit.
fn ends(text: &str, max: usize) -> String {
    if len(text) <= max {
        return text.into();
    }
    let most = max.saturating_sub(8);
    let start = head_lines(text, most * 2 / 3).trim_end();
    format!("{start}\n…\n{}", tail_lines(text, most / 3))
}

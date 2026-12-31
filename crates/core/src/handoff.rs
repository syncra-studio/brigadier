//! The hand-off a new conversation starts from [D103, D104, D110]: built at once from the records
//! (`skeleton`), capped however long the session ran, with pointers for everything else. A rebirth,
//! a limit switch, a picked agent and a fork all start from it; anything else, the agent reads with
//! `brigadier search` and `brigadier read`, under the references every line here carries.

use crate::archive::{self, Entry};
use crate::{Spec, fold::Fold};
use serde_json::Value;
use std::io;

mod board;
pub mod estimate;
pub mod helper;
mod note;
mod now;
pub(crate) mod open;
mod pointers;
mod records;
mod repos;
mod room;
mod shell;
pub use now::now;
pub use open::{Standing, ended_with_left, settled, workers};
pub use room::remember;
pub mod skeleton;
mod skills;
mod state;
mod step;
mod text;
mod tool_state;
use text::{fill, head, tail};

/// Each section's most, in characters (about four to a token), in reading order [w31].
const WORK: usize = 2_000;
const FILES: usize = 3_000;

/// An answer's reference, text and giver, and where it stands among the records.
type Answer = (String, String, String, (u8, u64));

/// What a session's past holds for its hand-off: its entries, its user's answers, where each of
/// its conversations began, and whether the user stopped a turn since their last message, or
/// its lead did (`led`) [C76].
#[derive(Default)]
struct Past {
    entries: Vec<Entry>,
    /// Where, the text, and who gave it: the user, or Overnight, a reviewer, a parent (O50).
    answers: Vec<Answer>,
    starts: Vec<(String, String)>,
    /// Compactions, in the conversation list only: files touched and renewals count from `starts`.
    compactions: Vec<(String, String)>,
    turns: Vec<records::Turn>,
    stopped: bool,
    led: bool,
    /// The paths its steps named, oldest first: where the other repos it worked in are found.
    named: Vec<String>,
    /// The last to-do list's reference and time, from the log: a cached fold may predate both.
    plan: Option<(String, u64)>,
    /// That list's steps when a fork's source wrote it: the fork's own fold holds none of it.
    before: Option<Value>,
    /// The newest record's time.
    end: u64,
    /// Each answer's time, by its reference.
    answered: std::collections::HashMap<String, u64>,
    /// Each answer's card, its questions with their options, by the answer's reference.
    asked: std::collections::HashMap<String, String>,
    /// Each tool entry's outcome and `tool_done` ref by its index in `entries`.
    outcomes: std::collections::HashMap<usize, (&'static str, String)>,
    /// Each failed step's entry by its error's, both indexes in `entries`.
    failed: std::collections::HashMap<usize, usize>,
    /// The command of the newest step, whose entry may name only the file it changed.
    ran: String,
    /// Its own subagents that haven't ended, by step id: their reference and what each does.
    subs: std::collections::BTreeMap<String, (String, String)>,
    /// What its CLI last said it runs in the background, by id.
    background: Vec<String>,
    /// Steps known to have changed state, by their index in `entries`.
    changed: std::collections::HashSet<usize>,
    /// Test, build, or `brigadier check` steps, by their index in `entries`.
    checked: std::collections::HashSet<usize>,
    /// Steps whose side effect can't be known statically (`python3`, `node`, etc.).
    uncertain: std::collections::HashSet<usize>,
    /// Compact `(label, omitted_part_count)` of the changing part(s) of a shell step.
    step_changed: std::collections::HashMap<usize, (String, usize)>,
    /// Compact `(label, omitted_part_count)` of the unknown-effect part(s) of a shell step.
    step_uncertain: std::collections::HashMap<usize, (String, usize)>,
    /// Steps whose exit code 0 is strictly their own (not masked by pipe/`;`/`||`/`&`).
    own_exit: std::collections::HashSet<usize>,
    /// Check steps whose exit code 0 proves the check passed (`own_exit` and last part is a check).
    check_own_exit: std::collections::HashSet<usize>,
    /// Full normalized command text for `run` steps (for exact failure-solved matching).
    step_cmd: std::collections::HashMap<usize, String>,
    /// Individual check commands run by a check step, in order.
    step_checks: std::collections::HashMap<usize, Vec<String>>,
    /// Last output lines `(tail, was_cut)` of finished tool steps, for non-own-exit checks.
    step_tail: std::collections::HashMap<usize, (String, bool)>,
    /// Factual top-level tool steps in chronological order (for `brigadier now`).
    steps: Vec<now::steps::Step>,
    step_by_id: std::collections::HashMap<String, usize>,
}

fn past(spec: &Spec) -> io::Result<Past> {
    let dir = spec.dir.as_path();
    let mut p = Past::default();
    // Answers as Brigadier gave them, on every agent (Codex logs no answer of its own), kept once
    // the agent has them: written, or acked without an error. cid → (at, text, by, acked).
    let mut given = std::collections::HashMap::<String, (String, String, String, bool)>::new();
    // The messages the next turn takes, unfinished inputs carried from a cut/failed turn, and whether one runs.
    let (mut waiting, mut carried, mut running) = (vec![], vec![], false);
    // Asked to hand over, until the input that carries it on: a turn ended so is no answer.
    let mut asked = false;
    // The agent's process, by pid and backend.
    let mut agent = (None, String::new());
    // Inside a stop (Brigadier's own: a rebirth, a picked model or level, the guard; or the
    // user's): a step it ended may read as refused in its CLI's words; nobody refused it.
    let mut cutting = String::new();
    // A step's entry by its tool id, for its output's pointer once it's done.
    let mut steps = std::collections::HashMap::<String, usize>::new();
    // Every subagent's step id, ended or not: a CLI may end one twice.
    let mut agents = std::collections::HashSet::<String>::new();
    // In a summary turn; a compaction's agent and model, from the newest input with a setup.
    let (mut summary, mut on) = (false, String::new());
    let mut cards = std::collections::HashMap::new();
    let withdrawn = records::withdrawn(dir)?;
    // A fork's past first, under its `i<n>` references, then its own log.
    archive::each(dir, |item, at| {
        let cid = item["cid"].as_str().unwrap_or("");
        if item["kind"] == "input" && withdrawn.cids.contains(cid) {
            return;
        }
        let fresh = &item["switch"];
        cards.extend(archive::card_full(item));
        if item["kind"] == "input" {
            let both =
                [&item["backend"], &item["setup"]["model"]].map(|v| v.as_str().unwrap_or(""));
            let here = both.join(" ").trim().to_string();
            if fresh["fresh"] == true || fresh["why"] == "picked" {
                let why = fresh["why"].as_str().unwrap_or("switch");
                (p.starts).push((at.clone(), format!("after a {why}, on {here}")));
            }
            item["setup"].is_object().then(|| on = here);
        }
        if item["kind"] == "compaction" && item["progress"] == "done" {
            (p.compactions).push((at.clone(), format!("after a compaction, on {on}")));
        }
        let c = &item["control"];
        if item["kind"] == "input" && (c.is_null() || c["kind"] == "interrupt") {
            cutting = c["by"].as_str().unwrap_or("").into();
            if c.is_null() && item["origin"] == "user" {
                (p.stopped, p.led) = (false, false);
            }
        }
        if item["kind"] == "stopped" && matches!(item["by"].as_str(), Some("user" | "lead")) {
            cutting = item["by"].as_str().unwrap_or("").into();
        }
        p.stopped |= cutting == "user";
        p.led |= cutting == "lead";
        // An old log's summary turn, the conversation's own before its renewal, is no record but
        // its Stop.
        if item["kind"] == "input" && c.is_null() {
            summary = item["origin"] == "summary";
        }
        // An Overnight decision is noted whenever its night settles, inside a summary turn too.
        if let Some(d) = records::decided(item, &at) {
            p.answers.push(d);
        }
        p.named.extend(repos::named(item));
        let ts = item["ts"].as_u64().unwrap_or(0);
        if item["kind"] == "plan" {
            p.plan = Some((at.clone(), ts));
            p.before = at.starts_with('i').then(|| item["steps"].clone());
        }
        p.end = p.end.max(ts);
        if summary {
            return;
        }
        records::carry_input(item, &mut waiting, &mut carried);
        if item["kind"] == "input" && c.is_null() {
            let ask = (item["cid"].as_str()).is_some_and(|c| c.starts_with(crate::rebirth::ASK));
            asked = ask || asked && item["steer"] == true;
        }
        // Refused unread: the turn ended on its own.
        if item["kind"] == "reply" && item["error"].is_string() {
            let id = item["id"].as_str().unwrap_or("");
            asked &= !id.starts_with(crate::rebirth::ASK);
        }
        // A fork's past ran in the session it came from.
        let own = !at.starts_with('i');
        let cid = |k: &str| item[k].as_str().unwrap_or("").to_string();
        match item["kind"].as_str() {
            Some("input") if c["kind"] == "answer" => {
                if let Some(text) = archive::answer(item) {
                    let by = c["by"].as_str().unwrap_or("").to_string();
                    given.insert(cid("cid"), (at.clone(), text, by, item["ack"] == true));
                    p.answered.insert(at.clone(), ts);
                    let card = cards.get(c["request"].as_str().unwrap_or("")).cloned();
                    p.asked.insert(at.clone(), card.unwrap_or_default());
                    records::took(&mut p.turns, &mut waiting, running, &at);
                }
            }
            Some("delivered") if given.get(&cid("cid")).is_some_and(|g| !g.3) => {
                let (at, text, by, _) = given.remove(&cid("cid")).unwrap_or_default();
                p.answers.push((at.clone(), text, by, records::key(&at)));
            }
            Some("reply") if item["error"].is_null() && given.contains_key(&cid("id")) => {
                let (at, text, by, _) = given.remove(&cid("id")).unwrap_or_default();
                p.answers.push((at.clone(), text, by, records::key(&at)));
            }
            Some("turn_start") => records::begin(&mut p.turns, &mut waiting, &mut running),
            // A CLI that says it once for several messages (Claude's init): a step starts the next.
            Some("tool") => {
                records::begin(&mut p.turns, &mut waiting, &mut running);
                records::on_turn_event(&mut p.turns, "tool", item["parent"].is_null());
            }
            Some("unanswered") => records::on_turn_event(&mut p.turns, "unanswered", true),
            // A turn a stop cut is the carry-on's to answer; the user's Stop or Pause stopped it.
            Some("turn_end") if running || !waiting.is_empty() => {
                records::begin(&mut p.turns, &mut waiting, &mut running);
                let (how, by) = match cutting.as_str() {
                    "user" | "pause" | "lead" => ("stopped", cutting.as_str()),
                    "" if item["ok"] == false => ("failed", ""),
                    "" if !asked => ("done", ""),
                    "" => ("cut", "handoff"),
                    _ => ("cut", cutting.as_str()),
                };
                records::end(&mut p.turns, &mut running, how, by, &mut carried, p.entries.len());
                asked = false;
            }
            Some("spawned") => {
                agent = (item["pid"].as_i64(), cid("backend"));
                p.subs.clear();
                p.background.clear();
            }
            Some("pending") if own => {
                let ids = item["ids"].as_array().into_iter().flatten();
                p.background = ids.filter_map(|i| i.as_str().map(Into::into)).collect();
            }
            // The turn that lost them is behind it: its own agent went on without them.
            Some("input")
                if c.is_null()
                    && fresh["fresh"] != true
                    && !running
                    && p.turns.last().is_some_and(|t| t.end != "done") =>
            {
                p.subs.clear()
            }
            // One its CLI never ended: what else ends a turn in the fold ends it here.
            _ if let Some((how, by)) = records::ended(item, &agent).filter(|_| running) => {
                records::end(&mut p.turns, &mut running, how, &by, &mut carried, p.entries.len())
            }
            // A step's output stays in the log: the hand-off gives its size, end and reference,
            // the step's own reference that `tool_done` frame, which opens the output whole.
            Some("tool_done") => {
                p.subs.remove(&cid("id"));
                now::steps::record_done(&mut p.steps, &p.step_by_id, item, &at, &cutting);
                let idx = (item["id"].as_str()).and_then(|id| steps.get(id).copied());
                let how = match item["ok"] == false {
                    true => records::tool_fail(&cutting),
                    false => "done",
                };
                if let Some(i) = idx {
                    p.outcomes.insert(i, (how, at.clone()));
                }
                let o = item["output"].as_str().unwrap_or("").trim_end();
                if let Some(i) = idx
                    && how == "done"
                    && !o.is_empty()
                {
                    p.step_tail.insert(i, records::output_tail(o));
                }
                let step = (how == "done" && !o.is_empty())
                    .then_some(idx)
                    .flatten()
                    .and_then(|i| p.entries.get_mut(i));
                if let Some(e) = step.filter(|e| e.from == "tool") {
                    e.at = at.clone();
                    e.out = match agents.contains(&cid("id")) {
                        true => records::answer(o),
                        false => records::tool_out(&spec.id, &at, o),
                    };
                }
            }
            _ => {}
        }
        let before = p.entries.len();
        // Answers come only by the delivered path above [D55].
        let entry = archive::entry(item, at.clone()).filter(|e| !e.answer);
        match entry.as_ref().map(|e| e.from) {
            Some("user" | "worker" | "peer") => {
                records::took(&mut p.turns, &mut waiting, running, &at)
            }
            // The entry itself: texts of one output chunk share a frame; ignore silent NO_REPLY.
            Some("agent") => records::on_agent(
                &mut p.turns,
                &mut waiting,
                &mut running,
                entry.as_ref(),
                item,
                &at,
                before,
            ),
            _ => {}
        }
        let id = item["id"].as_str().filter(|i| !i.is_empty());
        let merge = id
            .filter(|_| matches!(item["kind"].as_str(), Some("tool" | "tool_done")))
            .and_then(|id| steps.get(id).copied());
        if item["kind"] == "tool" {
            if item["parent"].is_null() {
                now::steps::record_step(&mut p.steps, &mut p.step_by_id, before, item, &at);
            }
            if item["step"] == "agent"
                && item["parent"].is_null()
                && agents.insert(cid("id"))
                && own
            {
                let what = [cid("description"), cid("input")];
                let what = what.into_iter().find(|w| !w.trim().is_empty());
                p.subs.insert(cid("id"), (at, what.unwrap_or_default()));
            }
            if entry.is_some() {
                let idx = merge.unwrap_or(before);
                let c = shell::classify(item);
                let raw_cmd = item["command"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .or_else(|| item["input"].as_str())
                    .unwrap_or("");
                if tool_state::own_exit(item) {
                    p.own_exit.insert(idx);
                }
                if c.effect == shell::Effect::Check {
                    if tool_state::check_own_exit(raw_cmd) {
                        p.check_own_exit.insert(idx);
                    }
                    let list = shell::extract_checks(raw_cmd);
                    if !list.is_empty() {
                        p.step_checks.insert(idx, list);
                    }
                }
                if item["step"] == "run" && !raw_cmd.is_empty() {
                    let norm = raw_cmd.split_whitespace().collect::<Vec<_>>().join(" ");
                    p.step_cmd.insert(idx, norm);
                }
                if let Some(s) = c.changed {
                    p.step_changed.insert(idx, s);
                }
                if let Some(s) = c.uncertain {
                    p.step_uncertain.insert(idx, s);
                    if c.effect != shell::Effect::Check {
                        p.uncertain.insert(idx);
                    }
                }
                match c.effect {
                    shell::Effect::Changed => {
                        p.changed.insert(idx);
                    }
                    shell::Effect::Check => {
                        p.checked.insert(idx);
                    }
                    shell::Effect::Uncertain => {
                        p.uncertain.insert(idx);
                    }
                    shell::Effect::Look => {}
                }
            }
        }
        if let (Some(idx), Some(e)) = (merge, entry.as_ref().filter(|e| e.from == "tool")) {
            let prev = &mut p.entries[idx];
            if item["kind"] == "tool" {
                // Once done, its reference stays the `tool_done` frame, which opens its output.
                if prev.out.is_empty() {
                    prev.at = e.at.clone();
                }
                if !e.who.is_empty() {
                    prev.who = e.who.clone();
                }
                if !e.text.is_empty() {
                    prev.text = e.text.clone();
                }
            }
            for f in &e.files {
                if !prev.files.contains(f) {
                    prev.files.push(f.clone());
                }
            }
            return;
        }
        p.entries.extend(entry.map(|mut e| {
            if e.from == "error" && item["kind"] == "tool_done" {
                e.from = records::tool_fail(&cutting);
            }
            e
        }));
        if let Some(step) = merge.filter(|_| p.entries.len() > before) {
            p.failed.insert(before, step);
        }
        if let Some(id) = id.filter(|_| item["kind"] == "tool" && p.entries.len() > before) {
            steps.insert(id.to_string(), before);
            p.ran = item["command"].as_str().unwrap_or("").into();
        }
    })?;
    if let Some(first) = p.entries.first().filter(|e| e.at.starts_with('i')) {
        let start = (first.at.clone(), "before this session was forked".into());
        p.starts.insert(0, start);
    }
    Ok(p)
}

/// The hand-off to the same agent's fresh conversation, nothing sent after it.
pub fn renewal(spec: &Spec, f: &Fold, why: &str, last: &Value, from: &str) -> io::Result<String> {
    build(
        spec,
        f,
        why,
        last,
        from,
        crate::rebirth::backend(spec, f),
        None,
        "",
        false,
    )
}

/// A renewal's step when a message comes after its note.
const FOLLOWS: &str = "The new message follows: take it from here.";

/// The hand-off for session `spec` with fold `f`. `why`: rebirth (the next message follows), cut
/// (its last turn was stopped mid-way for a fresh context, or its window filled), limited,
/// unresumable, picked, switched (picked mid-turn, which it carries on) or forked; `from` names where it came from; `last` is its last turn.
/// `to` is the agent the fresh conversation runs on, `model` the one picked there if any, and
/// `pending` what's sent after the hand-off: together they set its room [§2.6]. `ahead`: pending is
/// a native command that goes as its own input after this one [D210].
#[allow(clippy::too_many_arguments)]
pub fn build(
    spec: &Spec,
    f: &Fold,
    why: &str,
    last: &Value,
    from: &str,
    to: &str,
    model: Option<&str>,
    pending: &str,
    ahead: bool,
) -> io::Result<String> {
    build_parts(spec, f, why, last, from, to, model, pending, ahead).map(|b| b.text)
}

/// Same as `build`, carrying exact section byte offsets so `helper::enhance` never splits on
/// headings quoted inside user messages or briefs.
#[allow(clippy::too_many_arguments)]
pub(crate) fn build_parts(
    spec: &Spec,
    f: &Fold,
    why: &str,
    last: &Value,
    from: &str,
    to: &str,
    model: Option<&str>,
    pending: &str,
    ahead: bool,
) -> io::Result<skeleton::Built> {
    let p = past(spec)?;
    // A fork's to-do list is its source's, as it stood at the answer, till it writes its own.
    let theirs = (p.before.as_ref()).filter(|_| f.plan.written.is_none());
    let forked = theirs.map(|steps| {
        let mut f = f.clone();
        f.plan.wrote(steps);
        f
    });
    let f = forked.as_ref().unwrap_or(f);
    let was =
        crate::fork::record(&spec.dir).and_then(|r| r["cwd"].as_str().map(brigadier_frames::plain));
    let was = was.filter(|w| *w != spec.cwd);
    let room = room::room(spec, f, to, model, pending);
    let hard = room::hard_room(spec, f, to, model, pending);
    let ctx = skeleton::Context {
        why,
        from,
        to,
        model,
        last,
        pending,
        ahead,
        was: was.as_deref(),
    };
    Ok(skeleton::packet(spec, f, &p, &ctx, room, hard))
}

/// Rebuilds Section 1 alone with fully superseded entries (`old_at -> new_at`) replaced by one
/// explicit reference line (used only when ceiling pressure requires reclaiming room).
pub(super) fn section1(
    spec: &Spec,
    superseded: &std::collections::HashMap<String, String>,
    max_tok: Option<usize>,
) -> io::Result<(String, std::collections::HashSet<String>)> {
    let p = past(spec)?;
    Ok(skeleton::section1(spec, &p, superseded, max_tok))
}

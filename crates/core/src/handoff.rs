//! The hand-off a new conversation starts from [D103, D104, D110]: built at once from the records
//! (`skeleton`), capped however long the session ran, with pointers for everything else. A rebirth,
//! a limit switch, a picked agent and a fork all start from it; live state lives in `brigadier now`
//! and anything else is read with `brigadier search` and `brigadier read`.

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
pub use now::now;
pub use open::{Standing, ended_with_left, settled, workers};
pub use room::remember;
pub use skeleton::strip_worker_boilerplate;
pub mod skeleton;
mod skills;
mod state;
mod text;

/// An answer's reference, text and giver, and where it stands among the records.
type Answer = (String, String, String, (u8, u64));

/// What a session's past holds for its starting text and `brigadier now`.
#[derive(Default)]
struct Past {
    entries: Vec<Entry>,
    /// Where, the text, and who gave it: the user, or Overnight, a reviewer, a parent (O50).
    answers: Vec<Answer>,
    starts: Vec<(String, String)>,
    /// Compactions, in the conversation list only: files touched and renewals count from `starts`.
    compactions: Vec<(String, String)>,
    turns: Vec<records::Turn>,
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
    /// Factual top-level tool steps in chronological order (for `brigadier now`).
    steps: Vec<now::steps::Step>,
    step_by_id: std::collections::HashMap<String, usize>,
    /// Worker titles recorded on worker-start notes, by worker id.
    worker_titles: std::collections::HashMap<String, String>,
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
    // Inside a stop (Brigadier's own or the user's/lead's): recorded factually on cut steps/turns.
    let mut cutting = String::new();
    // A step's entry by its tool id, for merging changed file paths cleanly onto its entry.
    let mut steps = std::collections::HashMap::<String, usize>::new();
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
        if item["kind"] == "note"
            && item["event"] == "worker"
            && item["phase"] == "started"
            && let (Some(wid), Some(title)) = (item["id"].as_str(), item["title"].as_str())
            && !wid.is_empty()
            && !title.is_empty()
        {
            p.worker_titles.insert(wid.to_string(), title.to_string());
        }
        let c = &item["control"];
        if item["kind"] == "input" && (c.is_null() || c["kind"] == "interrupt") {
            cutting = c["by"].as_str().unwrap_or("").into();
        }
        if item["kind"] == "stopped" && matches!(item["by"].as_str(), Some("user" | "lead")) {
            cutting = item["by"].as_str().unwrap_or("").into();
        }
        // An old log's summary turn, the conversation's own before its renewal, is no record.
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
            }
            Some("unanswered") => records::on_unanswered(&mut p.turns),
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
                records::end(&mut p.turns, &mut running, how, by, &mut carried);
                asked = false;
            }
            Some("spawned") => {
                agent = (item["pid"].as_i64(), cid("backend"));
            }
            // One its CLI never ended: what else ends a turn in the fold ends it here.
            _ if let Some((how, by)) = records::ended(item, &agent).filter(|_| running) => {
                records::end(&mut p.turns, &mut running, how, &by, &mut carried)
            }
            Some("tool_done") => {
                now::steps::record_done(&mut p.steps, &p.step_by_id, item, &at, &cutting);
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
                before,
            ),
            _ => {}
        }
        let id = item["id"].as_str().filter(|i| !i.is_empty());
        let merge = id
            .filter(|_| matches!(item["kind"].as_str(), Some("tool" | "tool_done")))
            .and_then(|id| steps.get(id).copied());
        if item["kind"] == "tool" && item["parent"].is_null() {
            now::steps::record_step(&mut p.steps, &mut p.step_by_id, before, item, &at);
        }
        if let (Some(idx), Some(e)) = (merge, entry.as_ref().filter(|e| e.from == "tool")) {
            let prev = &mut p.entries[idx];
            for f in &e.files {
                if !prev.files.contains(f) {
                    prev.files.push(f.clone());
                }
            }
            return;
        }
        p.entries.extend(entry);
        if let Some(id) = id.filter(|_| item["kind"] == "tool" && p.entries.len() > before) {
            steps.insert(id.to_string(), before);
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

/// The hand-off for session `spec` with fold `f`. `why`: rebirth (the next message follows), cut
/// (its last turn was stopped mid-way for a fresh context, or its window filled), limited,
/// unresumable, picked, switched (picked mid-turn, which it carries on) or forked; `from` names
/// where it came from. `to` is the agent the fresh conversation runs on, `model` the one picked
/// there if any, and `pending` what's sent after the hand-off: together they set its room [§2.6].
/// `ahead`: pending is a native command that goes as its own input after this one [D210].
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
    _last: &Value,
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

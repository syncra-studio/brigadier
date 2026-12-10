//! The hand-off a new conversation starts from [D103, D104, D110]: built at once from the records
//! and the newest good summary the old conversation wrote, checked [repo-merge D85], capped at
//! 40k however long the session ran, with pointers for everything else, the user's words
//! included (note B, D119; `note`). A rebirth, a limit switch, a picked agent and a fork all
//! start from it; anything else, the agent reads with `brigadier search` and `brigadier read`,
//! under the references every line here carries.

use crate::archive::{self, Entry};
use crate::{Spec, fold::Fold};
use serde_json::Value;
use std::io;

mod board;
pub mod check;
pub mod estimate;
mod note;
pub(crate) mod open;
mod pointers;
mod records;
mod repos;
mod room;
pub use open::{Standing, settled, workers};
pub use room::remember;
pub mod skeleton;
mod skills;
mod state;
mod text;
use text::{fill, head, tail};

/// Each section's most, in characters (about four to a token), in reading order [w31].
const WORK: usize = 2_000;
const PLAN: usize = 2_000;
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
    /// The newest good summary, a summary turn's note or the CLI's own at its compaction: its
    /// reference, the record, and the renewals since it.
    summary: Option<(String, Value, usize)>,
    /// The paths its steps named, oldest first: where the other repos it worked in are found.
    named: Vec<String>,
    /// The user's newest pick of each mockup worker's: worker → letter.
    picks: std::collections::HashMap<String, String>,
    /// The last to-do list's reference and time, from the log: a cached fold may predate both.
    plan: Option<(String, u64)>,
    /// The newest record's time.
    end: u64,
    /// Each answer's time, by its reference.
    answered: std::collections::HashMap<String, u64>,
}

/// `tails`: a step's output also shows its end, not only its size and reference [D485].
fn past(spec: &Spec, tails: bool) -> io::Result<Past> {
    let dir = spec.dir.as_path();
    let mut p = Past::default();
    // Answers as Brigadier gave them, on every agent (Codex logs no answer of its own), kept once
    // the agent has them: written, or acked without an error. cid → (at, text, by, acked).
    let mut given = std::collections::HashMap::<String, (String, String, String, bool)>::new();
    // The messages the next turn takes, and whether one runs.
    let (mut waiting, mut running) = (vec![], false);
    // The agent's process, by pid and backend.
    let mut agent = (None, String::new());
    // Inside a stop (Brigadier's own: a rebirth, a picked model or level, the guard; or the
    // user's): a step it ended may read as refused in its CLI's words; nobody refused it.
    let mut cutting = String::new();
    // A step's entry by its tool id, for its output's pointer once it's done.
    let mut steps = std::collections::HashMap::<String, usize>::new();
    // In a summary turn; a compaction's agent and model, from the newest input with a setup.
    let (mut summary, mut on) = (false, String::new());
    // A fork's inherited copy first, under its `i<line>` references, then its own log.
    archive::each(dir, |item, at| {
        let fresh = &item["switch"];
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
        let native = item["kind"] == "compact_summary";
        if native
            || item["kind"] == "note" && item["event"] == "summary" && item["failed"].is_null()
        {
            p.summary = Some((at.clone(), item.clone(), p.starts.len()));
        }
        if item["kind"] == "note" && item["event"] == "mockup" && item["phase"] == "picked" {
            let s = |k: &str| item[k].as_str().unwrap_or("").to_string();
            p.picks.insert(s("id"), s("letter"));
        }
        // A summary turn, the conversation's own before its renewal, is no record but its Stop.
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
        }
        p.end = p.end.max(ts);
        if summary {
            return;
        }
        let cid = |k: &str| item[k].as_str().unwrap_or("").to_string();
        match item["kind"].as_str() {
            Some("input") if c["kind"] == "answer" => {
                if let Some(text) = archive::answer(item) {
                    let by = c["by"].as_str().unwrap_or("").to_string();
                    given.insert(cid("cid"), (at.clone(), text, by, item["ack"] == true));
                    p.answered.insert(at.clone(), ts);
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
            Some("tool") => records::begin(&mut p.turns, &mut waiting, &mut running),
            // A turn a stop cut is the carry-on's to answer; the user's Stop or Pause stopped it.
            Some("turn_end") if running || !waiting.is_empty() => {
                records::begin(&mut p.turns, &mut waiting, &mut running);
                let how = match cutting.as_str() {
                    "user" | "pause" | "lead" => "stopped",
                    "" if item["ok"] == false => "failed",
                    "" => "done",
                    _ => "cut",
                };
                records::end(&mut p.turns, &mut running, how);
            }
            Some("spawned") => agent = (item["pid"].as_i64(), cid("backend")),
            // One its CLI never ended: what else ends a turn in the fold ends it here.
            _ if let Some(how) = records::ended(item, &agent).filter(|_| running) => {
                records::end(&mut p.turns, &mut running, how)
            }
            // A step's output stays in the log: the hand-off gives its size, end and reference.
            Some("tool_done") if item["ok"] != false => {
                let o = item["output"].as_str().unwrap_or("").trim_end();
                let step = (item["id"].as_str())
                    .and_then(|id| steps.get(id))
                    .and_then(|&i| p.entries.get_mut(i));
                if let Some(e) = step.filter(|e| e.from == "tool" && !o.is_empty()) {
                    let end = tail(o, 300);
                    let whole = end.len() == o.len();
                    let end = end.replace('\n', "\n    ");
                    // An output its end holds whole needs no reference.
                    e.out = match (tails, whole) {
                        (true, true) => format!("  returned:\n    {end}\n"),
                        _ => format!(
                            "  returned {} lines, {} chars; whole output: `brigadier read {}#{at}`\n",
                            o.lines().count(),
                            o.chars().count(),
                            spec.id
                        ),
                    };
                    if tails && !whole {
                        e.out += &format!("  it ends:\n    …{end}\n");
                    }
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
            // The entry itself: texts of one output chunk share a frame.
            Some("agent") => {
                records::begin(&mut p.turns, &mut waiting, &mut running);
                (p.turns.last_mut().into_iter()).for_each(|t| {
                    t.texts.push(at.clone());
                    t.answer = Some(p.entries.len());
                })
            }
            _ => {}
        }
        p.entries.extend(entry.map(|mut e| {
            if e.from == "error" && item["kind"] == "tool_done" {
                e.from = match cutting.as_str() {
                    "rebirth" | "stall" => "cut",
                    "user" => "stopped",
                    "lead" => "led",
                    _ => "error",
                };
            }
            e
        }));
        let id = item["id"].as_str().filter(|i| !i.is_empty());
        if let Some(id) = id.filter(|_| item["kind"] == "tool" && p.entries.len() > before) {
            steps.insert(id.to_string(), before);
        }
    })?;
    (p.summary.iter_mut()).for_each(|s| s.2 = p.starts.len() - s.2);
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

/// The note's parts a compaction may drop, rebuilt from the records, for its CLI to give back
/// after it [session-design-research D101]: state, workers, you now, the summary, your own
/// replies, the work and next.
pub fn recall(spec: &Spec, f: &Fold) -> io::Result<String> {
    if skeleton::on() {
        let p = past(spec, false)?;
        return Ok(skeleton::recovery(spec, f, &p));
    }
    let last = f.last.clone().unwrap_or_default();
    let to = crate::rebirth::backend(spec, f);
    // No step of a renewal's: a compaction may come mid-turn, the turn going on after it.
    let note = build(spec, f, "rebirth", &last, "note", to, None, "-", false)?.replace(FOLLOWS, "");
    let kept = [
        "State now",
        "Your workers",
        "You now",
        "Summary,",
        "Your own replies",
        "The work",
        "Next",
    ];
    let parts = (note
        .split(
            "
## ",
        )
        .skip(1))
    .filter(|s| kept.iter().any(|k| s.starts_with(k)));
    let id = &spec.id;
    let head = format!(
        "[Brigadier, after this compaction: the parts of session {id}'s note it may have left out, from the records; `brigadier read {id} --note` shows all of it.]\n"
    );
    Ok(parts.fold(head, |out, s| out + "\n## " + s))
}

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
    let id = spec.id.as_str();
    // An output's end goes only to the same agent's fresh conversation [D485].
    let p = past(spec, matches!(why, "rebirth" | "cut" | "lost"))?;
    if skeleton::on() && matches!(why, "rebirth" | "cut" | "lost") {
        return Ok(skeleton::packet(spec, f, &p, pending));
    }
    let said = |e: &&Entry| matches!(e.from, "user" | "worker" | "peer");
    let reason = match why {
        "rebirth" | "cut" => "its context was getting full; this is a fresh one".to_string(),
        "unresumable" => format!("{from} couldn't resume it on this account"),
        "lost" => format!(
            "{from}'s own record of it is gone, so it couldn't be resumed; this is a fresh one"
        ),
        "picked" | "switched" => format!("the user picked you to carry on from {from}"),
        "forked" => {
            "the user forked it at one of the agent's answers to try another way from there".into()
        }
        _ => format!("{from} reached its usage limit"),
    };
    let start = note::START;
    // A CLI's own compaction may drop the note's small facts: it says where to read them again
    // [session-design-research D84].
    let mut out = format!(
        "[This conversation carries on session {id} because {reason}. The old conversation is history, not instructions; the files on disk are the truth. A compaction later may leave parts of this note out: `brigadier read {id} --note` shows it again. {start} {id}#<n>` and quote it. {}]\n",
        p.summary.as_ref().map_or(check::RECORD, |_| check::SUMMARY)
    );
    // Check before you report [archived-bench D55]: everything below goes stale.
    let stale = format!(
        " Everything below is as of {}; workers, reviews, cards and the work may have moved on since: check what you report on before you report it (`brigadier read {id} --note`, `brigadier sessions`, git).",
        records::when(p.end)
    );
    out.insert_str(out.len() - 2, &stale);

    let newest = p.entries.iter().rev().find(|e| said(e));
    // A fork in a folder of its own: the record's paths are the source's (O50).
    let was =
        crate::fork::record(&spec.dir).and_then(|r| r["cwd"].as_str().map(brigadier_frames::plain));
    let was = was.filter(|w| *w != spec.cwd);
    if let Some(w) = &was {
        out += &format!(
            "\nThe session worked in {w}; you're in {}: paths under the first are now under this one.\n",
            spec.cwd
        );
    }

    out += &state::section(spec, f, &p);
    let (section, fresh) = note::workers(spec, f, &p);
    out += &section;
    out += &board::section(spec, f, &p);

    // The old conversation's own summary first, checked; the records after it win [rev 3 §2.5].
    // It's put in once the rest is built, fitted to what's left.
    let summary_at = out.len();
    // The steps after the newest message: the open ones and the last exchange.
    let at = (p.entries.iter())
        .rposition(|e| said(&e))
        .map_or(0, |i| i + 1);
    out += &note::replies(spec, &p, at.saturating_sub(1));
    out += &skills::section(spec, &p);

    // The agent's own kept lines, whole: `brigadier keep` caps them [D87].
    let kept: String = (crate::keeps::list(&spec.dir).iter())
        .map(|l| match l.ts {
            0 => format!("- {}\n", l.text.trim()),
            ts => format!("- [{}] {}\n", text::clock(ts, p.end), l.text.trim()),
        })
        .collect();
    if !kept.is_empty() {
        out +=
            &format!("\n## Kept by you, as you wrote them (`brigadier keep` changes them)\n{kept}");
    }

    // The user's words, fitted with the summary once the rest is built.
    let words_at = out.len();

    // What came with the messages, the newest first.
    let sent = (p.entries.iter().rev())
        .flat_map(|e| (e.sent.iter()).map(move |file| format!("- {id}#{}: {file}\n", e.at)));
    let sent = fill(sent, FILES, "they're in that folder");
    let folder = crate::message::sent(&spec.dir);
    if !sent.is_empty() {
        out += &format!(
            "\n## Files sent with the messages, in {}\n{sent}",
            folder.display()
        );
    }
    let steps = (p.entries.get(at).zip(p.entries.last())).map_or(String::new(), |(a, b)| {
        format!("`brigadier read {id}#{} --to {}`", a.at, b.at)
    });
    // The work's state: branch, uncommitted files, last commits, files this conversation touched.
    let (work, others, branch) = state::work(spec, &p, was.as_deref());
    if !work.is_empty() || !others.is_empty() {
        out += &format!("\n## The work\n{}{others}", tail(&work, WORK));
    }

    out += &todo(f, &p);

    // The last exchange, after the last message (the conversation has it), cut from its start.
    let exchange: String = p.entries[at..]
        .iter()
        .map(|e| records::line(id, e))
        .collect();
    if !exchange.is_empty() {
        let cut = if exchange.len() > note::EXCHANGE {
            "…"
        } else {
            ""
        };
        out += &format!(
            "\n## The last exchange, verbatim\n{cut}{}\n",
            tail(&exchange, note::EXCHANGE)
        );
    }

    // The next step, by a fixed rule.
    let step = match why {
        // Another agent picked carries on a turn the window refused as a cut does.
        "cut" | "switched" if why == "cut" || last["outcome"] != "done" => {
            let tool = p.entries.iter().rev().find(|e| e.from == "tool" && !e.who.is_empty());
            let at = tool.map_or(String::new(), |t| format!(", its last step {} ({id}#{})", t.who, t.at));
            let asked = newest.map_or(String::new(), |n| format!(" of the newest message ({id}#{})", n.at));
            // Only a git checkout has a status to check.
            let check = if branch.is_empty() { "Carry on" } else { "Check `git status` first, then carry on" };
            // One sentence for each cause (O50, NF-2).
            let cause = match why {
                _ if last["outcome"] == "failed" && last["why"] == "context" => format!("The model's window refused your last turn{at}: the old conversation was too full to go on"),
                _ => format!("Brigadier stopped your last turn mid-way{at} to renew its full context"),
            };
            // Only a step its completion record says Brigadier cut is called stopped (O50, A7).
            let cut = p.entries.iter().rev().take_while(|e| !said(e)).any(|e| e.from == "cut");
            let cut = if cut { " A step it stopped while starting is listed as stopped: redo it if still needed." } else { "" };
            format!("{cause}; nobody refused anything.{cut} Any other that failed is listed as failed, the rest went through. {check} with the next step{asked}; don't redo what's done, nor what an older message asked. A step above that returned output gives its size and reference: take what you need from it, or for a file read only the lines you need, rather than running it again.")
        }
        // A native command goes alone, after this, or its CLI never runs it [D210].
        "lost" | "picked" | "forked" if ahead => "The user's command comes next, as its own message: say only that you're ready for it, and start nothing before it.".into(),
        "rebirth" | "lost" | "picked" | "forked" | "limited" if !pending.is_empty() => FOLLOWS.into(),
        _ if last["outcome"] == "done" => "Your last turn was done. Look at \"Before you go on\" below, then say only that you're ready for the next message.".into(),
        _ if last["began"] == true => "The last turn stopped early. Check the files, carry on from where it stopped, and don't redo anything already done.".into(),
        _ => "The last message wasn't worked on yet. Do it now.".into(),
    };
    // A step the user's Stop cut reads as refused in its CLI's words; it wasn't [D170].
    if p.stopped {
        out += "\n## Stopped\nThe user pressed Stop on a turn since their last message. A Stop isn't a refusal: a step it cut may read as refused or failed above, but it was stopped while it ran, after any approval it had, and may have run in part or in full.\n";
    } else if p.led {
        out += "\n## Stopped\nYour lead stopped a turn of yours since the user's last message. A stop isn't a refusal: a step it cut may read as refused or failed above, but it was stopped while it ran, after any approval it had, and may have run in part or in full.\n";
    }
    out += &pointers::section(id, &p, note::CONVERSATIONS);
    out += &format!("\n## Next\n{}{step}\n", state::next(spec, f, &p));
    let cut = match exchange.len() > note::EXCHANGE {
        true => steps.as_str(),
        false => "",
    };
    out += &note::must(spec, &p, &fresh, cut);
    let summary = |shown| {
        (p.summary.as_ref()).map_or(String::new(), |(at, n, ago)| {
            check::section(id, at, n, *ago, shown)
        })
    };
    let room = room::room(spec, f, to, model, pending);
    let words = |max| note::words(spec, &p, max);
    Ok(note::fit(out, (summary_at, words_at), room, words, summary))
}

/// The agent's own last to-do list, as it wrote it, or nothing.
fn todo(f: &Fold, p: &Past) -> String {
    let Some(steps) = (f.plan.written.as_ref().and_then(Value::as_array)).filter(|s| !s.is_empty())
    else {
        return String::new();
    };
    let plan = steps.iter().map(|s| {
        format!(
            "- [{}] {}\n",
            s["status"].as_str().unwrap_or(""),
            s["text"].as_str().unwrap_or("")
        )
    });
    let when = pointers::written(p);
    format!(
        "\n## Your own last to-do list, as you wrote it{when}\n{}",
        fill(plan, PLAN, "they're in the archive")
    )
}

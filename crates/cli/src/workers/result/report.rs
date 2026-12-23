//! The text one result writes [D3006]: how it ended, its branch and commits, the diff stat,
//! uncommitted files, the receipt and the `read` pointer [D3029].

use super::measured::{measured_in, summed_stat};
use super::review::{self, last_by};
use super::{Res, open, path_of, take};
use crate::owner;
use crate::workers::{Link, git, read_json, write_json};
use brigadier_core::{self as core};
use brigadier_frames::log;
use serde_json::{Value, json};
use std::{collections::HashSet, io, path::Path};

fn git_lines(dir: &str, args: &[&str], most: usize) -> Vec<String> {
    let out = git(dir, args).unwrap_or_default();
    let lines: Vec<String> = out.lines().map(String::from).collect();
    let more = lines.len().saturating_sub(most);
    let mut shown: Vec<String> = lines.into_iter().take(most).collect();
    if more > 0 {
        shown.push(format!("… {more} more"));
    }
    shown
}

/// Where HEAD forked from `base` or its upstream, whichever is nearer: a stale local base doesn't count others' merged work.
fn fork(dir: &str, base: &str) -> String {
    let ahead = |c: &String| git(dir, &["rev-list", "--count", &format!("{c}..HEAD")]);
    [base.to_string(), format!("{base}@{{u}}")]
        .iter()
        .filter_map(|b| git(dir, &["merge-base", "HEAD", b]))
        .min_by_key(|c| {
            ahead(c)
                .and_then(|n| n.parse::<u64>().ok())
                .unwrap_or(u64::MAX)
        })
        .unwrap_or_else(|| base.into())
}

/// The commits a worktree's own HEAD made since `start`, oldest last, by its reflog: what it merged,
/// rebased onto or checked out of others' isn't its work. None where its reflog doesn't go back to
/// `start`: none, or a worktree made again, whose log starts after commits it had made.
pub(in crate::workers) fn own(dir: &str, start: &str) -> Option<Vec<String>> {
    let log = git(dir, &["log", "-g", "--format=%H %gs", "HEAD"])?;
    let first = log.lines().last()?.split(' ').next()?;
    if first != start {
        return None;
    }
    let mine: HashSet<&str> = (log.lines().filter_map(|l| l.split_once(' ')))
        .filter(|(_, how)| core::git::needs::made(how))
        .map(|(sha, _)| sha)
        .collect();
    let range = git(dir, &["rev-list", "--no-merges", &format!("{start}..HEAD")])?;
    let kept = range.lines().filter(|sha| mine.contains(sha));
    Some(kept.map(String::from).collect())
}

/// The worker's own commits in `range`: what it merged or rebased onto of others' isn't counted.
/// Where its reflog doesn't reach `start`, its own line's: a merge brings others' in off it.
fn mine(dir: &str, start: Option<&str>, range: &str) -> Vec<String> {
    let own = start.and_then(|s| own(dir, s));
    let first = ["--first-parent"].into_iter().filter(|_| own.is_none());
    let args: Vec<&str> = (["log", "--no-merges", "--format=%H"].into_iter())
        .chain(first)
        .chain([range])
        .collect();
    let all = git(dir, &args).unwrap_or_default();
    all.lines()
        .filter(|c| own.as_ref().is_none_or(|o| o.iter().any(|m| m == c)))
        .map(String::from)
        .collect()
}

/// Writes one result: the sender's record, first, in the parent's folder [D54]. Then the worker's
/// row shows how it ended. `error`: a start that failed, whose worker never ran.
pub(in crate::workers) fn write(
    data: &Path,
    l: &Link,
    wid: &str,
    turn: &str,
    how: &str,
    error: Option<&str>,
) -> io::Result<()> {
    write_as(data, l, wid, turn, how, error, Of::default())
}

/// What one result reports: a turn the user started in it (`direct`), when it ended (`Res::end`),
/// a wake that ended after that turn's own result was written (`late`).
#[derive(Default)]
pub(in crate::workers) struct Of {
    pub direct: bool,
    pub end: u64,
    pub late: bool,
    /// The turn or wake whose last message it carries, and up to when (ms): none finds it.
    pub said: Option<(String, u64)>,
    /// Who stopped it (`End::by`).
    pub by: Option<String>,
}

/// The most a turn the user started in a worker tells its parent, all of it [D303].
const DIRECT: usize = 1 << 10;

/// `direct`: a turn the user started in it, whose result is at most 1 KB, how it ended, its merge
/// and the `read` pointer first, and waits quietly for the parent's next input [D303].
pub(in crate::workers) fn write_as(
    data: &Path,
    l: &Link,
    wid: &str,
    turn: &str,
    how: &str,
    error: Option<&str>,
    of: Of,
) -> io::Result<()> {
    let _writing = super::Writing::enter(wid);
    let (board, direct) = (l.asked["board"] == "designer", of.direct);
    let dir = core::session_dir(data, wid);
    let spec = core::load(data, wid).ok();
    let cwd = spec.as_ref().map_or(String::new(), |s| s.cwd.clone());
    let branch = core::worktrees::branch(&dir).ok().flatten();
    let base = core::worktrees::base(&dir);
    let f = core::fold(&dir, true).map(|f| f.fold).unwrap_or_default();
    // Its host died in it: the log says so, or left the turn open.
    let logged = match of.end {
        0 => f.end(turn),
        at => (f.ends.get(turn).into_iter().flatten()).find(|e| e.at == at),
    };
    let unended = of.end == u64::MAX || (of.end == 0 && f.turns().any(|t| t.id == turn));
    // Brigadier stopped it, overnight or the like: cut off, as by a host's end.
    let cut = unended || logged.is_some_and(|e| e.how == "interrupted") || of.by.is_some();
    // Whose `brigadier stop` it was: its parent's, or a session above it.
    let stopper = match l.last["who"].as_str() {
        Some(w) if w == l.parent => "was stopped by you (`brigadier stop`)".to_string(),
        Some(w) => format!("was stopped by session {w} (`brigadier stop`)"),
        None => "was stopped".into(),
    };
    let word = match how {
        "finished" => "finished",
        "stopped" if l.last["by"] == "user" => "was ended by the user",
        "stopped" if l.last["by"] == "quit" => &crate::workers::quit_ended(wid),
        // A parent's Stop reaches the turn as "user" too: only its link tells them apart.
        "stopped" if l.last["by"] != "agent" && of.by.as_deref() == Some("user") => {
            "was stopped by the user"
        }
        "stopped" => &stopper,
        "limit" => "stopped at a usage limit",
        "context" if of.by.as_deref() == Some("stall") => {
            "stopped: its context kept filling with no progress"
        }
        "context" => "stopped: its context is full",
        "refused" => "was refused by its provider",
        // Brigadier cut it, not its work: the card's first line says so, as its body does.
        "failed" if cut && error.is_none() => "was cut off",
        _ => "failed",
    };
    let mut text = format!("Worker {} ({wid}) {word}.\n", l.title);
    if let Some(e) = error {
        text += &format!("It didn't start: {e}\n");
    }
    // What it checked goes here, under how it ended, so no cut or long message hides it.
    let head = text.len();
    // Proposed: the extras past how it ended, its last message, branch and commits: the diff
    // stat, uncommitted files, the receipt and the `read` pointer [D3029].
    let (mut added, mut removed, mut commits) = (0u64, 0u64, 0usize);
    let landed = crate::workers::merge::first(data, l, wid, how, direct); // the queue's, first
    // Its own commits since it began; merged once they're all in the parent's branch [D97].
    let start = (core::worktrees::lands(&dir).ok().flatten()).map(|l| l.base_commit);
    let list = (start.as_deref()).map_or(vec![], |c| mine(&cwd, Some(c), &format!("{c}..HEAD")));
    let made = list.len();
    let merged = landed && made > 0;
    let mut merge = String::new();
    // Whether it merged, and its review's line, go up under its Checks lines: no commit list of
    // any length pushes them past the lead's first lines [D18].
    let mut top = String::new();
    if let (Some(branch), Some(base)) = (&branch, &base) {
        // Merged, its own commits are what it did; `base..HEAD` would be none.
        let from = start.as_deref().filter(|_| merged).unwrap_or(base);
        let ahead = mine(&cwd, start.as_deref(), &format!("{from}..HEAD")).len();
        commits = if merged { made } else { ahead };
        let n = match merged {
            true => format!("{made} commits of its own"),
            false => format!("{ahead} commits of its own not in {base}"),
        };
        let extra = match commits {
            0 => String::new(),
            _ => format!(
                " (commit subjects omitted; run `git log --oneline {from}..{branch}` to inspect)"
            ),
        };
        text += &format!("Its branch {branch}, from {base}: {n}{extra}\n");
        // Its own changes: from where it forked, the base's upstream when it rebased onto that [D456].
        // With no commits of its own, none: a merge's diff is others' work [O18 N2].
        let own = match (merged, commits) {
            (true, _) => from.to_string(),
            (false, 0) => "HEAD".into(),
            _ => fork(&cwd, base),
        };
        // Merged, with others' work merged or rebased into it on the way: since it began holds
        // theirs too, so its own commits' changes, summed.
        let all = git(&cwd, &["rev-list", "--count", &format!("{own}..HEAD")]);
        let summed = merged && all.and_then(|n| n.trim().parse().ok()) != Some(made);
        let range = format!("{own}...HEAD");
        let (num, stat) = match summed {
            true => summed_stat(&cwd, &list),
            false => {
                let diff = |w| git(&cwd, &["diff", w, &range]).unwrap_or_default();
                (diff("--numstat"), diff("--shortstat"))
            }
        };
        if !stat.trim().is_empty() {
            text += &format!("{}\n", stat.trim());
        }
        for line in num.lines() {
            let mut n = line
                .split_whitespace()
                .map(|x| x.parse::<u64>().unwrap_or(0));
            added += n.next().unwrap_or(0);
            removed += n.next().unwrap_or(0);
        }
        let dirty = git_lines(&cwd, &["status", "--porcelain"], 20);
        if !dirty.is_empty() {
            text += "Uncommitted:\n";
            for line in &dirty {
                text += &format!("  {line}\n");
            }
        }
        if merged {
            top += &format!("Merged into {base}: yes, {made} commits.\n");
            merge = format!("merged={base}");
        } else if ahead == 0 {
            top += &format!("Merged into {base}: nothing to merge.\n");
        } else {
            let to = core::load(data, &l.parent)
                .map(|p| p.cwd)
                .unwrap_or_default();
            let why = if git(&to, &["rev-parse", "-q", "--verify", "MERGE_HEAD"]).is_some() {
                format!("{to} is mid-merge")
            } else {
                crate::workers::merge::why(data, wid)
                    .unwrap_or_else(|| format!("{ahead} commits of its own {base} doesn't have"))
            };
            top += &format!("Merged into {base}: no, {why}.\n");
            merge = format!("unmerged={base}");
        }
    }
    // A folder chat's worker: each repo it claimed, its branch and commits there [D494, D3006].
    for (name, rec) in core::folder::claims(&dir) {
        let (Some(branch), Some(base), Some(at)) = (
            core::worktrees::branch(&rec).ok().flatten(),
            core::worktrees::base(&rec),
            core::worktrees::folder(&rec).map(|f| f.display().to_string()),
        ) else {
            continue;
        };
        let from = fork(&at, &base);
        let start = (core::worktrees::lands(&rec).ok().flatten()).map(|l| l.base_commit);
        let made = mine(&at, start.as_deref(), &format!("{from}..HEAD")).len();
        let extra = match made {
            0 => String::new(),
            _ => format!(" (commit subjects omitted; git log: `brigadier read {wid}`)"),
        };
        text += &format!(
            "In {name}, its branch {branch}, from {base}: {made} commits of its own{extra}\n"
        );
        let dirty = git_lines(&at, &["status", "--porcelain"], 20);
        if !dirty.is_empty() {
            text += &format!("Uncommitted in {name}:\n  {}\n", dirty.join("\n  "));
        }
        if made > 0 && !core::worktrees::merged(&rec).unwrap_or(false) {
            top += &format!("Merged into {base} in {name}: no.\n");
            merge = format!("unmerged={base}");
        }
        let from = if made == 0 { "HEAD".into() } else { from };
        let num = git(&at, &["diff", "--numstat", &format!("{from}...HEAD")]).unwrap_or_default();
        for mut n in num
            .lines()
            .map(|l| l.split_whitespace().map(|x| x.parse::<u64>().unwrap_or(0)))
        {
            added += n.next().unwrap_or(0);
            removed += n.next().unwrap_or(0);
        }
        commits += made;
    }
    // All of them, as its branch above counts all its commits since it began.
    text += &crate::workers::review::elsewhere(data, wid, &f);
    let ran = &l.ran;
    let ran: Vec<&str> = [&ran["agent"], &ran["model"], &ran["effort"]]
        .iter()
        .filter_map(|v| v.as_str())
        .collect();
    // A start that failed never ran, and may have no log to read [NH-A11].
    if error.is_none() {
        text += &format!("Ran on {}.\n", ran.join(" · "));
    }
    let held = review::said(data, l, wid, turn, &f, &mut top);
    text.insert_str(head, &top);
    // That turn's own last message, not a later turn's the user started in the worker [D3006].
    let (said, until) =
        (of.said).unwrap_or_else(|| (f.end(turn).map_or(turn, |e| &e.id).into(), u64::MAX));
    // A late wake's own words only: its turn's were in that turn's result already.
    let turns = || last_by(data, wid, turn, until).filter(|_| !of.late);
    let own = last_by(data, wid, &said, until).or_else(turns);
    let batch = (!of.late).then(|| review::batch(l).or(held)).flatten();
    let last = batch.or_else(|| own.clone());
    // A late wake that said nothing and changed nothing its turn's result shows is that result
    // again: not sent. A new outcome or repo change differs above, so it goes.
    // Its newest one, a late one's too: a wake that recovers from a failed one differs from it.
    let newest = || super::all(data, &l.parent).into_iter().map(|(_, r)| r);
    let repeat = (of.late && how == "finished" && last.is_none())
        .then(|| newest().rfind(|r| r.wid == wid && r.turn == turn))
        .flatten()
        // The same lines, past its Checks lines at `head`.
        .filter(|r| r.text.get(..head) == text.get(..head))
        .filter(|r| {
            r.text
                .get(head..)
                .is_some_and(|t| t.contains(&text[head..]))
        });
    if let Some(r) = repeat {
        // Its wake settled all the same (`told`, `over` see the file); a string, read as no result.
        let path = path_of(data, &l.parent, wid, &format!("{turn}.{}", of.end));
        let _one = review::lock_at(&core::session_dir(data, &l.parent).join("results.lock"))?;
        return match path.exists() {
            true => Ok(()),
            false => write_json(&path, &format!("repeats {}", r.id)),
        };
    }
    // Past a summary turn it wrote since, the turn that summary served [D92].
    let summary = (f.last.as_ref()).is_some_and(|l| l["origin"] == "summary");
    let ended = &(core::summary::served(&f).filter(|_| summary)).or(f.last.clone());
    let (said, checks) = measured_in(
        &dir,
        &cwd,
        &f,
        turn,
        review::held(l, turn, &f),
        (ended.as_ref()).filter(|e| e["id"] == turn),
        |d, c| crate::check::kept_for_worker(d, wid, c),
    );
    text += &said;
    text.insert_str(head, &checks);
    // A failure that passes by itself: the parent may try it again [D340].
    let why = (ended.as_ref()).filter(|e| how == "failed" && e["id"] == turn);
    let why = why.and_then(|e| e["why"].as_str().filter(|w| core::adapters::temporary(w)));
    text += &why.map_or(String::new(), |w| take::retry(wid, w));
    // What it ended for, where that wasn't its model's work [D2038].
    let cause = match how {
        "finished" => Value::Null,
        "stopped" => "user".into(),
        "limit" => "quota".into(),
        "refused" => "refused".into(),
        "failed" if cut || error.is_some() || why.is_some() => "infrastructure".into(),
        "failed" if (ended.as_ref()).is_some_and(|e| e["outcome"] == "sign_in") => {
            "environment".into()
        }
        _ => "unknown".into(),
    };
    // No conversation announced: nothing to carry on, and the message may never have arrived [D66].
    if cut && how == "failed" && f.resume.is_empty() {
        text += "Its first message was cut before its agent started, so it may not have arrived. Send it again if it's still needed.\n";
    } else if cut && how == "failed" {
        text += &format!(
            "Its process was cut off; nothing says its work was wrong. `brigadier send {wid} \"<go on>\"` carries it on where it stopped.\n"
        );
    }
    if how == "refused" {
        text += "Its provider's safety checks stopped it and it isn't coming back; sent again, it's likely refused again. Ask the user, or give the work to another agent: `brigadier start --job \"<job>\" --agent <another> --title \"<name>\" \"<brief>\"`.\n";
    }
    if direct {
        text = compact(
            wid,
            &format!(
                "Worker {} ({wid}): the turn the user started in it {word}.\n{checks}",
                l.title
            ),
            &merge,
            commits,
            last.as_deref(),
        );
    } else if let Some(s) = last.as_deref() {
        let body = &s[..s.floor_char_boundary(super::LAST)];
        text += &match body.len() < s.len() {
            true => format!("Its words:\n{body}\n[cut at 16 KB]\n"),
            false => format!("Its words:\n{}\n", s.trim_end()),
        };
    }
    if !direct && error.is_none() {
        // Its turn's screen recordings, from its own start, not its last wake's.
        let began = (f.ends.get(turn)).and_then(|e| e.iter().map(|e| e.began).min());
        text += &crate::sim::played(data, wid, turn, began, &text);
        text += &format!("\n`brigadier read {wid}` for more.");
    }
    // A lead that waited on this result often went on without ticking its list [D441].
    if core::rebirth::todo() && !direct {
        text.truncate(text.trim_end().len());
        text += "\n\nTick off on your to-do list what this settles.";
    }
    let tries = l.asked["skill"]["tries"].is_string(); // Overnight's own: it said it with `tried`.
    let res = Res {
        id: format!("r{}", core::adapters::uuid()[..13].replace('-', "")),
        wid: wid.into(),
        turn: turn.into(),
        how: how.into(),
        text,
        at: log::now_ms(),
        // A stopped task's result never wakes the parent: it goes with its next turn [D314]. A
        // connector's helper's is never sent: its caller reads its log [D215].
        state: match how {
            _ if direct && !board => "quiet",
            _ if tries || crate::workers::skill::helper_of(data, &l.parent, wid) => "taken",
            _ if review::ours(l) => "review",
            "stopped" => "held",
            _ => "written",
        }
        .into(),
        // One its parent ended is news the parent has: it too waits for the next input [D303, D328].
        ended: how == "stopped" && matches!(l.last["by"].as_str(), Some("user" | "agent" | "quit")),
        hop: crate::peers::hop_of(data, wid, turn),
        merge,
        going: String::new(),
        refused: String::new(),
        end: of.end,
    };
    core::mkdir_in(data, &l.parent, "results")?;
    let key = match of.late {
        true => format!("{turn}.{}", of.end),
        false => turn.into(),
    };
    let path = path_of(data, &l.parent, wid, &key);
    {
        // The daemon and the parent's own `wait` may both write it: the first one's stands.
        let _one = review::lock_at(&core::session_dir(data, &l.parent).join("results.lock"))?;
        if path.exists() {
            return Ok(());
        }
        write_json(&path, &res)?;
    }
    let link_path = dir.join("worker.json");
    if dir.exists()
        && let Ok(_lock) = crate::queue::hold(&dir)
        && let Some(mut l) = read_json::<Link>(&link_path)
    {
        // With no commits of its own, nothing of its own waits to land: "Finished", not "not merged" [O18 N2].
        let landed = landed || commits == 0;
        l.last = json!({"how": how, "at": res.at, "landed": landed, "merged": merged,
            "commits": commits, "added": added, "removed": removed, "cause": cause,
            "cut": how == "failed" && cut && error.is_none()});
        crate::routing::real(&dir, &mut l.ran);
        let _ = write_json(&link_path, &l);
    }
    crate::queue::wake::now();
    // Its row says how it ended before its parent hears it: never done in the chat, working beside it.
    crate::relay::mockup::ended(data, &l.parent, wid, how, last.as_deref().or(error));
    open(data, &l.parent);
    // Its outcomes are its parent's asks; a turn the user started isn't one [D2038].
    if dir.exists() && spec.is_some() && !direct && !board {
        let end = json!({"event": "outcome", "phase": "end", "how": how, "commits": commits, "at": res.at, "temporary": why.is_some(), "reason": why, "cause": cause});
        let _ = owner::call(data, wid, json!({"op": "note", "data": end}));
    }
    // Its end row, after its record, which says whether Brigadier cut it: a review's, whose result
    // goes to the work it reviewed [D115, D456], and a turn the user started's, its words quiet
    // [D303]. A stopped one's waits for the parent's next turn: its log says it holds no block [D314].
    let note = match res.state.as_str() {
        s if !board && (tries || matches!(s, "review" | "quiet")) => {
            json!({"event": "worker", "phase": "result", "result": take::said(data, &l.parent, &res)})
        }
        "held" => json!({"event": "worker", "phase": "held", "ids": [wid]}),
        _ => Value::Null,
    };
    if !note.is_null() {
        let _ = owner::call(data, &l.parent, json!({"op": "note", "data": note}));
    }
    Ok(())
}

/// A turn the user started, told in at most 1 KB: how it ended, its merge, its last message cut to what's left, its `read` [D303].
fn compact(wid: &str, head: &str, merge: &str, commits: usize, last: Option<&str>) -> String {
    let merge = match merge.split_once('=') {
        Some(("merged", base)) => format!("Merged into {base}: yes, {commits} commits.\n"),
        Some((_, base)) => format!("Merged into {base}: no, {commits} commits of its own.\n"),
        None => String::new(),
    };
    let tail = format!("`brigadier read {wid}` for more.");
    // The head carries the Checks lines: half the budget at most, so the message keeps the rest.
    let mut end = head.len().min(DIRECT / 2);
    while !head.is_char_boundary(end) {
        end -= 1;
    }
    let cut = if end < head.len() { "…\n" } else { "" };
    let mut text = format!("{}{cut}{merge}", &head[..end]);
    if let Some(last) = last.map(|l| l.trim().to_string()).filter(|l| !l.is_empty()) {
        let lead = "Its words:\n";
        let room = DIRECT.saturating_sub(text.len() + lead.len() + tail.len() + 6);
        let mut at = room.min(last.len());
        while !last.is_char_boundary(at) {
            at -= 1;
        }
        let cut = if at < last.len() { "…" } else { "" };
        text += &format!("{lead}{}{cut}\n", &last[..at]);
    }
    text + &tail
}

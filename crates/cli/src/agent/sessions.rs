//! `brigadier sessions`: the caller's own state in one line, its workers counted and each one's
//! outcome, then the other sessions; a reviewer is a line under its worker [B-2, D23, D29, D46, D48].

use super::{LIMIT_MOST, ago, cap_for, str_of};
use brigadier_core as core;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::path::Path;

pub(super) fn sessions(
    data: &Path,
    me: &str,
    limit: u64,
    rows: &[Value],
    space: Option<&str>,
) -> Value {
    let saved = core::spaces::read(data).unwrap_or_default();
    let space = match space
        .map(|s| super::spaces::space_id(&saved, s))
        .transpose()
    {
        Ok(s) => s,
        Err(e) => return e,
    };
    let mut rows: Vec<Value> = (rows.iter())
        .filter(|r| r["archived"].is_null() || r["archived"] == false)
        .map(|r| {
            let mut r = r.clone();
            saved.mark_row(&mut r);
            let dir = core::session_dir(data, str_of(&r, "id"));
            r["updated"] = match crate::index::mtime(&dir.join("log")) {
                0 => Value::Null,
                ms => ms.into(),
            };
            r
        })
        .collect();
    let all = brigadier_frames::procs::all();
    // The caller's own workers, each with where it stands [B-2]; yours, then theirs, come first.
    let mut mine = crate::workers::standing::mine(data, me, &all);
    // A reviewer is no row and no count: its line goes under the worker it reviews [D48].
    let reviewer =
        |id: &str| crate::workers::link(data, id).is_some_and(|l| l.review["of"].is_string());
    let reviewers: HashMap<String, String> = (mine.iter())
        .filter(|(w, _)| reviewer(w))
        .map(|(w, s)| (w.clone(), s.clone()))
        .collect();
    mine.retain(|w, _| !reviewers.contains_key(w));
    rows.retain(|r| !reviewers.contains_key(str_of(r, "id")));
    let you = you(data, me, rows.iter().find(|r| r["id"] == me), &saved);
    // Your own line stays whatever the space asked.
    rows.retain(|r| {
        space
            .as_ref()
            .is_none_or(|s| r["space"] == *s || r["id"] == me)
    });
    // How many it started, run now, are in review, wait, or ended with something left [D18].
    let count = |p: &str| mine.values().filter(|w| w.starts_with(p)).count();
    let (running, review, waiting) = (count("running"), count("in review"), count("waiting"));
    let is_active_worker = |wid: &str, kind: &str| {
        matches!(kind, "working" | "needsYou" | "limit" | "paused")
            || mine.get(wid).is_some_and(|st| {
                [
                    "running",
                    "queued",
                    "in review",
                    "reviewing",
                    "waiting",
                    "paused",
                    "result pending",
                    "result on its way",
                    "result uncertain",
                    "result dropped",
                ]
                .iter()
                .any(|p| st.starts_with(p))
            })
    };
    let active_ids: HashSet<String> = rows
        .iter()
        .filter_map(|r| {
            let wid = str_of(r, "id");
            let kind = r["worker"]["kind"].as_str().unwrap_or("");
            (mine.contains_key(wid) && is_active_worker(wid, kind)).then(|| wid.to_string())
        })
        .collect();
    let left_after = if mine.is_empty() {
        HashMap::new()
    } else {
        core::handoff::ended_with_left(&core::session_dir(data, me), &active_ids)
    };
    let ended_left = left_after
        .keys()
        .filter(|wid| mine.contains_key(wid.as_str()))
        .count();
    let counts = json!({"started": mine.len(), "running": running, "in_review": review, "waiting": waiting, "ended_with_left": ended_left});
    let rank = |r: &Value| (r["id"] != me, !mine.contains_key(str_of(r, "id")));
    let newest = |r: &Value| std::cmp::Reverse(r["updated"].as_u64().unwrap_or(0));
    rows.sort_by_key(|r| (rank(r), newest(r)));
    let more = rows.len().saturating_sub(limit as usize);
    rows.truncate(limit as usize);
    let (root, _) = crate::workers::place(data, me);
    let list: Vec<Value> = (rows.iter())
        .map(|r| {
            // A first turn can call us before the daemon's next index pass.
            let status = crate::status_of(data, str_of(r, "id"), &all).ok();
            let state = status.as_ref().map_or(&r["state"], |s| &s["state"]);
            let mut s = json!({"id": r["id"], "title": r["title"], "agent": r["backend"], "model": r["model"],
            "state": state, "updated": r["updated"], "you": r["id"] == me, "worker": mine.get(str_of(r, "id")),
            "space": r["space"], "within": r["within"]});
            // A worker of your family: its branch, its merge and the files it shares with a sibling.
            let w = &r["worker"];
            if w["root"] == root.as_str() {
                for k in ["branch", "merge", "mergeNote", "overlaps"] {
                    s[k] = w[k].clone();
                }
            }
            // Your own worker's outcome, the model it ran on and why, and its review [D23].
            if s["worker"].is_string() {
                let w = &r["worker"];
                let receipt = w["receipt"].as_str().map(crate::routing::no_email);
                (s["outcome"], s["receipt"]) = (w["word"].clone(), receipt.into());
                (s["why"], s["review"]) = (w["why"].clone(), w["review"].clone());
                // Its time, context, compactions, rebirths and cost: whether to reuse it.
                s["now"] = crate::workers::now(data, str_of(r, "id")).into();
                let link = crate::workers::link(data, str_of(r, "id"));
                // A review you started: its reviewer, hidden above, and where it stands [D48].
                if let Some(by) = (link.as_ref())
                    .filter(|l| s["review"].is_null() && l.review["state"] == "agent")
                    .and_then(|l| l.review["by"].as_str())
                {
                    let at = reviewers.get(by).map_or("ended", String::as_str);
                    s["review"] = format!("by {by}, {at}; `brigadier read {by}` has its findings").into();
                }
                // Merged or not, where its word doesn't say: one that failed may still have merged.
                let wid = str_of(r, "id");
                let dir = core::session_dir(data, wid);
                let last = link.map(|l| l.last);
                s["merged"] = match last.as_ref().map(|l| (&l["merged"], &l["landed"])) {
                    Some((Value::Bool(true), _)) => core::worktrees::base(&dir).unwrap_or_default().into(),
                    Some((_, Value::Bool(false))) => false.into(),
                    _ => Value::Null,
                };
                if let Some((reason, check_line)) = left_after.get(wid) {
                    s["left"] = reason.clone().into();
                    if let Some(line) = check_line {
                        s["checks"] = line.clone().into();
                    }
                }
            }
            s
        })
        .collect();
    let mut head = you["text"].as_str().unwrap_or("").to_string();
    if !mine.is_empty() {
        let more = [
            (review, "in review"),
            (waiting, "waiting"),
            (
                ended_left,
                "ended with something left (check whether you dealt with it since)",
            ),
        ]
        .map(|(n, w)| (n > 0).then(|| format!(", {n} {w}")));
        head += &format!(
            "Your workers: {} started, {running} running{}\n",
            mine.len(),
            more.into_iter().flatten().collect::<String>()
        );
    }
    let budget = core::agent::budget::status();
    if let Some(b) = budget
        && (b.out > 0 || b.waiting > 0 || b.checks > 0)
    {
        head += &format!(
            "Builds: {} of {} cores handed out, {} waiting, {} waiting for a free core\n",
            b.out,
            b.total,
            n(b.waiting, "compile"),
            n(b.checks, "check"),
        );
    }
    // A review of your own work or plan, which has no worker row to go under [D48].
    let mut own: Vec<String> = (reviewers.iter())
        .filter_map(|(rid, at)| {
            let l = crate::workers::link(data, rid)?;
            let of = l.review["of"]
                .as_str()
                .filter(|of| !mine.contains_key(*of))?;
            let what = match (l.review["plan"].is_string(), of) {
                (true, _) => "your plan",
                (_, "session") => "your work",
                (_, of) => of,
            };
            Some(format!(
                "Review of {what}: by {rid}, {at}; `brigadier read {rid}` has its findings\n"
            ))
        })
        .collect();
    own.sort();
    head += &own.concat();
    // The cap cuts from the start: rows that don't fit go, never your line and the counts.
    let (mut room, mut text) = (cap_for(data, me).saturating_sub(head.len() + 300), head);
    let mut cut = 0;
    // A chat's space shows once there's more than one.
    let names: HashMap<&str, &str> = (saved.spaces.iter())
        .filter(|_| saved.spaces.len() > 1)
        .map(|s| (s.id.as_str(), s.name.as_str()))
        .collect();
    for s in &list {
        let line = line(s, &names);
        if cut > 0 || line.len() > room {
            cut += 1;
            continue;
        }
        room -= line.len();
        text += &line;
    }
    if cut > 0 {
        text += &format!(
            "… {cut} more listed don't fit in one reply; `brigadier read <id>` reads one, --json gives all\n"
        );
    }
    if more > 0 {
        let n = (limit + more as u64).min(LIMIT_MOST);
        text += &match (n > limit, cut) {
            (true, 0) => format!("… {more} more; brigadier sessions --limit {n}\n"),
            (false, 0) => format!("… {more} more, past the most it lists\n"),
            _ => format!("… {more} more not listed\n"),
        };
    }
    let budget = budget.map(|b| json!({"out": b.out, "total": b.total, "waiting": b.waiting}));
    json!({"ok": true, "you": you, "workers": counts, "budget": budget, "reviews": own, "sessions": list, "more": more, "text": text})
}

/// One session's line, and under your worker's the model it ran on, why, and its review.
fn line(s: &Value, spaces: &HashMap<&str, &str>) -> String {
    let you = if s["you"] == true { " (you)" } else { "" };
    let worker = (s["worker"].as_str()).map_or(String::new(), |w| format!(" · your worker: {w}"));
    // Its outcome where the state doesn't say it: Failed, Merged into main, Finished · not merged…
    let mut outcome = (s["outcome"].as_str())
        .filter(|o| !["Working", "Starting"].contains(o))
        .map_or(String::new(), |o| format!(" · {o}"));
    if !outcome.contains("erged") {
        match &s["merged"] {
            Value::String(b) if b.is_empty() => outcome += " · merged",
            Value::String(b) => outcome += &format!(" · merged into {b}"),
            Value::Bool(false) => outcome += " · not merged",
            _ => {}
        }
    }
    if s["checks"]
        .as_str()
        .is_some_and(|c| c.starts_with("Checks: FAILED"))
        && !outcome.contains("check failed")
    {
        outcome += " · check failed";
    }
    let mut age = (s["updated"].as_u64()).map_or(String::new(), |ms| format!(" · {}", ago(ms)));
    if let Some(name) = s["space"].as_str().and_then(|id| spaces.get(id)) {
        age += &format!(" · in {name}");
    }
    let title = s["title"].as_str().filter(|t| !t.is_empty());
    let mut line = format!(
        "{}{you}  {}  · {} · {}{age}{worker}{outcome}\n",
        str_of(s, "id"),
        title.unwrap_or("Untitled"),
        [str_of(s, "agent"), str_of(s, "model")].join(" ").trim(),
        str_of(s, "state"),
    );
    if let Some(c) = s["checks"].as_str() {
        line += &format!("    {c}\n");
    }
    if let Some(r) = s["receipt"].as_str() {
        let r = r.trim_start_matches("Ran on ");
        line += &format!("    Ran on {r}, {}\n", str_of(s, "why"));
    }
    if let Some(r) = s["review"].as_str() {
        line += &format!("    Review: {r}\n");
    }
    if let Some(n) = s["now"].as_str() {
        line += &format!("    Now: {n}\n");
    }
    let merge = match (s["merge"].as_str(), s["mergeNote"].as_str()) {
        (Some(m), Some(why)) => format!(", merge {m}: {why}"),
        (Some(m), None) => format!(", merge {m}"),
        _ => String::new(),
    };
    if let Some(b) = s["branch"].as_str() {
        line += &format!("    Branch {b}{merge}\n");
    }
    let overlaps = s["overlaps"].as_array().map_or(&[][..], Vec::as_slice);
    for o in overlaps.iter().take(5) {
        let who: Vec<&str> = (o["workers"].as_array().into_iter().flatten())
            .filter_map(Value::as_str)
            .collect();
        line += &format!(
            "    Also changed by {}: {}\n",
            who.join(", "),
            str_of(o, "file")
        );
    }
    if overlaps.len() > 5 {
        line += &format!(
            "    … {} more files changed by a sibling too\n",
            overlaps.len() - 5
        );
    }
    line
}

/// The caller's own state in one line: agent, model, effort, account, level, context, compactions,
/// cards waiting on the user and subagents running [D29, D46].
fn you(data: &Path, me: &str, row: Option<&Value>, saved: &core::spaces::Saved) -> Value {
    let Some(r) = row else {
        return Value::Null;
    };
    let f = core::fold(&core::session_dir(data, me), true)
        .ok()
        .map(|f| f.fold);
    let f = f.unwrap_or_default();
    let asks =
        (f.turn.as_ref()).map_or(0, |t| t.asks.values().filter(|a| a["to"].is_null()).count());
    let cards = asks + f.kept.len();
    let level = match str_of(r, "level") {
        "ask" => "Ask",
        "auto" => "Auto",
        "full" => "Full access",
        other => other,
    };
    let c = &r["context"];
    let k = |v: &Value| v.as_u64().map(|n| format!("{}k", n / 1000));
    let context = match (k(&c["used"]), k(&c["window"])) {
        (Some(u), Some(w)) => format!("context {u} of {w}"),
        (Some(u), None) => format!("context {u}"),
        _ => "context not measured yet".into(),
    };
    let account = account(data, r);
    let before = f.convs.len().saturating_sub(1);
    let parts = [
        Some(format!(
            "You: {} {}",
            str_of(r, "backend"),
            str_of(r, "model")
        )),
        r["effort"].as_str().map(|e| format!("effort {e}")),
        account.as_ref().map(|a| format!("account {a}")),
        (!level.is_empty()).then(|| format!("level {level}")),
        Some(context),
        Some(format!(
            "{} in this conversation, {} before it",
            n(f.cycle.done as usize, "compaction"),
            n(before, "conversation")
        )),
        Some(format!("{} waiting on the user", n(cards, "card"))),
        Some(format!("{} running", n(f.agents.len(), "subagent"))),
        (saved.spaces.iter())
            .find(|s| r["space"] == s.id)
            .map(|s| format!("space {}", s.name)),
        (r["within"].as_str())
            .and_then(|f| saved.folder(f))
            .map(|f| format!("folder {}", f.name)),
    ];
    let text = parts.into_iter().flatten().collect::<Vec<_>>().join(" · ") + "\n";
    json!({"agent": r["backend"], "model": r["model"], "effort": r["effort"], "account": account,
        "level": r["level"], "context": {"used": c["used"], "window": c["window"]},
        "compactions": f.cycle.done, "conversations_before": before, "cards": cards,
        "subagents": f.agents.len(), "space": r["space"], "folder": r["within"], "text": text})
}

/// Its account by the name Settings › Accounts gives it; none when that's unnamed or an email,
/// as the agent's context goes to its provider [D46].
fn account(data: &Path, r: &Value) -> Option<String> {
    let names = crate::accounts::accounts_of(&crate::accounts::load(data), str_of(r, "backend"));
    let id = str_of(r, "account");
    let (_, name) = names.into_iter().find(|(k, _)| k == id)?;
    (!name.is_empty() && !name.contains('@')).then_some(name)
}

/// "1 card", "2 cards".
fn n(n: usize, one: &str) -> String {
    format!("{n} {one}{}", if n == 1 { "" } else { "s" })
}

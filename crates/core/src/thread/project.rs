//! A turn's shape, worked out whole from its rows each time it changes, never kept up piece by
//! piece: whether it shows at all (a quiet turn), which rows stay shown, where its live "Working
//! for" starts, and once settled its single fold: "Worked for", "Stopped after" or "Failed after".
//! Streamed text never changes it, so it never runs per token, and a live turn's runs once for all
//! that was read together: it walks the whole turn, so once per step would slow a long one.

use super::{Open, Thread};
use serde_json::{Value, json};
use std::collections::BTreeSet;

fn kind(r: &Value) -> &str {
    r["kind"].as_str().unwrap_or("")
}

/// The user's own words taken mid-turn: kept visible inside the turn's single work block.
fn steer(r: &Value) -> bool {
    kind(r) == "message" && r["role"] == "user" && r["steer"] == true && r["origin"] != "system"
}

/// Brigadier's own fresh start, shown wherever it falls; a CLI's own compaction folds as a step.
fn fresh(r: &Value) -> bool {
    kind(r) == "compaction" && r["fresh"] == true
}

/// A row above the turn's work that opens it: its message, its fresh start and the lines about
/// the model it runs on.
fn opening(r: &Value) -> bool {
    match kind(r) {
        "message" => r["role"] == "user" && r["steer"] != true,
        "line" => matches!(r["reason"].as_str(), Some("model" | "retried")),
        "switch" | "forked" => true,
        "notice" => r["reason"] == "untrusted",
        _ => fresh(r),
    }
}

/// A row a turn's work goes under. A worker's line never is: it is work, under the header.
fn above(r: &Value) -> bool {
    r["hidden"] == true || opening(r)
}

/// A request the user answers, still waiting.
fn asks_user(r: &Value) -> bool {
    match kind(r) {
        "question" => r["to"].is_null(),
        "approval" => r["decision"].is_null() && matches!(r["to"].as_str(), None | Some("review")),
        _ => false,
    }
}

/// A row never folded: the user's words and moments, lines and notices, what still runs.
pub(super) fn always_kept(r: &Value) -> bool {
    match kind(r) {
        "message" => r["role"] == "user",
        "question" => r["to"].is_null(),
        "approval" => asks_user(r),
        "childAgent" => matches!(r["progress"].as_str(), Some("running" | "pending")),
        "board" | "board_line" | "a2ui" | "app" | "drawing" | "image" | "live"
        | "browser_handoff" | "shell" | "offer" | "overnight" | "started" | "forked" | "peer"
        | "team_still" | "line" | "notice" | "switch" => true,
        _ => fresh(r),
    }
}

/// Work that opens a fold; thinking alone never does.
fn real(r: &Value) -> bool {
    match kind(r) {
        "tool" | "fileChange" | "childAgent" | "approval" | "question" | "compaction" | "team"
        | "team_step" | "unknown" => true,
        "message" => r["role"] == "assistant",
        _ => false,
    }
}

/// What makes a quiet turn the user's to see, whole [D119].
fn trigger(r: &Value) -> bool {
    let reason = r["reason"].as_str().unwrap_or("");
    match kind(r) {
        "message" => r["role"] == "user" && r["origin"] != "system",
        "question" => r["to"].is_null(),
        "approval" => matches!(r["to"].as_str(), None | Some("review")),
        "board" | "a2ui" | "app" | "drawing" | "image" | "browser_handoff" | "shell" | "offer"
        | "overnight" | "started" | "team" | "fileChange" => true,
        "notice" => {
            matches!(reason, "failed" | "blocked" | "sign-in" | "untrusted")
                || r["level"] == "error"
        }
        "switch" => matches!(
            r["state"].as_str(),
            Some("limit" | "failed" | "switching" | "switched")
        ),
        "line" => matches!(
            reason,
            "stopped" | "paused" | "interrupted" | "review-ended" | "stalled"
        ),
        _ => false,
    }
}

/// It still runs, or waits to.
fn runs(r: &Value) -> bool {
    matches!(r["progress"].as_str(), Some("running" | "pending"))
}

/// An assistant reply that stays shown for what comes right after it, no work between; `ends`:
/// that is a reply that stays with only thoughts after it, or its turn's answer.
fn retained(r: &Value, next: Option<&Value>, ends: bool) -> bool {
    let reply = kind(r) == "message" && r["role"] == "assistant" && r["commentary"] != true;
    let Some(n) = next.filter(|_| reply) else {
        return false;
    };
    let text = r["text"].as_str().unwrap_or("").trim();
    let len = text.chars().count();
    let cut = text.ends_with([':', '…']) || text.ends_with("...");
    match kind(n) {
        "question" | "approval" => asks_user(n),
        "board" | "a2ui" | "app" | "drawing" | "offer" => true,
        "message" if steer(n) => !text.is_empty() && !(len < 40 && cut),
        "message" => ends && n["role"] == "assistant" && (len >= 80 || text.contains('\n')) && !cut,
        _ => false,
    }
}

/// Where the user's waits fell inside `from..to`.
fn waited(waits: &[(u64, u64)], from: u64, to: u64) -> u64 {
    (waits.iter())
        .map(|&(a, b)| b.min(to).saturating_sub(a.max(from)))
        .sum()
}

/// What of the open and held blocks a new or changed row leaves to work out again.
#[derive(Default, Clone)]
pub(super) struct Dirty {
    quiet: bool,
    shape: bool,
    /// When the newest item came, whether its input came while the last turn waited, and whether
    /// the live checks found the agent dead since (`block`).
    pub(super) ts: u64,
    pub(super) waited: bool,
    pub(super) dead: bool,
}

impl Dirty {
    pub(super) fn mark(&mut self, changed: bool) {
        self.quiet |= changed;
        self.shape |= changed;
    }
}

impl Thread {
    /// The thread these items make.
    pub(super) fn of(items: &[Value]) -> Thread {
        let mut thread = Thread::default();
        items.iter().for_each(|item| thread.push(item));
        thread.project_live();
        thread
    }

    /// Whether the open and held blocks are quiet, item by item: a quiet one once shown stays so.
    pub(super) fn quieten_live(&mut self) {
        // Real work, or its length, showed the turn in the fold: its block shows with it.
        let shows = (self.fold.turn.as_ref()).is_some_and(|t| !t.held && !t.quiet)
            && self.open.as_ref().is_some_and(|o| o.quiet && !o.internal);
        self.dirty_proj.mark(shows);
        if !std::mem::take(&mut self.dirty_proj.quiet) {
            return;
        }
        if let Some(mut o) = self.open.take() {
            if shows {
                self.show_quiet(&mut o);
            }
            self.quieten(&mut o);
            self.open = Some(o);
        }
        for id in self.held.keys().cloned().collect::<Vec<_>>() {
            if let Some((mut o, w)) = self.held.remove(&id) {
                self.quieten(&mut o);
                self.held.insert(id, (o, w));
            }
        }
    }

    /// The open turn and the blocks held for their helpers, once their shape changed.
    pub(super) fn project_live(&mut self) {
        if !std::mem::take(&mut self.dirty_proj.shape) {
            return;
        }
        if let Some(mut o) = self.open.take() {
            self.project(&mut o, None);
            self.open = Some(o);
        }
        for id in self.held.keys().cloned().collect::<Vec<_>>() {
            if let Some((mut o, w)) = self.held.remove(&id) {
                self.project(&mut o, None);
                self.held.insert(id, (o, w));
            }
        }
        self.sync_waits(self.dirty_proj.ts);
    }

    /// `o`'s rows as they show: live, or settled (`end`: its status and when it ended), when its
    /// final reply is marked and its folds go out as its Work, by turn id.
    pub(super) fn project(&mut self, o: &mut Open, end: Option<(&str, u64)>) {
        let quiet = self.quieten(o);
        let rows = self.rows_of(o);
        let items = &self.items;
        let start = (rows.iter())
            .position(|&at| !above(&items[at]))
            .unwrap_or(rows.len());
        let body = &rows[start..];
        let row = |i: usize| &items[body[i]];
        let vis: Vec<bool> = (0..body.len()).map(|i| row(i)["hidden"] != true).collect();
        // The answer to a message taken mid-turn: said before any more work, or in more than a
        // line; one line between steps is only a word on them.
        let (mut tail, mut wants_answer, mut worked) = (0, false, false);
        let mut answer = vec![false; body.len()];
        for i in 0..body.len() {
            if !vis[i] {
                continue;
            }
            let r = row(i);
            if steer(r) {
                tail = i + 1;
                (wants_answer, worked) = (true, false);
            } else if kind(r) != "message" {
                worked |= real(r);
            } else if wants_answer && r["role"] == "assistant" {
                let lines = r["text"].as_str().unwrap_or("").trim().contains('\n');
                answer[i] = !worked || lines;
                wants_answer = !answer[i];
            }
        }
        let last = (end.and(o.answer).map(|n| n as usize - 1))
            .and_then(|at| (tail..body.len()).find(|&i| body[i] == at && vis[i]));
        let pinned = o.kept_till(u64::MAX);
        let mut kept = vec![false; body.len()];
        let (mut next, mut after) = (None, false);
        // While it runs, also the agent's latest words, the run of steps it is in, what still runs
        // or waits, and a worker that failed or waits on the user.
        let live = end.is_none();
        let latest = (0..body.len()).rfind(|&i| {
            live && vis[i] && kind(row(i)) == "message" && row(i)["role"] == "assistant"
        });
        let asks = |r: &Value| {
            let has = |k: &str, w: &str| r[k].as_array().is_some_and(|a| a.iter().any(|x| x == w));
            r["word"] == "started"
                && (self.asking.iter()).any(|w| has("workers", w) && !has("done", w))
        };
        let mut going: BTreeSet<usize> = o.group.into_iter().filter(|_| live).collect();
        for i in (0..body.len()).rev().filter(|&i| vis[i]) {
            if live && runs(row(i)) {
                going.insert(self.member.get(&body[i]).copied().unwrap_or(body[i]));
            }
            let ends = next.is_some_and(|j: usize| kept[j]) && !(live && after);
            after |= kind(row(i)) != "message" && real(row(i));
            kept[i] = always_kept(row(i))
                || pinned.binary_search(&(body[i] as u64 + 1)).is_ok()
                || Some(i) == last
                || answer[i]
                || Some(i) == latest
                || going.contains(&body[i])
                || live
                    && (row(i)["word"] == "failed"
                        || asks(row(i))
                        || self.pending.contains(&body[i]))
                || retained(row(i), next.map(row), ends);
            if !matches!(kind(row(i)), "reasoning" | "compaction" | "group") {
                next = Some(i);
            }
        }
        let n = |i: usize| body[i] as u64 + 1;
        let shown = |i: &usize| kept[*i] && vis[*i];
        let kept_ns: Vec<u64> = (0..body.len()).filter(shown).map(n).collect();
        // A run that shows says its own steps; one of workers' lines alone has none to say yet.
        let stepped: BTreeSet<usize> = (0..body.len())
            .filter(|&i| vis[i] && !matches!(kind(row(i)), "reasoning" | "team" | "team_step"))
            .filter_map(|i| self.member.get(&body[i]).copied())
            .filter(|g| going.contains(g))
            .collect();
        let said = |i: usize| (self.member.get(&body[i])).is_some_and(|g| stepped.contains(g));
        let work = |i: usize| vis[i] && !kept[i] && real(row(i)) && !said(i);
        let shows = live && !quiet;
        // Its header sits over its first row, whatever that is, or where that will be, so none
        // comes late or moves.
        let first = body.first().map_or(items.len(), |&at| at) as u64 + 1;
        // Ended by a limit, it didn't fail: a turn with no Work to say so carries it itself.
        let failed = end.is_some_and(|(status, _)| status == "failed");
        let limited = failed && self.worked(&self.turns[o.at]);
        let fields = [
            ("limited", limited.then(|| json!(true))),
            ("kept", Some(json!(kept_ns))),
            ("workStart", live.then(|| json!(shows.then_some(first)))),
            (
                "liveFolds",
                live.then(|| json!(shows && (0..body.len()).any(work))),
            ),
        ];
        // Only its last reply, once settled, reads as its answer.
        let finals: Vec<(usize, bool)> = (0..body.len())
            .filter(|&i| kind(row(i)) == "message" && row(i)["role"] == "assistant")
            .filter(|&i| (row(i)["final"] == true) != (Some(i) == last))
            .map(|i| (body[i], Some(i) == last))
            .collect();
        let drew = last.and_then(|_| super::draw::plain((tail..body.len()).map(row)));
        // Where it began, before its clock skipped any idle gap.
        let skipped: u64 = o.idle.iter().map(|&(a, b)| b.saturating_sub(a)).sum();
        let began = o.started.saturating_sub(skipped);
        let mut folds: Vec<Value> = vec![];
        let settled = end.filter(|_| o.input && !quiet && !o.internal);
        if let Some((status, ended)) = settled {
            let free: Vec<usize> = (0..body.len()).filter(|&i| vis[i] && !kept[i]).collect();
            let drawn = |i: usize| vis[i] && !matches!(kind(row(i)), "reasoning" | "group");
            // Another session's message its agent took and had nothing to say to: the header says so,
            // over no work at all too, or the message looks ignored.
            let silent = status == "done"
                && kept_ns.is_empty()
                && rows[..start]
                    .iter()
                    .any(|&at| items[at]["origin"] == "peer");
            if silent || (0..body.len()).any(drawn) {
                // The header it showed live stays, over an empty span when nothing folds.
                let works = free.iter().any(|&i| real(row(i)));
                let b = free.last().filter(|_| works).map_or(first - 1, |&i| n(i));
                let wait = waited(&o.waits, began, ended);
                let denied = (0..body.len())
                    .filter(|&i| kind(row(i)) == "approval" && row(i)["decision"] == "denied")
                    .count()
                    + (o.denials.iter()).filter(|&&p| p >= o.from).count();
                let fold_kind = match status {
                    "cancelled" => "stopped",
                    "failed" if !limited => "failed",
                    _ => "work",
                };
                let mut fold = json!({"id": format!("work:{}", o.id), "kind": fold_kind,
                    "folded": [first, b],
                    "ms": (ended.saturating_sub(began)).saturating_sub(wait + waited(&o.idle, began, ended)),
                    "kept": kept_ns.iter().filter(|&&k| k <= b).collect::<Vec<_>>()});
                if wait > 0 {
                    fold["waitedMs"] = wait.into();
                }
                if denied > 0 {
                    fold["denied"] = denied.into();
                }
                if silent {
                    fold["silent"] = true.into();
                } else if o.silent && last.is_none() {
                    fold["waits"] = true.into();
                }
                if matches!(fold_kind, "stopped" | "failed") {
                    fold["openWhenLatest"] = true.into();
                }
                folds.push(fold);
            }
        }
        // "Stopped after" says how long it ran: its stop's line says it no more; with no fold, leave out waited time.
        let stop_line = (0..body.len())
            .rev()
            .find(|&i| vis[i] && kind(row(i)) == "line" && row(i)["ms"].is_u64())
            .map(|i| body[i]);
        let stop_ms = match (folds.last().filter(|f| f["kind"] == "stopped"), settled) {
            (Some(_), _) => Some(Value::Null),
            (None, Some(("cancelled", ended))) if o.waited > 0 => Some(
                ended
                    .saturating_sub(o.started)
                    .saturating_sub(o.waited)
                    .into(),
            ),
            _ => None,
        };
        let turn = &mut self.turns[o.at];
        let mut changed = false;
        for (k, v) in fields {
            match v {
                Some(v) if turn[k] != v => (turn[k], changed) = (v, true),
                None => changed |= (turn.as_object_mut()).is_some_and(|t| t.remove(k).is_some()),
                _ => {}
            }
        }
        if changed {
            self.changed_turns.insert(o.at);
        }
        for (at, want) in finals {
            self.items[at]["final"] = want.into();
            if let Some(drew) = drew.as_ref().filter(|_| want) {
                self.items[at]["drew"] = drew.clone().into();
            }
            self.changed_items.insert(at);
        }
        if settled.is_some() {
            self.made(o, &rows, last.map(|i| start + i));
        }
        if let (Some(at), Some(ms)) = (stop_line, stop_ms) {
            self.items[at]["ms"] = ms;
            self.changed_items.insert(at);
        }
        let (Some(head), Some(tail), Some((_, ended))) = (folds.first(), folds.last(), settled)
        else {
            return;
        };
        let (lo, hi) = (&head["folded"][0], &tail["folded"][1]);
        let (lo_n, hi_n) = (lo.as_u64().unwrap_or(0), hi.as_u64().unwrap_or(0));
        let work = json!({"turnId": o.id, "folded": [lo, hi], "kind": head["kind"],
            "ms": ended.saturating_sub(o.started).saturating_sub(o.waited),
            "kept": kept_ns.iter().filter(|&&k| k >= lo_n && k <= hi_n).collect::<Vec<_>>(),
            "denied": self.turns[o.at]["denied"], "folds": folds});
        self.put_work(work);
    }

    /// A turn done, or ended by a limit, which is no error of it [D51]: its block reads as worked.
    pub(super) fn worked(&self, t: &Value) -> bool {
        let limit =
            |r: &Value| r["turnId"] == t["id"] && kind(r) == "switch" && r["reason"] != "picked";
        t["status"] == "done" || t["status"] == "failed" && self.items.iter().any(limit)
    }

    /// A row hidden for itself: showing its quiet turn whole never shows it.
    pub(super) fn hide(&mut self, at: usize) {
        self.items[at]["hidden"] = true.into();
        let held = self.held.values_mut().map(|(o, _)| o);
        for o in self
            .open
            .iter_mut()
            .chain(held)
            .chain(self.ended.iter_mut())
        {
            o.quiet_hidden.remove(&at);
        }
    }

    /// A Work in place of its turn's, or a new one: either goes to the view again.
    pub(super) fn put_work(&mut self, work: Value) {
        match self.work.iter().position(|w| w["turnId"] == work["turnId"]) {
            Some(i) => {
                self.work[i] = work;
                self.sent_work = self.sent_work.min(i);
            }
            None => self.work.push(work),
        }
    }

    fn rows_of(&self, o: &Open) -> Vec<usize> {
        (o.from..self.items.len())
            .filter(|&at| self.items[at]["turnId"] == o.id.as_str())
            .collect()
    }

    /// A quiet turn hides whole, its rows hidden by quietness alone, never those hidden for
    /// themselves; any row the user should see shows it all. A summary or compaction turn stays
    /// quiet, its divider and the user's stop shown. A press on a mockup or a fresh start shows in
    /// any, and shows no more of it. Whether the turn is quiet.
    fn quieten(&mut self, o: &mut Open) -> bool {
        if o.quiet || o.internal {
            // Its own rows: those hidden for themselves stay as they are.
            let span: Vec<usize> = (self.rows_of(o).into_iter())
                .filter(|&at| at >= o.quiet_at)
                .filter(|at| self.items[*at]["hidden"] != true || o.quiet_hidden.contains(at))
                .collect();
            if !o.internal && o.quiet && span.iter().any(|&at| trigger(&self.items[at])) {
                self.show_quiet(o);
            }
            let mut moved = false;
            for &at in span.iter().filter(|_| o.quiet || o.internal) {
                let r = &self.items[at];
                let show = r["press"] == true
                    || fresh(r)
                    || o.internal
                        && (kind(r) == "compaction"
                            || kind(r) == "line" && r["reason"] == "stopped");
                if show != (r["hidden"] == true) {
                    continue;
                }
                if show {
                    o.quiet_hidden.remove(&at);
                    self.items[at].as_object_mut().map(|r| r.remove("hidden"));
                } else {
                    o.quiet_hidden.insert(at);
                    self.items[at]["hidden"] = true.into();
                }
                self.changed_items.insert(at);
                moved = true;
            }
            for &g in span.iter().filter(|_| moved) {
                if kind(&self.items[g]) == "group" {
                    self.recount(g);
                }
            }
        }
        let whole = o.internal || o.quiet && o.quiet_at <= o.from;
        if self.turns[o.at]["quiet"] != whole {
            self.turns[o.at]["quiet"] = whole.into();
            self.changed_turns.insert(o.at);
        }
        whole
    }
}

//! A turn's shape, worked out whole from its rows each time it changes, never kept up piece by
//! piece: whether it shows at all (a quiet turn), which rows stay shown, where its live "Working
//! for" starts, and once settled its folds, split at each steer: "Worked for", "Continued for",
//! "Stopped after" or "Failed after". Streamed text never changes it, so it never runs per token.

use super::{Open, Thread};
use serde_json::{Value, json};

fn kind(r: &Value) -> &str {
    r["kind"].as_str().unwrap_or("")
}

/// The user's own words taken mid-turn: a fold ends above it and the next starts below it.
fn steer(r: &Value) -> bool {
    kind(r) == "message" && r["role"] == "user" && r["steer"] == true && r["origin"] != "system"
}

/// A row above the turn's work that opens it: its message and the lines about the model or limit
/// it runs on. A worker's result is the first step of its wake turn's work [D151], never above it.
pub(super) fn opening(r: &Value) -> bool {
    match kind(r) {
        "message" => r["role"] == "user" && r["steer"] != true,
        "line" => matches!(
            r["reason"].as_str(),
            Some("model" | "limit-reset" | "retried")
        ),
        "switch" | "forked" => true,
        "notice" => r["reason"] == "untrusted",
        _ => false,
    }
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
        "mockup" | "a2ui" | "image" | "browser_handoff" | "shell" | "overnight" | "started"
        | "forked" | "peer" | "team_still" | "line" | "notice" | "switch" => true,
        _ => false,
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
        "mockup" | "a2ui" | "image" | "browser_handoff" | "shell" | "overnight" | "started"
        | "team" | "fileChange" => true,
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

/// An assistant reply that stays shown for what comes right after it, no work between.
fn retained(r: &Value, next: Option<&Value>) -> bool {
    let reply = kind(r) == "message" && r["role"] == "assistant" && r["commentary"] != true;
    let Some(n) = next.filter(|_| reply) else {
        return false;
    };
    let text = r["text"].as_str().unwrap_or("").trim();
    let len = text.chars().count();
    let cut = text.ends_with([':', '…']) || text.ends_with("...");
    match kind(n) {
        "question" | "approval" => asks_user(n),
        "mockup" | "a2ui" => true,
        "message" if steer(n) => !text.is_empty() && !(len < 40 && cut),
        "message" => n["role"] == "assistant" && (len >= 80 || text.contains('\n')) && !cut,
        _ => false,
    }
}

/// Where the user's waits fell inside `from..to`.
fn waited(waits: &[(u64, u64)], from: u64, to: u64) -> u64 {
    (waits.iter())
        .map(|&(a, b)| b.min(to).saturating_sub(a.max(from)))
        .sum()
}

impl Thread {
    /// The open turn and the blocks held for their helpers, once their shape changed.
    pub(super) fn project_live(&mut self) {
        if !std::mem::take(&mut self.dirty_proj) {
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
    }

    /// `o`'s rows as they show: live, or settled (`end`: its status and when it ended), when its
    /// final reply is marked and its folds go out as its Work, by turn id.
    pub(super) fn project(&mut self, o: &mut Open, end: Option<(&str, u64)>) {
        let rows: Vec<usize> = (o.from..self.items.len())
            .filter(|&at| self.items[at]["turnId"] == o.id.as_str())
            .collect();
        let quiet = self.quieten(o, &rows);
        let items = &self.items;
        let start = (rows.iter())
            .position(|&at| items[at]["hidden"] != true && !opening(&items[at]))
            .unwrap_or(rows.len());
        let body = &rows[start..];
        let row = |i: usize| &items[body[i]];
        let vis: Vec<bool> = (0..body.len()).map(|i| row(i)["hidden"] != true).collect();
        let cuts: Vec<usize> = (0..body.len())
            .filter(|&i| vis[i] && steer(row(i)))
            .collect();
        let tail = cuts.last().map_or(0, |&c| c + 1);
        let last = (end.and(o.answer).map(|n| n as usize - 1))
            .and_then(|at| (tail..body.len()).find(|&i| body[i] == at && vis[i]));
        let pinned = o.kept_till(u64::MAX);
        let mut kept = vec![false; body.len()];
        let mut next = None;
        for i in (0..body.len()).rev().filter(|&i| vis[i]) {
            kept[i] = always_kept(row(i))
                || pinned.contains(&(body[i] as u64 + 1))
                || Some(i) == last
                || retained(row(i), next.map(row));
            if !matches!(kind(row(i)), "reasoning" | "compaction" | "group") {
                next = Some(i);
            }
        }
        let n = |i: usize| body[i] as u64 + 1;
        let shown = |i: &usize| kept[*i] && vis[*i];
        let kept_ns: Vec<u64> = (0..body.len()).filter(shown).map(n).collect();
        // Its live "Working for" sits under its opening rows, at its first step or thought.
        let work = |i: usize| {
            let r = row(i);
            vis[i] && !kept[i] && (kind(r) != "message" && real(r) || r["commentary"] == true)
        };
        let live = end.is_none() && !quiet;
        let first = (0..body.len())
            .find(|&i| work(i) || vis[i] && matches!(kind(row(i)), "reasoning" | "group"))
            .filter(|_| live);
        let fields = [
            ("kept", Some(json!(kept_ns))),
            ("workStart", end.is_none().then(|| json!(first.map(n)))),
            (
                "liveFoldable",
                end.is_none()
                    .then(|| json!(live && (0..body.len()).any(work))),
            ),
        ];
        // Only its last reply, once settled, reads as its answer.
        let finals: Vec<(usize, bool)> = (0..body.len())
            .filter(|&i| kind(row(i)) == "message" && row(i)["role"] == "assistant")
            .filter(|&i| (row(i)["final"] == true) != (Some(i) == last))
            .map(|i| (body[i], Some(i) == last))
            .collect();
        // Where it began, before its clock skipped any idle gap.
        let skipped: u64 = o.idle.iter().map(|&(a, b)| b.saturating_sub(a)).sum();
        let began = o.started.saturating_sub(skipped);
        let sent = |i: usize| row(i)["sentAt"].as_u64().unwrap_or(began);
        let mut folds: Vec<Value> = vec![];
        let segs = cuts.len() + 1;
        let settled = end.filter(|_| o.input && !quiet && !o.internal);
        for k in (0..segs).filter(|_| settled.is_some()) {
            let (status, ended) = settled.unwrap_or_default();
            let s = if k == 0 { 0 } else { cuts[k - 1] + 1 };
            let e = cuts.get(k).copied().unwrap_or(body.len());
            let free: Vec<usize> = (s..e).filter(|&i| vis[i] && !kept[i]).collect();
            if !free.iter().any(|&i| real(row(i))) {
                continue;
            }
            let (a, b) = (free[0], free[free.len() - 1]);
            let from = if k == 0 { began } else { sent(cuts[k - 1]) };
            let to = cuts.get(k).map_or(ended, |&c| sent(c));
            let wait = waited(&o.waits, from, to);
            let lo = if k == 0 {
                o.from
            } else {
                body[cuts[k - 1]] + 1
            };
            let hi = cuts.get(k).map_or(usize::MAX, |&c| body[c] + 1);
            let denied = (s..e)
                .filter(|&i| kind(row(i)) == "approval" && row(i)["decision"] == "denied")
                .count()
                + (o.denials.iter()).filter(|&&p| p >= lo && p < hi).count();
            let fold_kind = match (status, k + 1 == segs) {
                ("cancelled", true) => "stopped",
                ("failed", true) if !self.worked(&self.turns[o.at]) => "failed",
                _ if k == 0 => "work",
                _ => "continued",
            };
            let id = match k {
                0 => format!("work:{}", o.id),
                _ => format!("work:{}:{k}", o.id),
            };
            let mut fold = json!({"id": id, "kind": fold_kind, "folded": [n(a), n(b)],
                "ms": (to.saturating_sub(from)).saturating_sub(wait + waited(&o.idle, from, to)),
                "kept": (a..=b).filter(shown).map(n).collect::<Vec<_>>()});
            if wait > 0 {
                fold["waitedMs"] = wait.into();
            }
            if denied > 0 {
                fold["denied"] = denied.into();
            }
            if matches!(fold_kind, "stopped" | "failed") {
                fold["openWhenLatest"] = true.into();
            }
            folds.push(fold);
        }
        // "Stopped after" says how long it ran: its stop's line says it no more.
        let stop_line = (folds.last())
            .filter(|f| f["kind"] == "stopped")
            .and_then(|_| {
                (0..body.len())
                    .rev()
                    .find(|&i| vis[i] && kind(row(i)) == "line" && row(i)["ms"].is_u64())
            })
            .map(|i| body[i]);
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
            self.changed_items.insert(at);
        }
        if let Some(at) = stop_line {
            self.items[at]["ms"] = Value::Null;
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

    /// A quiet turn hides whole, its rows hidden by quietness alone, never those hidden for
    /// themselves; any row the user should see shows it all. A summary or compaction turn stays
    /// quiet, its divider and the user's stop shown. Whether the turn is quiet.
    fn quieten(&mut self, o: &mut Open, rows: &[usize]) -> bool {
        if o.quiet || o.internal {
            // Its own rows: those hidden for themselves stay as they are.
            let span: Vec<usize> = (rows.iter().copied())
                .filter(|&at| at >= o.quiet_at)
                .filter(|at| self.items[*at]["hidden"] != true || o.quiet_hidden.contains(at))
                .collect();
            if !o.internal && span.iter().any(|&at| trigger(&self.items[at])) {
                o.quiet = false;
            }
            let mut moved = false;
            for &at in &span {
                let r = &self.items[at];
                let show = !o.quiet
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

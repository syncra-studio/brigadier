//! Opening a turn, the change lines that precede its message, and the line its end leaves.

use super::{Open, Thread};
use crate::adapters::s;
use crate::fold::Turn;
use serde_json::{Value, json};

impl Thread {
    /// A turn the user's Stop ended, however its agent ended it: the clean interrupt too; one its
    /// agent says ended well finished before the Stop took. One its host or agent dropped says
    /// so, a line that stays once another turn runs [D92].
    pub(super) fn turn_ended(&mut self, t: &Turn, item: &Value, outcome: &str, ts: u64) {
        if !matches!(outcome, "limited" | "unresumable") {
            self.end_limit();
        }
        if t.stopping && !(item["kind"] == "turn_end" && item["ok"] != false) {
            self.user_stopped(ts);
        } else if outcome == "interrupted" && t.delivered.is_some() && t.origin != "summary" {
            self.interrupted_line();
        } else if item["kind"] == "exited" && t.delivered.is_none() {
            // Its agent couldn't start: one line, the CLI's own words under it [D476].
            self.add(json!({"kind": "notice", "reason": "failed", "why": "start-failed", "cause": null, "text": self.startup.failed()}));
        }
        self.summary_ended(t);
    }

    pub(super) fn interrupted_line(&mut self) {
        if self.open.is_some() {
            self.kept_row(json!({"kind": "line", "reason": "interrupted"}));
        }
    }

    /// A turn its full window failed: its rebirth's divider follows, or the loop guard's line
    /// says it stopped [D88, D144]. True when that is all it shows.
    pub(super) fn full(&mut self, item: &Value) -> bool {
        if item["why"] != "context" {
            return false;
        }
        if !crate::rebirth::goes_on(&self.fold) {
            self.kept_row(json!({"kind": "line", "reason": "stalled"}));
        }
        true
    }

    /// A limit no switch took any more (a Stop, a new message): its row stays, as history.
    pub(super) fn end_limit(&mut self) {
        if let Some(at) = self.limit_row.take() {
            self.items[at]["state"] = "over".into();
            self.changed_items.insert(at);
        }
    }

    pub(super) fn limit_of(&self, turn: &str) -> Option<usize> {
        self.limit_row
            .filter(|&at| self.items[at]["turnId"] == turn)
    }

    /// The same limit said again in its turn, or on a silent turn right after it with no visible
    /// rows between: one row, its latest words and reset time [D74].
    pub(super) fn limit_again(&mut self, item: &Value, kind: &str, turn: &str, ts: u64) -> bool {
        let Some(at) = self.limit_row else {
            return false;
        };
        let why = if item["credits"] == true {
            "credits"
        } else {
            reason(Some(kind))
        };
        let acc = self
            .fold
            .accounts
            .get(&self.fold.backend)
            .map_or("", String::as_str);
        let same_turn = self.items[at]["turnId"] == turn;
        let same_side = self.items[at]["backend"] == self.fold.backend.as_str()
            && self.items[at]["account"] == acc
            && (self.items[at]["reason"] == why || why == "credits")
            && !self.items.iter().skip(at + 1).any(|r| r["hidden"] != true);
        if !same_turn && !same_side {
            return false;
        }
        if !same_turn {
            self.failed = Some(turn.into());
        }
        if item["message"].as_str().is_some_and(|s| !s.is_empty()) {
            self.items[at]["text"] = item["message"].clone();
        }
        if why == "credits" {
            self.items[at]["reason"] = "credits".into();
        }
        (self.items[at]["state"], self.items[at]["error"]) = ("limit".into(), Value::Null);
        if let Some(r) = item["resets"].as_u64() {
            (self.items[at]["resets"], self.reset_at) = (r.into(), (r > ts).then_some(r));
        }
        self.changed_items.insert(at);
        true
    }

    /// An automatic switch that couldn't happen: its limit's row says so, with Try again [D51].
    pub(super) fn switch_failed(&mut self, item: &Value) {
        let Some(at) = self.limit_row else { return };
        let r = &mut self.items[at];
        (r["state"], r["automatic"], r["error"], r["to"]) = (
            "failed".into(),
            true.into(),
            item["message"].clone(),
            item["to"].clone(),
        );
        self.changed_items.insert(at);
    }

    pub(super) fn new_turn(&mut self, t: &Turn, ts: u64) {
        let at = self.turns.len();
        self.turns.push(
            json!({"id": t.id, "status": "running", "startedAt": ts, "endedAt": null,
            "backend": t.backend, "waitingSince": null, "waitedMs": 0, "quiet": t.quiet, "summary": t.origin == "summary"}),
        );
        self.changed_turns.insert(at);
        self.open = Some(Open {
            id: t.id.clone(),
            backend: t.backend.clone(),
            at,
            from: self.items.len(),
            started: ts,
            input: true,
            answer: None,
            group: None,
            groups: 0,
            asked: None,
            wait: None,
            waited: 0,
            waits: vec![],
            idle: vec![],
            kept: vec![],
            answers: Default::default(),
            denials: vec![],
            stop: (None, false),
            stop_from: None,
            quiet: t.quiet,
            quiet_at: self.items.len(),
            internal: matches!(t.origin.as_str(), "summary" | "compact"),
            quiet_hidden: Default::default(),
            joins: None,
            after: None,
            spoke: false,
        });
    }

    /// The agent's reply: it grows in one row as it's written, and its whole text, or its turn's
    /// end (kind ""), finishes that row, same id [D147].
    pub(super) fn said(&mut self, item: &Value, kind: &str, ts: u64) {
        let Some(item) = self.shows(item, kind) else {
            return;
        };
        let item = item.as_ref();
        // The carry-on's text goes on in the reply its turn's stop cut mid-way: that row streams again [D124, D154].
        let joins = self.open.as_ref().and_then(|o| o.joins.as_ref());
        if let Some((n, ..)) = joins.filter(|_| !kind.is_empty() && self.streaming.is_none()) {
            self.streaming = Some(*n as usize - 1);
            self.items[*n as usize - 1]["streaming"] = (kind == "text_delta").into();
        }
        if self.drafted(item, kind, ts) {
            return;
        }
        if let Some(at) = self.streaming {
            let after = self.open.as_ref().and_then(|o| o.after.clone());
            let joins = (self.open.as_mut())
                .and_then(|o| o.joins.as_mut())
                .filter(|(n, ..)| *n as usize == at + 1);
            let row = &mut self.items[at];
            match (kind, joins) {
                ("text_delta", Some((_, cut, so_far))) => {
                    so_far.push_str(s(item, &["text"]));
                    row["text"] = super::subagents::joined(cut, so_far).into();
                }
                ("text_delta", None) => {
                    let piece = s(item, &["text"]);
                    if let Some(Value::String(text)) = row.get_mut("text") {
                        text.push_str(piece);
                    } else {
                        row["text"] = piece.into();
                    }
                }
                (_, joins) => {
                    // A reply cut off before its whole text came keeps what was written.
                    if kind == "text" {
                        let text = &(after.unwrap_or_default() + s(item, &["text"]));
                        let text = joins.map_or(text.into(), |(_, cut, _)| {
                            super::subagents::joined(cut, text)
                        });
                        (row["text"], row["sentAt"]) = (text.into(), ts.into());
                        if let Some(o) = self.open.as_mut() {
                            o.joins = None;
                        }
                    }
                    row["streaming"] = false.into();
                    // Said on the way (Codex's commentary): never its turn's answer, it folds.
                    if item["commentary"] == true {
                        row["commentary"] = true.into();
                    }
                    self.streaming = None;
                    if let Some(o) = self
                        .open
                        .as_mut()
                        .filter(|o| item["commentary"] == true && o.answer == Some(at as u64 + 1))
                    {
                        o.answer = None;
                    }
                    if let Some(o) = self.open.as_mut() {
                        o.after = None;
                    }
                }
            }
            self.changed_items.insert(at);
            return;
        }
        // An empty message, as Codex sends one after a send-back's reply, is no row.
        if kind.is_empty() || (kind == "text" && s(item, &["text"]).trim().is_empty()) {
            return;
        }
        self.break_group();
        let streaming = kind == "text_delta";
        let mut row = json!({"kind": "message", "role": "assistant", "text": item["text"],
            "streaming": streaming, "sentAt": ts});
        if item["commentary"] == true {
            row["commentary"] = true.into();
        }
        let at = self.add(row);
        self.streaming = streaming.then_some(at);
        // The turn's answer is its last text, unless its CLI marks that text as said on the way
        // (Codex's commentary) or its turn as having none (Claude's empty result) [D6]. A quiet
        // wake's hidden text never takes the answer from the block's real reply [D329], nor does a
        // wake only the lead sees ever leave one, whatever row of it shows.
        let leads = |t: &Turn| t.quiet && t.origin.starts_with("result:asks:");
        let lead = self.fold.turn.as_ref().is_some_and(leads);
        let words = |o: &&mut Open| item["commentary"] != true && !lead && o.own_words();
        if let Some(o) = self.open.as_mut().filter(words) {
            o.answer = Some(at as u64 + 1);
        }
    }

    pub(super) fn open_turn(&mut self, t: &Turn, ts: u64) {
        self.shown.insert(t.id.clone());
        if t.origin == "summary" {
            return self.summary_opened(t, ts);
        }
        self.settle_unwoken(false, ts);
        // A turn no one sent, or a worker's result, while a turn is held for its helpers, or right
        // after they ended: the agent woke for them, and carries that block on [D106, D118, D151].
        // So does the input that carries on a turn Brigadier cut [D108, D124]. Only a wake
        // rejoins a held turn; any new user or peer turn settles held turns first.
        let hides = |t: &Value| t["summary"] == true || t["quiet"] == true;
        let last = (self.held.values().map(|(o, _)| o.at).max())
            .filter(|&at| self.turns[at + 1..].iter().all(hides))
            .and_then(|at| self.turns[at]["id"].as_str().map(String::from));
        let cut = (last.as_ref())
            .and_then(|id| self.held.get(id))
            .is_some_and(|(o, _)| o.cut());
        // Only wakes (subagent/worker/system wake or a Brigadier cut carry-on) rejoin a held turn;
        // a user or peer message settles it first. A worker's quiet ask leaves it be, its wakes too.
        let asks = t.origin.starts_with("result:asks:");
        let wakes = (matches!(t.origin.as_str(), "agent" | "system")
            || t.origin.starts_with("result:") && !asks)
            && (t.switch.is_null() || (cut && t.origin == "system"));
        // Resume after the user's Stop is a block of its own under the stopped one, which stays as it
        // ended, as the next message after a stop is in any CLI [D693]. The agent waking on its own,
        // for a command it left running that ended after its block folded, carries that block on: no
        // new block without the user's words [D117, D179].
        // Brigadier's resume once the network is back, or after a death nobody chose: its own
        // block, the failed or interrupted row saying it carried on [D339, D58].
        let died = t.origin == "system" && t.text == crate::send::DIED;
        let reconnect = died || (t.origin == "system" && t.text == crate::send::RECONNECT);
        let row = if died { "interrupted" } else { "failed" };
        let failed = || self.items.iter().rposition(|i| i["reason"] == row);
        if let Some(at) = reconnect.then(failed).flatten() {
            self.items[at]["resumed"] = true.into();
            self.changed_items.insert(at);
        }
        let resume = reconnect || t.origin == "system" && t.text == crate::send::RESUME;
        // A message the last turn showed but its CLI took in only as its next turn (a steer after
        // its last step, Claude's ⌘Enter split) goes on in that block, its bubble already there [D75, D73].
        let carried = self.cids.contains(&t.id);
        let resumed = self.carries(t, carried);
        let resuming = resumed.is_some();
        let held = last
            .filter(|_| wakes && !resuming)
            .and_then(|id| self.held.remove(&id));
        match resumed.or(held.map(|(o, _)| o)) {
            // Carried on by another agent, the turn is that agent's now [D124].
            Some(mut o) => {
                let block = o.id.clone();
                o.backend.clone_from(&t.backend);
                // A worker's ask its parent answers stays out of the block it carries on [D329].
                if t.quiet && !o.quiet {
                    o.quiet_at = self.items.len();
                }
                o.quiet = t.quiet;
                self.turns[o.at]["backend"] = t.backend.clone().into();
                if resuming {
                    self.skip_idle(&mut o, ts);
                }
                o.woke();
                self.rejoin(o);
                self.end_wait(ts); // its worker's, as it works again
                // Its reply may go on in the row its cut left mid-way [D124].
                let joins = self.open.as_ref().and_then(|o| o.joins.as_ref());
                let from = joins.map_or(self.items.len(), |j| j.0 as usize - 1);
                // A result's reply is its own, never the answer of the wake whose block it goes on in.
                let on = !(resuming && t.origin.starts_with("result:"));
                self.starts.push((t.id.clone(), block, from, on));
            }
            None => {
                (!asks).then(|| self.settle_held_all());
                self.new_turn(t, ts);
                let start = (t.id.clone(), t.id.clone(), self.items.len(), false);
                self.starts.push(start);
            }
        }
        // A model picked for the same agent between turns; another agent's is the switch row's [D129].
        let model = t
            .model
            .as_ref()
            .or_else(|| self.fold.models.get(&t.backend))
            .cloned()
            .unwrap_or_default();
        // One sent mid-turn runs on the setup the child kept, which says nothing of a pick.
        if !t.mid {
            if !model.is_empty() {
                let ran = self.ran.replace((t.backend.clone(), model.clone()));
                let moved = ran.filter(|(b, m)| *b == t.backend && *m != model);
                if let Some((_, from)) = moved.filter(|_| t.switch.is_null()) {
                    self.add(json!({"kind": "line", "reason": "model", "why": "changed", "from": from, "to": model}));
                }
            }
            // A model of this agent picked mid-turn: live till the next turn draws a row [D241].
            if let Some(at) = self.pick_row.take_if(|a| self.items[*a]["kind"] == "line") {
                self.set_switching(Some(at));
            }
        }
        // A rebirth shows as one divider, its message under it; a cut another turn beat fails, a pick's ends done [D88, D112, D203].
        // Routine silent skeleton renewals stay invisible unless they are closing an open cut/compaction divider.
        let silent = t.switch["silent"] == true && self.cutting.is_none();
        let rebirth = matches!(t.switch["why"].as_str(), Some("rebirth" | "cut")) && !silent;
        if let Some(at) = self.cutting.take_if(|_| !rebirth && !t.quiet) {
            let picked = t.switch["fresh"] == true;
            self.items[at]["progress"] = if picked { "done" } else { "failed" }.into();
            self.changed_items.insert(at);
        }
        if rebirth {
            self.end_limit();
            // Drawn at its cut, or sent again after a crash: its divider runs again, never a second one
            // [D54, D203]. One that finished, or that a later message followed, is an older cut's.
            let again = self.cutting.take().or_else(|| {
                let retry = t.retry_of.as_ref()?;
                let at = (self.items.iter()).rposition(|i| i["kind"] == "compaction")?;
                let row = &self.items[at];
                let own = row["turnId"] == retry.as_str()
                    || !self
                        .items
                        .iter()
                        .skip(at + 1)
                        .any(|i| i["kind"] == "message");
                (row["progress"] != "done" && own).then_some(at)
            });
            if let Some(at) = again {
                self.items[at]["progress"] = "running".into();
                self.changed_items.insert(at);
            } else {
                // Where the cut fell: it folds with the steps around it, as any step does [D170].
                self.break_group();
                self.add(json!({"kind": "compaction", "summary": null, "progress": "running"}));
            }
            self.reborn = Some(again.unwrap_or(self.items.len() - 1));
            if t.origin == "system" {
                return;
            }
        } else if let Some(note) = t.switch["note"].as_str() {
            // The kit's switch shape (D133); `text` is the whole note, for logs from before it.
            let sw = &t.switch;
            let named = sw["to"].get("name").unwrap_or(&sw["to"]["model"]);
            // A picked agent's row was drawn at its pick [D76].
            let picked = (sw["why"] == "picked")
                .then(|| self.pick_row.take())
                .flatten();
            // Live till the new model's first output, but a pick made idle was done at once [D125, D241].
            let live = picked.is_none_or(|at| self.items[at]["state"] != "switched");
            let state = if live { "switching" } else { "switched" };
            // Its agent by its logo, then its login where the switch named one, then model and
            // effort (D133, D231); `to` is "login (Agent)" or the agent alone (switching.rs).
            let to_b = sw["to"]["backend"].as_str().unwrap_or("");
            // Another login picked names it too, as a limit's switch does [D226].
            let (agent, login) = super::pick::named(to_b, sw["to_label"].as_str().unwrap_or(""));
            let switched = json!({"state": state, "text": note, "from": sw["from_label"],
                "to": sw["to_label"], "model": named, "handoff": sw["fresh"],
                "automatic": sw["auto"], "moved": sw["moved"], "connections": sw["connections"], "error": null,
                "agent": agent, "toBackend": to_b, "effort": sw["to"]["effort"], "login": login});
            picked.is_some().then(|| self.end_limit());
            if picked.is_none()
                && self.fold.picked.is_none()
                && let Some(p) = self.pick_row.take_if(|p| self.items[*p]["state"] == "next")
            {
                self.items[p]["hidden"] = true.into();
                self.changed_items.insert(p);
            }
            let at = picked.or_else(|| self.limit_row.take()).unwrap_or_else(|| {
                self.add(json!({"kind": "switch", "reason": reason(sw["why"].as_str())}))
            });
            self.reset_at = None;
            for (k, v) in switched.as_object().unwrap() {
                self.items[at][k] = v.clone();
            }
            self.changed_items.insert(at);
            self.set_switching(live.then_some(at));
            // A worker's result or a peer's message a pick waited for still draws its row [session-design-research D99].
            let result = t.origin.starts_with("result:");
            let peer = t.origin.starts_with("peer:");
            if t.origin != "user" && !result && !peer && t.parts["brief"] != true {
                return;
            }
        } else {
            let visible = (t.origin.starts_with("result:") && !asks)
                || (t.cid.is_some() && !carried && !t.quiet && t.parts["handoff"] != true);
            let reset = self.reset_at.filter(|&at| at <= ts);
            if visible
                || reset.is_some()
                || resume
                || (t.origin == "system" && t.text == crate::reset::LIMIT_RESET)
            {
                self.end_limit();
            }
            if let Some(at) = reset {
                self.reset_at = None;
                // Brigadier's own carry-on at the reset says so on that line, with when it went [C34, C54].
                let carried = (t.origin == "system").then_some(ts);
                self.add(
                    json!({"kind": "line", "reason": "limit-reset", "at": at, "carried": carried}),
                );
            }
        }
        // Brigadier's words carrying on a cut or stopped turn are no row: its steps flow on in that block [D124, D693].
        if (cut && wakes || resuming || resume) && t.origin == "system" {
            return;
        }
        // A message sent again in place of a failed attempt says so before it [D487, D492].
        let replaced = (t.retry_of.as_ref()).is_some_and(|cid| !self.cids.contains(cid));
        if replaced && (t.origin == "user" || t.parts["brief"] == true) {
            self.add(json!({"kind": "line", "reason": "retried"}));
        }
        // A worker's result is its block's first row. A tab handed back wakes its agent
        // with words its handoff row already shows: no bubble.
        if let Some(rest) = t.origin.strip_prefix("result:") {
            self.result_row(rest, &t.id, ts, t.ts);
        } else if t.cid.is_some() && !carried && !t.quiet && t.parts["handoff"] != true {
            let origin = if t.origin == "user" { "user" } else { "system" };
            let peer = t.origin.strip_prefix("peer:");
            let mut row = match peer {
                Some(from) => Self::peer_item(from, &t.text, t.ts, &t.id.clone().into()),
                None => {
                    json!({"kind": "message", "role": "user", "text": t.text, "streaming": false,
                    "origin": origin, "sentAt": t.ts, "cid": t.id, "files": t.parts["files"], "draft": t.parts})
                }
            };
            // A `!` command's report: its Shell row says it, unless other rows came between [D316].
            if t.parts["shell"].is_string() {
                let last = self.items.iter().rfind(|i| i["hidden"] != true);
                if last.is_some_and(|i| i["cmd"] == t.id.as_str()) {
                    row["origin"] = "system".into();
                }
            }
            self.add(row);
        }
    }
}

/// A switch row's reason, from the status fold's: a usage limit, a resume the agent refused, or
/// another agent the user picked [D129].
pub(super) fn reason(why: Option<&str>) -> &'static str {
    match why {
        Some("unresumable") => "unresumable",
        Some("picked") => "picked",
        _ => "usage-limit",
    }
}

impl Thread {
    /// Setup sits under its launch's input, first in its turn [D70].
    pub fn sync_setup(&mut self, setup: Value, alive: bool) {
        let (mut setup, cid) = self.startup.sync(setup, alive);
        // Its CLI's launch is logged just after the message: until then it's the newest turn's [D85].
        let newest = || {
            self.turns.last()?["id"]
                .as_str()
                .and_then(|t| self.first_rows.get(t))
                .copied()
        };
        let at = (cid.and_then(|cid| self.first_rows.get(cid).copied()))
            .or(self.setup_at)
            .or_else(|| cid.is_none().then(newest).flatten())
            .filter(|&at| at < self.items.len() && setup.is_object());
        if setup.is_object() {
            setup["after"] = at.map_or(Value::Null, |at| self.items[at]["id"].clone());
        }
        self.setup_changed |= setup != self.setup;
        self.setup = setup;
        if let Some(at) = at {
            self.setup_work(at);
        }
    }

    /// The turn a worktree was made for has a work block even with nothing else in it, so the
    /// worktree's row folds into it [D85]: added once that turn is done.
    pub(super) fn setup_work(&mut self, at: usize) {
        let row = &self.items[at];
        let (n, turn) = (row["n"].as_u64().unwrap_or(0), row["turnId"].clone());
        let Some(t) = self
            .turns
            .iter()
            .find(|t| t["id"] == turn && self.worked(t))
        else {
            return;
        };
        // A turn held for its subagents gets its block when the last ends, timed then.
        if self.work.iter().any(|w| w["turnId"] == turn)
            || turn.as_str().is_some_and(|t| self.held.contains_key(t))
        {
            return;
        }
        let at = |k: &str| t[k].as_u64().unwrap_or(0);
        let ms = at("endedAt")
            .saturating_sub(at("startedAt"))
            .saturating_sub(at("waitedMs"));
        // Nothing of the turn's own folds: the empty span after its input.
        let fold = json!({"id": format!("work:{}", turn.as_str().unwrap_or("")), "kind": "work",
            "ms": ms, "folded": [n + 1, n], "kept": []});
        self.put_work(
            json!({"turnId": turn, "ms": ms, "folded": [n + 1, n], "kept": [],
            "denied": t["denied"], "kind": "work", "folds": [fold]}),
        );
    }
}

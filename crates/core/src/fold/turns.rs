//! How a turn ends, and the files its edit steps changed, what opens the panel the first time
//! [D1023]: an edit counts once it ended well, or when the backend's own record lists it.

use super::Fold;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default, Serialize, Deserialize, Clone)]
pub struct Turn {
    /// Its agent's own safety check gave no verdict: it asks the user till it ends [D455].
    #[serde(default)]
    pub unchecked: bool,
    /// Stable for the turn's life: its first input's cid, or `a<n>` for one the agent started.
    #[serde(default)]
    pub id: String,
    pub cid: Option<String>,
    pub origin: String,
    pub backend: String,
    pub text: String,
    /// The composer's draft it was sent as, chips and files; Null for plain text [D109, D127].
    #[serde(default)]
    pub parts: Value,
    pub retry_of: Option<String>,
    /// Why it failed, by the adapter's cause ("context": its window filled) [D98].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub why: Option<String>,
    /// The model recorded in this turn’s own setup, including the first input.
    #[serde(default)]
    pub model: Option<String>,
    /// The account or agent switch this input continues, as logged with it [D51].
    #[serde(default)]
    pub switch: Value,
    pub ts: u64,
    pub delivered: Option<u64>,
    pub began: bool,
    /// Its agent printed more than errors: it may have read its message.
    #[serde(default)]
    pub printed: bool,
    pub tools: BTreeSet<String>,
    /// When the earliest of its open tools started, or with none open the last one ended (ms).
    #[serde(default)]
    pub tools_since: u64,
    /// When its first tool started (ms); 0 before any.
    #[serde(default)]
    pub first_tool: u64,
    pub question: Option<String>,
    /// Requests waiting on the user (approvals and questions), by the id their CLI gave them.
    #[serde(default)]
    pub asks: BTreeMap<String, Value>,
    /// The user asked it to stop: however its turn ends, it was stopped.
    #[serde(default)]
    pub stopping: bool,
    /// Who stopped it (user, rebirth, stall): its end's reason, as a process stop's is.
    #[serde(default)]
    pub stop_by: Value,
    /// Logged, then its owner died before delivering it; `died`: of a crash nobody chose [D54].
    pub orphaned: bool,
    #[serde(default)]
    pub died: bool,
    /// How long it waited on an answer (ms), and since when its open asks wait.
    #[serde(default)]
    pub waited: u64,
    #[serde(default)]
    pub asked_at: u64,
    /// Its input starts a child that no `spawned` record has named yet.
    #[serde(default)]
    pub spawning: bool,
    /// Its input came while another turn ran: no clean boundary of its own.
    #[serde(default)]
    pub mid: bool,
    /// The messages it took in after its first, by cid: steers, and waiting ones its CLI took [D75 T1].
    #[serde(default)]
    pub joined: Vec<String>,
    /// Its place in the CLI's own record, for a rewind: first entry, latest entry.
    #[serde(default)]
    pub start: Option<String>,
    #[serde(default)]
    pub end: Option<String>,
    /// The CLI's own retry, as logged with its time: shown while nothing came after it [D487].
    #[serde(default)]
    pub retry: Value,
    /// The CLI holds its reply for extra safety checks, until it says it let it go [D487].
    #[serde(default)]
    pub checking: bool,
    /// A thought it began and its CLI doesn't stream is open: its silence is work, till its next output.
    #[serde(default)]
    pub thinking: bool,
    /// The files its edit steps changed: an edit counts once it ended well, or when the backend's
    /// own record lists it [D1023]. `editing` holds each edit step still open, by its id.
    #[serde(default)]
    pub edited: BTreeSet<String>,
    #[serde(default)]
    pub editing: BTreeMap<String, Vec<String>>,
    /// It did something new: an edit, a tool call or to-do list not made since the last message,
    /// or a reply: text its turn ended on, the rebirth guard's progress [D144].
    #[serde(default)]
    pub moved: bool,
    /// A message of its agent's is under way: a reply if its turn ends there, so no cut comes
    /// mid-message [D144].
    #[serde(default)]
    pub replying: bool,
    /// The agent's own output for it: a reply, a step, a thought or an ask.
    #[serde(default)]
    pub said: bool,
    /// The text since its last step: the reply it ends on.
    #[serde(default)]
    pub reply: String,
    /// Its parent's turn woken by a worker's ask, till the user's own words join it: the user never
    /// sees it, so it leaves no mark, unread or notice [D119].
    #[serde(default)]
    pub quiet: bool,
    /// The user's own message to a worker, in its tab or by its To chip, not a turn its parent
    /// asked for: its asks are the user's [D293, D305].
    #[serde(default)]
    pub direct: bool,
    /// The user's: they started it, their words joined it, or it carries such a turn on.
    #[serde(default)]
    pub users: bool,
    /// It took a worker's result in, by a wait or with its message, or a subagent's end it didn't
    /// start came in it: its end has dealt with it [D48].
    #[serde(default)]
    pub took: bool,
    /// The strip's row, waiting in its agent's own inbox till its receipt [D65 Q19].
    #[serde(default)]
    pub inbox: bool,
    /// Opened only for an ask a subagent made while its parent's ended turn was held for it: it
    /// lasts while that ask waits, and leaves no end of its own [D118, D131].
    #[serde(default)]
    pub held: bool,
    /// One its CLI started on its own, as its background work ended: the turn it carries on, the
    /// one that ended before it or the one that one carried on [D118].
    #[serde(default)]
    pub of: String,
    /// The workers it messaged: the result that woke it doesn't end its wait on these.
    #[serde(default)]
    pub messaged: BTreeSet<String>,
}

/// One end of a turn: its own, or that of a wake its CLI carried it on in.
#[derive(Default, Serialize, Deserialize, Clone)]
pub struct End {
    /// When (ms).
    pub at: u64,
    pub how: String,
    /// The turn's own id, or the wake's.
    pub id: String,
    /// When that one began (ms).
    pub began: u64,
    /// Why it failed (`Turn::why`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub why: Option<String>,
    /// Who stopped it, for one that was stopped: "user", "pause", "stall", "overnight"…
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by: Option<String>,
    /// The paths its edit steps confirm they changed, as the steps named them (`Runs::agent`'s share).
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub edited: BTreeSet<String>,
}

/// The paths a FileChange list names.
pub(super) fn paths_of(changes: &Value) -> Vec<String> {
    (changes.as_array().into_iter().flatten())
        .filter_map(|c| c["path"].as_str().map(String::from))
        .collect()
}

/// How long a thought its CLI doesn't stream reads as work: one was seen silent for 3 minutes, so a
/// CLI hung mid-thought still shows stalled, only later than its stall time.
const THINK_MS: u64 = 600_000;

impl Turn {
    /// Whether this much silence (ms) is a thought still under way.
    pub fn thinks(&self, silence: u64) -> bool {
        self.thinking && silence < THINK_MS
    }

    /// The turn it reports in: its own, or for a wake, the one it carries on.
    pub fn report(&self) -> &str {
        if self.origin == "agent" {
            &self.of
        } else {
            &self.id
        }
    }

    /// Its agent's output of this kind. A message is under way from the reading that opens it
    /// (Claude's), or else its first words, until a step: it may be the reply that ends the turn.
    /// A reading that follows a step (Codex's, OpenCode's) leaves a safe point to cut at [D486].
    pub(super) fn output(&mut self, kind: &str, item: &Value) {
        match kind {
            "context" if item["opens"] == true => self.replying = true,
            "text" | "text_delta" | "reasoning" | "reasoning_delta" => self.replying = true,
            "tool" | "tool_done" | "question" | "approval" | "plan" => self.replying = false,
            _ => {}
        }
        match kind {
            "text" if !self.reply.is_empty() => self.reply += "\n\n",
            "tool" | "question" | "approval" | "plan" => self.reply.clear(),
            _ => {}
        }
        self.thinking = kind == "thinking";
        if kind == "text" {
            self.reply += item["text"].as_str().unwrap_or("");
        }
        // Its first cause stays: a CLI's error message says it, its bare result after it doesn't [D339].
        if kind == "failed" && self.why.as_deref().is_none_or(str::is_empty) {
            self.why = item["why"].as_str().map(String::from);
        }
        let what = [
            "text",
            "text_delta",
            "tool",
            "reasoning",
            "reasoning_delta",
            "question",
            "approval",
            "plan",
            "compaction",
        ];
        self.said |= what.contains(&kind);
    }

    /// A tool began: it's open until its end, and an edit's paths wait for it. `again`: plumbing, or
    /// a call made before since the last message.
    pub(super) fn tool_started(&mut self, item: &Value, ts: u64, again: bool) {
        if self.tools.is_empty() {
            self.tools_since = ts;
        }
        if self.first_tool == 0 {
            self.first_tool = ts;
        }
        self.moved |= item["step"] == "edit" || !again;
        self.tools
            .insert(item["id"].as_str().unwrap_or_default().into());
        self.edit_started(item);
    }

    /// An edit step began: its paths, from its changes or else its input, wait for its end.
    fn edit_started(&mut self, item: &Value) {
        if item["step"] != "edit" {
            return;
        }
        let mut paths = paths_of(&item["changes"]);
        match item["input"].as_str() {
            Some(input) if paths.is_empty() && !input.is_empty() => paths.push(input.into()),
            _ => {}
        }
        let id = item["id"].as_str().unwrap_or_default().to_string();
        self.editing.insert(id, paths);
    }

    /// An edit step ended: its paths count if it went well.
    pub(super) fn edit_done(&mut self, item: &Value) {
        let paths = self.editing.remove(item["id"].as_str().unwrap_or_default());
        if item["ok"] == true {
            let ended = paths
                .into_iter()
                .flatten()
                .chain(paths_of(&item["changes"]));
            self.edited.extend(ended);
        }
    }
}

/// The worker a result (`<how>:<worker>[:…]`) ends the wait on; none for its ask, which ends
/// nothing [D121], one that came while a later task of its worker was `open`, or one whose worker's
/// work left running `wakes` it: a wait till then is `over`'s to say.
pub(super) fn result_of(said: &str) -> Option<&str> {
    let (how, wid) = said.split_once(':').unwrap_or(("finished", said));
    let on = said.ends_with(":open") || said.ends_with(":wakes");
    (how != "asks" && !on).then(|| wid.split(':').next().unwrap_or(wid))
}

impl Fold {
    /// How `turn` last ended, itself or in a wake.
    pub fn end(&self, turn: &str) -> Option<&End> {
        self.ends.get(turn).and_then(|e| e.last())
    }

    /// A message a running turn sent its own worker holds that turn open as its start does: it
    /// reports back too.
    pub(super) fn messaged(&mut self, item: &Value) {
        let to = item["to"].as_str().filter(|_| item["worker"] == true);
        if let (Some(to), Some(t)) = (to, self.turn.as_mut()) {
            t.messaged.insert(to.into());
            self.workers.insert(to.into());
        }
    }

    /// A `worker` note: one a running turn started holds that turn open; its end, its stop (its
    /// result `held` for the parent's next turn), or the result its parent's own `wait` or next
    /// message took, lets go [D151, D3009, D314].
    pub(super) fn worker(&mut self, item: &Value) {
        let ids = item["ids"].as_array().into_iter().flatten();
        match item["phase"].as_str() {
            Some("started") if !self.turn.is_none() => {
                self.workers.extend(item["id"].as_str().map(String::from));
            }
            Some("ended" | "still" | "held") => ids.filter_map(Value::as_str).for_each(|w| {
                self.workers.remove(w);
            }),
            Some("result") => {
                // Only a take's note, never a review's for the work it reviewed; no ask's [D48, D115].
                if let Some(t) = self.turn.as_mut().filter(|_| item["took"] == true) {
                    t.took = true;
                }
                if let Some(w) = item["result"].as_str().and_then(result_of) {
                    self.workers.remove(w);
                }
            }
            _ => {}
        }
    }

    /// Whether its answered turn's block is still open on its own live CLI subagents. Independent
    /// background workers live in their own sessions and strip, so they don't hold the lead's
    /// completed turn open or queue new user messages behind them.
    /// A wake one of them started, on its way, holds it too, unless the user, a Pause or its lead stopped it.
    pub fn holding(&self, child: bool, _over: impl Fn(&str) -> bool) -> bool {
        let halted = self.last.as_ref().is_some_and(|l| {
            l["outcome"] == "stopped"
                && matches!(l["reason"].as_str(), Some("user" | "pause" | "lead"))
        });
        self.turn.is_none()
            && child
            && !halted
            && (!self.agents.is_empty() || self.pending.due_now())
    }

    /// One logged item, and the time its turn waits on an answer, which a worker's measured
    /// time leaves out [D2032].
    pub fn push(&mut self, item: &Value) {
        (self.closed_now, self.joined_now) = Default::default();
        let ts = item["ts"].as_u64().unwrap_or(0);
        let before = (self.turn.as_ref()).map(|t| (t.id.clone(), t.asks.is_empty()));
        self.take(item);
        if let Some(t) = self.turn.as_mut() {
            let was = before.filter(|b| b.0 == t.id).is_none_or(|b| b.1);
            match (was, t.asks.is_empty()) {
                (true, false) => t.asked_at = ts,
                (false, true) => t.waited += ts.saturating_sub(t.asked_at),
                _ => {}
            }
        }
    }

    /// Its CLI's usage report, for the store [D2039].
    pub(super) fn usage(&mut self, item: &Value, ts: u64) {
        let account = self
            .accounts
            .get(&self.backend)
            .cloned()
            .unwrap_or_default();
        self.limits = Some(json!({"backend": self.backend, "account": account,
            "limits": item["limits"], "at": ts}));
    }

    /// A limit, a sign-in it needs, or a resume its CLI refused: the turn ends so.
    pub(super) fn limited(&mut self, kind: &str, item: &Value, ts: u64) {
        let message = item["message"].as_str().unwrap_or("").to_string();
        match kind {
            "limited" => {
                self.limit = Some(message);
                self.credits = item["credits"] == true;
                // A second limit line that gives no time keeps the one the first gave [D74].
                self.resets = item["resets"].as_u64().or(self.resets);
            }
            "sign_in" => self.sign_in = Some(message),
            _ => self.refused = Some(message),
        }
        if kind != "sign_in" {
            self.limit_on = self.accounts.get(&self.backend).cloned();
        }
        self.close(kind, item["message"].clone(), ts);
    }

    pub(super) fn close(&mut self, outcome: &str, reason: Value, ts: u64) {
        if let Some(mut turn) = self.turn.as_ref().cloned() {
            // Interrupted stays so: its agent stopped, not the CLI withdrawing them.
            self.end_asks(outcome, ts);
            if turn.held {
                return self.close_held();
            }
            self.turn = None;
            // Steers it never took in that its CLI still holds go on as its next turn, in order;
            // a stop or a death drops what the CLI held, for a Recover to settle [D75 T2, D66].
            if matches!(outcome, "done" | "failed") {
                self.carry(&turn);
            }
            // Only a turn that ended well, or one Brigadier cut to carry on, waits on its workers
            // [D3011, D108]; the turn a worker's result woke ends that worker's hold [D151]. A summary
            // turn that failed or Brigadier stopped leaves them: only the user's Stop or Pause, or a lead's, ends it.
            let kept =
                turn.origin == "summary" && !["user", "pause", "lead"].iter().any(|r| reason == *r);
            if outcome != "done" && reason != "rebirth" && !kept {
                self.workers.clear();
            } else if let Some(w) = (turn.origin.strip_prefix("result:").and_then(result_of))
                .filter(|w| !turn.messaged.contains(*w))
            {
                self.workers.remove(w);
            }
            // A plan sent back, unbuilt when its turn ends, ends its review: the next is reviewed anew.
            self.plans.now = Value::Null;
            let silent = outcome == "done" && turn.silent();
            turn.quiet &= outcome != "done" || !turn.tells();
            if !turn.quiet {
                self.finished = if silent { self.finished } else { ts };
                // A worker's ask a Steer made tell is no result: only `took` says one went in [D48].
                let result = turn.origin.starts_with("result:") && !turn.of_ask();
                if turn.took || result {
                    self.dealt = ts;
                }
            }
            let end = End {
                at: ts,
                how: outcome.into(),
                id: turn.id.clone(),
                began: turn.ts,
                why: turn.why.clone(),
                by: (outcome == "stopped")
                    .then(|| reason.as_str().map(String::from))
                    .flatten(),
                edited: turn.edited.clone(),
            };
            self.ends.entry(turn.report().into()).or_default().push(end);
            self.close_agents(&turn, outcome, &reason);
            self.runs.agent.extend(turn.edited.iter().cloned());
            self.bound(&turn);
            if turn.first_tool > 0 {
                self.windows.push((turn.first_tool, ts));
            }
            // Questions its agent's end left unanswered, for Recover to name [issue 12].
            let unanswered: Vec<&Value> = (turn.asks.values())
                .filter(|r| outcome == "interrupted" && !super::outlives(r))
                .flat_map(|r| r["items"].as_array().into_iter().flatten())
                .map(|q| &q["text"])
                .collect();
            self.last = Some(
                json!({"id": turn.id, "unanswered": unanswered, "cid": turn.cid, "origin": turn.origin, "of": turn.of, "backend": turn.backend, "retry_of": turn.retry_of, "text": turn.text, "parts": turn.parts, "outcome": outcome, "reason": reason, "why": turn.why, "ts": ts, "began_at": turn.delivered.unwrap_or(turn.ts), "quiet": turn.quiet || silent, "users": turn.users,
                       "waited": turn.waited + if turn.asks.is_empty() { 0 } else { ts.saturating_sub(turn.asked_at) },
                       "delivered": turn.delivered.is_some(), "began": turn.began, "switch": turn.switch, "moved": turn.moved || (turn.replying && outcome == "done"), "said": turn.said, "reply": turn.reply, "unchecked": turn.unchecked,
                       // The log's proof by command id that no child read it: no `spawned` record, and its spawn failed or its owner died [D300].
                       "never_ran": turn.delivered.is_none() && turn.spawning && turn.orphaned}),
            );
            self.drawing_unheard(&turn);
            self.closed_now.push(turn);
            if !matches!(outcome, "limited" | "sign_in" | "unresumable") {
                self.promote();
            }
        }
    }

    /// A subagent the open turn started, by its id: the wake its end starts is that turn's.
    pub(super) fn started(&mut self, id: String) {
        if let Some(t) = self.turn.as_ref() {
            self.pending.by.insert(id, t.report().into());
        }
    }

    /// A turn starts, so the wake on its way came: what one its CLI starts now carries on, the
    /// turn whose work's end woke it, else the turn that ended last, or what that one did.
    pub(super) fn woke_of(&mut self) -> String {
        self.pending.due = false;
        self.pending.due_at = 0;
        let woke = std::mem::take(&mut self.pending.woke);
        let of = |l: &Value| {
            l[if l["origin"] == "agent" { "of" } else { "id" }]
                .as_str()
                .map(String::from)
        };
        let last = self.last.as_ref().and_then(of).unwrap_or_default();
        Some(woke).filter(|w| !w.is_empty()).unwrap_or(last)
    }

    /// A Stop between turns ends the wait to resume the one the network cut [D339].
    pub(super) fn halt(&mut self) {
        if let Some(l) = self.last.as_mut().filter(|_| self.turn.is_none()) {
            l["halted"] = true.into();
        }
    }

    /// The app's quit stopped the turn that ended last: it offers Resume when the app opens again.
    pub(super) fn quit(&mut self) {
        if let Some(l) = self.last.as_mut().filter(|_| self.turn.is_none()) {
            l["quit"] = true.into();
        }
    }

    pub(super) fn close_all(&mut self, outcome: &str, reason: Value, ts: u64) {
        while self.turn.is_some() {
            self.close(outcome, reason.clone(), ts);
        }
    }
}

/// The last turn was stopped by the app's quit, and Resume carries it on.
pub fn quit(fold: &Fold, state: &str) -> bool {
    super::resumable(fold, state) && fold.last.as_ref().is_some_and(|l| l["quit"] == true)
}

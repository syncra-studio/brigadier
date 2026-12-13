//! The thread fold [D64, D65]: normalised items in, the thread view's `item.ts` out. Rust sends
//! structure (rows, groups, each turn's work, step kinds); the UI writes the words. Which turn runs
//! comes from the status fold, so it has one answer. Grouping follows the old app [D48]: steps in a
//! row are one group; reasoning and plumbing don't break it; any other row does. The same items
//! give the same thread, so ids and `n` stay stable across reads.

use crate::adapters;
use crate::fold::Fold;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashMap, HashSet};

mod a2ui;
mod answers;
mod asks;
mod changes;
mod drafts;
mod find;
mod live;
mod page;
mod peer;
mod pick;
mod rows;
mod saved;
mod steer;
mod subagents;
mod team;
mod turn;

pub use saved::{Rows, Saved};
pub use team::MockupMark;

/// What a lead's answer to its worker's question starts with, for the agent; its row says who answered [N6].
pub const FROM_LEAD: &str = "(From your lead) ";

/// The turn on screen: the status fold's first turn, from when it became first.
#[derive(Clone, Serialize, Deserialize)]
struct Open {
    id: String,
    backend: String,
    /// Its index in `turns`, and where its rows start in `items`.
    at: usize,
    from: usize,
    started: u64,
    /// It began with an input, so a "Worked for" header can sit under it.
    input: bool,
    /// `n` of its first item after the input, and of its latest assistant text.
    first: Option<u64>,
    answer: Option<u64>,
    /// The group row taking steps, by index; how many groups the turn has had.
    group: Option<usize>,
    groups: usize,
    /// The newest question still unanswered, by index.
    asked: Option<usize>,
    wait: Option<u64>,
    waited: u64,
    /// `n` of its question rows: they stay out of its work fold, like the user's own messages [D99].
    kept: Vec<u64>,
    /// The user's own messages it took and their answers, which stay out of that fold too [D57].
    #[serde(default)]
    answers: answers::Answers,
    /// Actions the CLI's own rule or reviewer turned down in it, with nobody asked [D487].
    denied: usize,
    /// Who stopped it ("user", "pause", "rebirth", "lead" [C76]), and whether its line is drawn.
    #[serde(default)]
    stop: (Option<String>, bool),
    stop_from: Option<String>, // a lead's stop: the session its line names (serde: None if missing)
    /// Its parent's turn woken by a worker's ask: its rows are hidden, the user never sees it [D119].
    #[serde(default)]
    quiet: bool,
    /// The reply its stop cut mid-way, by `n`, with its text as cut, and the carry-on's text so far.
    joins: Option<(u64, String, String)>,
    /// The reply row's text through its `show_draft` card, that the words being written follow.
    after: Option<String>,
}

impl Open {
    /// Brigadier stopped it, for a rebirth or a model picked mid-turn, to carry it on [D108, D124].
    fn cut(&self) -> bool {
        self.stop.0.as_deref() == Some("rebirth")
    }
}

/// Saved whole with its rows apart (`saved`); what only says what changed since the last send isn't.
#[derive(Default, Clone, Serialize, Deserialize)]
pub struct Thread {
    fold: Fold,
    #[serde(skip)]
    pub items: Rows,
    pub turns: Vec<Value>,
    pub work: Vec<Value>,
    open: Option<Open>,
    /// Status-fold turns already shown, by id.
    shown: HashSet<String>,
    /// Each turn's start: its id, the block its rows went into (their `turnId`: its own, or the
    /// one it carried on), its first row's index, and whether it carries on its block's answer
    /// (a wake, a rebirth's carry-on) rather than being another's words in it (a steer).
    #[serde(default)]
    pub starts: Vec<(String, String, usize, bool)>,
    /// (turn, tool or question id) → its row's index.
    #[serde(with = "pairs")]
    keys: HashMap<(String, String), usize>,
    /// A step's row index → its group row's index.
    member: HashMap<usize, usize>,
    /// Subagents not yet ended, by tool id: one in the background may end turns later [D78].
    children: HashMap<String, usize>,
    /// Turns that ended while their subagents ran on, by id, with their work: it folds when the
    /// last of them ends [D67, D114].
    #[serde(default)]
    held: HashMap<String, (Open, Value)>,
    /// The turn that just ended, for a Continue or the agent's own wake to carry on [D154, D179].
    ended: Option<Open>,
    /// Workers whose end the thread showed: a message to one starts it again [D115, D456].
    #[serde(default)]
    over: HashSet<String>,
    /// Each worker's start row while its run is on, found without reading old rows back [D503].
    #[serde(default)]
    runs: HashMap<String, usize>,
    /// Workers waiting on the user, at Ask: the block waits while any does [D551].
    asking: HashSet<String>,
    /// What old rows the fold looks up, kept so it never reads old history back [D503]: message
    /// rows' `cid`s, rows by a custom id, and each turn's first row.
    cids: HashSet<String>,
    named: HashMap<String, usize>,
    first_rows: HashMap<String, usize>,
    /// Turns ended so far: a checkpoint is saved when one ended since the last [D503].
    closed: u64,
    #[serde(skip)]
    changed_items: BTreeSet<usize>,
    #[serde(skip)]
    changed_turns: BTreeSet<usize>,
    #[serde(skip)]
    sent_work: usize,
    /// The switch row of a limit no switch has taken yet, by index.
    limit_row: Option<usize>,
    /// The switch row of another agent picked, until the message that goes to it [D76].
    pick_row: Option<usize>,
    /// A rebirth's divider: from its cut turn's end till the input carrying it on [D203], then till its fresh conversation names itself [D88].
    cutting: Option<usize>,
    reborn: Option<usize>,
    /// A switch's divider, live from the pick or its input till the new model's first output [D241].
    switching: Option<usize>,
    /// When the last limit on this side resets (ms), as its CLI said: the next turn after it says so [D487].
    reset_at: Option<u64>,
    /// The agent and model the last turn ran: the next turn on another model of the same agent says so [D487].
    ran: Option<(String, String)>,
    /// The turn whose terminal failure was already shown (some CLIs repeat it in their result).
    failed: Option<String>,
    /// Rows of the requests still waiting on the user, oldest first, and whether that changed.
    pending: Vec<usize>,
    #[serde(skip)]
    pending_changed: bool,
    /// A plan sent back, its card kept while its agent revises; its next plan takes its row [D401].
    revising: Option<usize>,
    /// Answers logged, not yet delivered: command id → (row, the answer), a widget's action too.
    claims: HashMap<String, (usize, Value)>,
    /// The level the last input set up, to tell when trust taken back holds the next to Ask.
    level: Option<Value>,
    /// Inputs written to an agent that acks, not yet applied by its reply [D222].
    acking: HashSet<String>,
    startup: crate::worktrees::Startup,
    /// Where the latest setup ran when its input row was still held back.
    setup_at: Option<usize>,
    /// Read from the session's folder, not the log: never saved.
    #[serde(skip)]
    setup: Value,
    #[serde(skip)]
    setup_changed: bool,
    points: Vec<String>,
    /// The reply row still being written, by index, until its whole text comes [D147].
    streaming: Option<usize>,
    /// The thought still being written, by index, until its whole text comes [D6].
    #[serde(default)]
    thinking: Option<usize>,
    /// Each mockup card's row and title, by mockup id, and the option a Build message picked, oldest first.
    #[serde(default)]
    mockups: Vec<(String, team::MockupMark)>,
}

impl Thread {
    pub fn push(&mut self, item: &Value) {
        if crate::worktree_setup::setup_launch(item) {
            // An earlier undelivered turn can hold this input's row back until after its launch.
            self.setup_at = Some(
                item["cid"]
                    .as_str()
                    .and_then(|cid| self.first_rows.get(cid).copied())
                    .unwrap_or(self.items.len()),
            );
        }
        self.startup.push(item);
        let ts = item["ts"].as_u64().unwrap_or(0);
        let kind = item["kind"].as_str().unwrap_or("");
        let open_before = self.fold.turn.as_ref().map(|t| t.id.clone());
        // An input while the agent waits on a question is its answer (the status fold's rule).
        let answering = kind == "input"
            && !item["control"].is_object()
            && item["steer"] != true
            && item["parts"]["a2ui"].is_null()
            && (self.fold.turn.as_ref()).is_some_and(|t| t.question.is_some() && !t.held);
        // Another model or agent picked: its line the moment it's picked [D76].
        let pick = (kind == "note" && item["event"] == "setup").then(|| self.before_pick(item));
        // A rebirth's divider: done once the fresh conversation names itself, failed if its turn ends first [D88, D112].
        if let Some(at) = self.reborn {
            let done = match kind {
                "resume_id" => Some("done"),
                "turn_end" | "exited" | "stopped" | "failed" => Some("failed"),
                "note"
                    if matches!(item["event"].as_str(), Some("interrupted" | "spawn_failed")) =>
                {
                    Some("failed")
                }
                _ => None,
            };
            if let Some(progress) = done {
                self.reborn = None;
                self.items[at]["progress"] = progress.into();
                self.changed_items.insert(at);
            }
        }
        self.switch_shown(kind);
        self.fold.push(item);
        if kind == "note" && item["event"] == "rewound" {
            self.settle_held(true); // no block is held past a rewind
        }
        if let Some(before) = pick {
            self.picked(item, before);
        }
        // Show when revoked trust moves the session to Ask, unless it started there [D166].
        let setup = &item["setup"];
        if kind == "input" && setup.is_object() {
            let was = self.level.replace(setup["level"].clone());
            if setup["held"] == true && was.is_some_and(|l| l.is_string() && l != "ask") {
                self.break_group();
                self.add(json!({"kind": "notice", "reason": "untrusted"}));
            }
        }
        if answering {
            if let Some(at) = self.open.as_mut().and_then(|o| o.asked.take()) {
                self.items[at]["answer"] = item["text"].clone();
                self.items[at]["files"] = json!([item["parts"]["files"]]);
                self.changed_items.insert(at);
                self.unwait_row(at);
            }
            self.end_wait(ts);
        } else if kind == "input" && item["control"].is_object() {
            self.control(item, ts);
        } else if kind == "input" {
            self.a2ui_submission(item);
            // A steer adds a bubble to the running turn, without ending it or creating a queued turn [D171].
            let cid = item["cid"].as_str();
            let joined = (self.fold.turn.as_ref())
                .filter(|t| open_before.as_ref() == Some(&t.id))
                .is_some_and(|t| cid.is_some_and(|c| t.joined.iter().any(|j| j == c)));
            if joined {
                self.joined_bubble(
                    item["origin"].as_str().unwrap_or(""),
                    &item["text"],
                    &item["parts"],
                    ts,
                    &item["cid"],
                );
            }
        } else {
            self.content(item, kind, ts);
        }
        // A carried steer already has a bubble; a newly taken message gets one now [D75 T1].
        let joined = self.fold.joined_now.take();
        if let Some(w) = joined.filter(|w| !self.cids.contains(&w.id)) {
            self.joined_bubble(
                &w.origin,
                &w.text.clone().into(),
                &w.parts,
                w.ts,
                &w.id.clone().into(),
            );
        }
        let outcome = self
            .fold
            .last
            .as_ref()
            .map_or("failed", |l| l["outcome"].as_str().unwrap_or("failed"))
            .to_string();
        for t in std::mem::take(&mut self.fold.closed_now) {
            // A turn opened only for a held turn's ask ends only what it asked: the block runs on.
            if t.held {
                self.withdraw_all(outcome == "interrupted");
                self.end_wait(ts);
                continue;
            }
            // A queued input closed before it ran (a stop) still shows, as a turn of its own.
            if !self.shown.contains(&t.id) {
                self.open_turn(&t, ts);
            }
            self.turn_ended(&t, item, &outcome, ts);
            self.close_turn(&outcome, ts);
        }
        if let Some(t) = self
            .fold
            .turn
            .as_ref()
            // One opened only for a held turn's ask is that held turn's, never one of its own.
            .filter(|t| !t.held && !self.shown.contains(&t.id))
            .cloned()
        {
            self.close_turn(&outcome, ts);
            self.open_turn(&t, ts);
        }
        self.show_kept();
    }

    /// Ends the open turn. Every outcome the status fold knows maps to one of the view's [D64].
    fn close_turn(&mut self, outcome: &str, ts: u64) {
        self.said(&Value::Null, "", ts);
        // A thought whose whole text never came ends as written.
        if let Some(at) = self.thinking.take().filter(|&at| at < self.items.len()) {
            self.items[at]["streaming"] = false.into();
            self.changed_items.insert(at);
        }
        // What still waited ends with its turn: undecided, it reads as withdrawn.
        self.withdraw_all(outcome == "interrupted");
        // Its card goes with it, so the list is re-sent even when nothing else waited.
        if self.revising.take().is_some() {
            self.pending_changed = true;
        }
        self.end_wait(ts);
        self.break_group();
        let Some(mut o) = self.open.take() else {
            return;
        };
        self.switch_ended(o.cut());
        self.closed += 1;
        let status = match outcome {
            "done" => "done",
            "stopped" => "cancelled",
            "failed" | "interrupted" | "limited" | "sign_in" | "unresumable" => "failed",
            _ => "failed",
        };
        // A step the CLI never reported ending can't outlive its turn: it takes the turn's end, its
        // own end time staying unreported. A subagent may, while the CLI's process lives on.
        let lives_on = adapters::get(&o.backend).is_some_and(|a| !a.per_turn());
        for at in o.from..self.items.len() {
            let row = &self.items[at];
            let kind = row["kind"].as_str().unwrap_or("");
            if row["progress"] == "running"
                && kind != "compaction"
                && !(lives_on && kind == "childAgent")
            {
                self.items[at]["progress"] = status.into();
                self.step_changed(at);
                self.children.retain(|_, &mut c| c != at);
            }
        }
        let denied = (self.items.range(o.from..self.items.len()))
            .filter(|r| r["kind"] == "approval" && r["decision"] == "denied")
            .count()
            + o.denied;
        // One Brigadier cut runs on, one open block, for the input that carries it on [D124].
        let cut = o.cut() && self.helpers(&o.id) == 0;
        let turn = &mut self.turns[o.at];
        turn["status"] = if cut { "running" } else { status }.into();
        turn["endedAt"] = ts.into();
        turn["denied"] = denied.into();
        self.changed_turns.insert(o.at);
        if let Some(answer) = o.answer {
            let at = answer as usize - 1;
            self.items[at]["final"] = true.into();
            self.changed_items.insert(at);
        }
        o.answered(status == "done");
        let mut work = Value::Null;
        // "Worked for" folds a done turn's work up to its answer, and leaves its waits out [D77]. Its
        // questions, with the user's answers, stay visible inside it [D99].
        if let (true, true, Some(first), Some(answer)) =
            (status == "done", o.input, o.first, o.answer)
        {
            let kept = o.kept_till(answer);
            if first + (kept.len() as u64) < answer {
                work = json!({"turnId": o.id, "folded": [first, answer - 1], "kept": kept, "denied": denied});
            }
        }
        if cut {
            self.hold_cut(o);
        } else {
            self.end_work(o, work, ts);
        }
    }

    /// Ends whatever still runs because its host or agent is gone, which no frame may ever say:
    /// the daemon calls this when the session's live state reads interrupted.
    pub fn interrupt(&mut self, ts: u64) {
        self.fold.interrupt(Value::Null, ts);
        self.interrupted_line();
        self.close_turn("interrupted", ts);
        self.end_children("failed", ts);
        self.settle_held(true);
    }

    /// True while a turn or a subagent still runs.
    pub fn running(&self) -> bool {
        self.open.is_some() || !self.children.is_empty()
    }

    /// The status fold this thread keeps, for the live checks only the daemon can make.
    pub fn status_fold(&self) -> &Fold {
        &self.fold
    }

    fn end_children(&mut self, progress: &str, ts: u64) {
        for (_, at) in std::mem::take(&mut self.children) {
            self.helper_ended(at, ts);
            self.items[at]["progress"] = progress.into();
            self.items[at]["endedAt"] = ts.into();
            subagents::settle(&mut self.items[at], progress);
            self.changed_items.insert(at);
        }
    }

    /// A turn's own last reply: in its block, from its first row till a turn that isn't its
    /// carry-on starts, so neither a reply from before it nor one to a later steer.
    pub fn last_said(&self, turn: &str) -> Option<String> {
        let at = self.starts.iter().rposition(|s| s.0 == turn);
        let (block, from, to) = match at {
            Some(at) => {
                let (_, block, from, _) = &self.starts[at];
                let next = self.starts[at + 1..].iter().find(|s| !s.3);
                (
                    block.as_str(),
                    *from,
                    next.map_or(self.items.len(), |s| s.2),
                )
            }
            // A thread folded before starts were kept: any row of its id.
            None => (turn, 0, self.items.len()),
        };
        (from..to)
            .rev()
            .map(|at| &self.items[at])
            .find(|i| i["kind"] == "message" && i["role"] == "assistant" && i["turnId"] == block)
            .and_then(|i| i["text"].as_str().map(String::from))
    }

    /// Adds a row; its `n` is its place in the thread, counting from 1, and its id follows from it.
    fn add(&mut self, row: Value) -> usize {
        self.add_as(row, None)
    }

    fn add_as(&mut self, mut row: Value, id: Option<String>) -> usize {
        let at = self.items.len();
        // Anything else of the turn: past the thought or reply being written, whose whole text may still come [D170].
        for (slot, skip) in [(self.thinking, "reasoning"), (self.streaming, "message")] {
            if let Some(t) = slot
                .filter(|&t| t < at && row["kind"] != skip && self.items[t]["streaming"] == true)
            {
                self.items[t]["streaming"] = false.into();
                self.changed_items.insert(t);
            }
        }
        let n = at as u64 + 1;
        if let Some(id) = &id {
            self.named.insert(id.clone(), at);
        }
        row["id"] = id.unwrap_or_else(|| format!("i{n}")).into();
        let turn = self.turn_id().unwrap_or_default();
        self.first_rows.entry(turn.clone()).or_insert(at);
        row["turnId"] = turn.into();
        row["n"] = n.into();
        if let Some(cid) = row["cid"].as_str().filter(|_| row["kind"] == "message") {
            self.cids.insert(cid.into());
        }
        if let Some(o) = self.open.as_mut().filter(|o| o.input && o.first.is_none()) {
            o.first = Some(n);
        }
        self.asked(&row, n);
        self.mockup_mark(&row, n);
        self.mark_row(&mut row);
        self.items.push(row);
        self.changed_items.insert(at);
        at
    }

    /// Only unfinished script or CLI startup needs the host's live state.
    pub fn setup_running(&self, setup: &Value) -> bool {
        self.startup.running(setup)
    }
}

/// A map with pair keys, as JSON can hold it: a list of `[key, value]`.
mod pairs {
    use serde::{Deserialize, Deserializer, Serializer};
    use std::collections::HashMap;

    type Keys = HashMap<(String, String), usize>;

    pub fn serialize<S: Serializer>(keys: &Keys, s: S) -> Result<S::Ok, S::Error> {
        s.collect_seq(keys.iter())
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Keys, D::Error> {
        Ok(Vec::<((String, String), usize)>::deserialize(d)?
            .into_iter()
            .collect())
    }
}

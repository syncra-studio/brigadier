//! The one answer to "is it running?": a fold over the session's items plus what the kernel says
//! about the owner and the child. It never guesses Working: that needs an open, delivered turn, a
//! live child that isn't stopped, and either fresh output or a tool whose processes still run.

mod asks;
mod cycle;
mod input;
mod live;
pub mod plan;
mod rewind;
pub mod runs;
mod status;
pub mod todo;
mod turns;
mod waiting;
pub use asks::outlives;
pub use cycle::Cycle;
pub use input::Picked;
pub use live::own::beside;
pub use live::{
    Child, HISTORY, Job, Live, SETTLE_MS, background_row, brigadier, end, history, in_copy, live,
    live_groups, note_stop,
};
pub use rewind::Boundary;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
pub use status::{
    Owner, RECONNECTS, held, mark, notice, quiet, reconnect, resumable, status, switchable, woke,
    works,
};
use std::collections::{BTreeMap, BTreeSet};
pub use turns::{End, Turn};

/// How a lead's answer starts when it passes on the user's own, which Brigadier checked [N6].
pub const RELAYED: &str = "(The user's answer, relayed by your lead) ";

#[derive(Default, Serialize, Deserialize, Clone)]
pub struct Fold {
    /// The one open turn, by the fold's shape: never two [D75 T1, D73]. The CLI's events are its
    /// edges: its start (Claude `system/init`, Codex `turn/started`, OpenCode
    /// `session.execution.started`) begins it, its end (`result`, `turn/completed`,
    /// `session.execution.*`) or its process's death closes it. The input that opens one only shows
    /// its message at once (plan D30) till that start. A second start joins it. The steps inside are
    /// its tool items (Claude `tool_use`/`tool_result`, Codex items, OpenCode `session.tool.*` within
    /// `session.step.*`); how they group into rows is the thread's look, kept apart [D71].
    pub turn: Option<Turn>,
    /// Messages logged while a turn was open, not yet taken in, in order. The CLI's receipt that the
    /// open turn took one moves it in, a second bubble; at the turn's end the first left is the
    /// next turn, which its CLI starts for it [D75 T1, T2].
    #[serde(default)]
    pub waiting: Vec<Turn>,
    /// The turns the last item closed, in order, and a waiting message it moved into the open turn:
    /// for the thread, which draws from them. Never saved.
    #[serde(skip)]
    pub closed_now: Vec<Turn>,
    #[serde(skip)]
    pub joined_now: Option<Turn>,
    /// The user's own messages to this worker, once each: `{cid, ts, text≤200, steer}` [D294, D303].
    #[serde(default)]
    pub direct: Vec<Value>,
    pub last: Option<Value>,
    pub last_out: u64,
    pub child: Option<Child>,
    /// Each spawned group, with the session folder its record names ("" before D220).
    pub groups: Vec<(i32, u64, String)>,
    /// The ended turns, from first tool to end (ms): what was born in one and still runs was left
    /// running [D105].
    #[serde(default)]
    pub windows: Vec<(u64, u64)>,
    /// The live child's commands sent to the background, by when that was said (ms), with the id
    /// its CLI gave each, where it gives one.
    #[serde(default)]
    pub tasks: Vec<(u64, String)>,
    /// Each command as the agent typed it: by its step's id while it runs, by its task's id once
    /// sent to the background, so its Background row reads `python3 …`, not the process's name.
    #[serde(default)]
    pub typed: BTreeMap<String, String>,
    /// The agent's own calls at work, oldest first, as `{id, step, name, input, description}`: a
    /// worker's newest is what its strip row says it does [D143]. Plumbing has no step and isn't one.
    #[serde(default)]
    pub calls: Vec<Value>,
    /// The live child's subagents still running, by step id: an answered turn waits on them [D118].
    #[serde(default)]
    pub agents: BTreeSet<String>,
    #[serde(default)]
    pub pending: live::Pending,
    /// Each end of each turn, its own then its wakes', by the turn it reports in.
    #[serde(default)]
    pub ends: BTreeMap<String, Vec<End>>,
    /// Workers its turns started or messaged, not yet ended, by id: they hold its block open as subagents do [D151].
    #[serde(default)]
    pub workers: BTreeSet<String>,
    /// The images its agent made, each as its last `image` item said: a worker's go to its parent [D289].
    #[serde(default)]
    pub images: Vec<Value>,
    pub resume: BTreeMap<String, String>,
    pub versions: BTreeMap<String, String>,
    /// Each agent's own commands, as it last listed them [D2009].
    #[serde(default)]
    pub commands: BTreeMap<String, Value>,
    pub backend: String,
    pub limit: Option<String>,
    /// The account its limit, or its refused resume, came on: one removed since isn't its now [C40].
    pub limit_on: Option<String>,
    /// When the limit resets (ms), if its CLI said [D74], else as its account's usage read then said.
    #[serde(default)]
    pub resets: Option<u64>,
    /// The limit is an account out of credits, which no reset lifts.
    #[serde(default)]
    pub credits: bool,
    pub sign_in: Option<String>,
    /// The CLI refused to resume the conversation on this account (D90 Q4).
    #[serde(default)]
    pub refused: Option<String>,
    /// A worker held for the user's call, its routing row out of quota: Rust's `hold` note while
    /// asked, then while it waits for the reset (`until`) [D2028, D342].
    #[serde(default)]
    pub hold: Option<Value>,
    /// The mockup cards waiting on the user's pick, and the mockups opened in it [D2067].
    #[serde(default)]
    pub mockups: asks::Mockups,
    /// Brigadier's own approval cards its ended turns left up, by id: they wait on the user still.
    #[serde(default)]
    pub kept: BTreeMap<String, Value>,
    /// The account each backend runs on now, by account id; none is the computer's login [D51].
    #[serde(default)]
    pub accounts: BTreeMap<String, String>,
    /// The agent and account its `session.json` started it on, as last read.
    pub started: Option<(String, String)>,
    /// Each conversation it had, as (backend, account, id): delete cleans each where it lives [D35].
    #[serde(default)]
    pub convs: BTreeSet<(String, String, String)>,
    /// The model each backend a switch moved to runs [D51].
    #[serde(default)]
    pub models: BTreeMap<String, String>,
    /// Each turn a switch carried on, by its id: the switch's input going on in its place [D51, D2041].
    #[serde(default)]
    pub carried: BTreeMap<String, String>,
    /// The newest setup (model, effort, level) given to the running child, from its inputs: what a
    /// turn start compares to. None for a child no input set up.
    #[serde(default)]
    pub given: Option<Value>,
    /// The effort each backend runs at, as the app last set it; none is the CLI's default [D129].
    #[serde(default)]
    pub efforts: BTreeMap<String, String>,
    /// The backends whose model runs on its fast tier, as the app last set it.
    #[serde(default)]
    pub fast: BTreeSet<String>,
    /// Another agent the user picked: the next message goes to it in a new conversation [D90].
    #[serde(default)]
    pub picked: Option<Picked>,
    /// The app's op id of the last `set` taken, which its pick reconciles by [D30].
    #[serde(default)]
    pub setup_op: Option<String>,
    pub cids: BTreeMap<String, u32>,
    /// The first input and any retries descended from it.
    #[serde(default)]
    pub first_inputs: BTreeSet<String>,
    pub unknown: u64,
    pub compactions: u64,
    pub items: u64,
    /// The user's last send, else the first frame's time (ms): the list's order, which a turn never moves.
    #[serde(default)]
    pub sent: u64,
    /// The user's own last words here, a message or a card's answer (ms): what a lead may pass on
    /// as theirs comes after [N6].
    #[serde(default)]
    pub heard: u64,
    /// When a turn last ended, however it ended (ms): later than the seen time, it's unread [D173].
    #[serde(default)]
    pub finished: u64,
    /// When a turn that dealt with a worker's result or a subagent's end last ended (ms): what
    /// releases a held follow-up [D48].
    #[serde(default)]
    pub dealt: u64,
    /// Requests no longer pending, by id, and why: answered, uncertain (an answer never proven
    /// delivered), withdrawn, or the outcome of the turn they ended with.
    #[serde(default)]
    pub closed: BTreeMap<String, String>,
    /// Answers logged and not yet delivered: command id → request id.
    #[serde(default)]
    pub claims: BTreeMap<String, String>,
    /// "Allow … for this session" answers logged and not yet delivered: command id → request.
    #[serde(default)]
    pub granting: BTreeMap<String, Value>,
    /// The session's grants, as the requests they answered: held while its host lives, and given
    /// again to a child started anew, never written to a CLI's settings [D193].
    #[serde(default)]
    pub grants: Vec<Value>,
    /// The agent's replies to requests Brigadier sent it, by request id: `{error, level}`.
    #[serde(default)]
    pub replies: BTreeMap<String, Value>,
    /// Inputs written to an agent that acks, not yet applied by its reply, with their words and
    /// origin, which a Recover gives back [D222, D66].
    #[serde(default)]
    pub acking: BTreeMap<String, Value>,
    /// Every finished turn still in the conversation, oldest first [D384].
    #[serde(default)]
    pub boundaries: Vec<Boundary>,
    /// Counts switches: a rewind stays on this side of the latest.
    #[serde(default)]
    pub generation: u64,
    /// The record's entry each backend must resume at after a rewind, moving with its turns.
    #[serde(default)]
    pub pin: BTreeMap<String, String>,
    /// Backends whose next launch makes a fork's conversation, forking the one it resumes [D1089].
    #[serde(default)]
    pub branching: BTreeSet<String>,
    /// Rewinds done, by the app's op id: one is never done twice [D54].
    #[serde(default)]
    pub rewinds: BTreeSet<String>,
    /// The session whose stop came last, for a lead's: a re-stop of its wake names it too [C76].
    #[serde(default)]
    pub stop_from: Option<String>,
    /// The signal its host logged it got, and who sent it: why a host died with no Stop of ours;
    /// none reads unknown (proposed).
    #[serde(default)]
    pub signal: Value,
    #[serde(default)]
    pub runs: runs::Runs,
    /// How full the conversation's window is, `{used, window}`, as its CLI last said; none since
    /// a new conversation began [D88].
    #[serde(default)]
    pub context: Option<Value>,
    /// Its compaction cycle, since this conversation began [D11, D31].
    #[serde(default)]
    pub cycle: Cycle,
    /// The agent's to-do list, and what it finished [D104].
    #[serde(default)]
    pub plan: todo::Todo,
    /// The turn Brigadier stopped for a rebirth: it goes on in a fresh conversation [D108].
    #[serde(default)]
    pub cut: Option<String>,
    /// That cut was for a model or agent the user picked mid-turn: it carries on there [D124].
    #[serde(default)]
    pub switched: bool,
    /// The stalled turn the user's Continue carries on: the rebirth guard starts over [D144].
    #[serde(default)]
    pub go_on: Option<String>,
    /// A renewal held while its summary turn runs [repo-merge D92; rev 3 §2.2]: `{why, turn, last}`,
    /// "rebirth" or "cut", the summary input's id and the turn the renewal serves. Cleared by the
    /// renewal's own input, and by the user's Stop or Pause.
    #[serde(default)]
    pub renewing: Option<Value>,
    /// Its CLI's newest usage report in a run, `{backend, account, limits, at}`, for the store [D2039].
    #[serde(default)]
    pub limits: Option<Value>,
    /// Its plans' adversarial reviews [§6].
    #[serde(default)]
    pub plans: plan::Reviews,
    /// A worker's outcome notes, in order: its start, its reviews and its ends [D2038].
    #[serde(default)]
    pub outcomes: Vec<Value>,
}

impl Fold {
    fn take(&mut self, item: &Value) {
        self.items += 1;
        let ts = item["ts"].as_u64().unwrap_or(0);
        if self.sent == 0 {
            self.sent = ts;
        }
        let str_of = |k: &str| item[k].as_str().unwrap_or("").to_string();
        let kind = item["kind"].as_str().unwrap_or("");
        if matches!(
            kind,
            "text"
                | "text_delta"
                | "tool"
                | "tool_done"
                | "turn_start"
                | "turn_end"
                | "stderr"
                | "unknown"
                | "usage"
                | "limits"
                | "context"
                | "plan"
                | "question"
                | "answer"
                | "approval"
                | "resolved"
                | "reasoning"
                | "reasoning_delta"
                | "output_delta"
                | "compaction"
                | "retrying"
                | "checking"
                | "rerouted"
                | "failed"
                | "denied"
        ) {
            self.last_out = ts;
            if let Some(t) = self.turn.as_mut() {
                t.began = true;
                t.printed |= !matches!(kind, "stderr" | "unknown");
                t.unchecked |= item["unchecked"] == true; // its own check gave no verdict [D455]
                t.output(kind, item);
                if kind != "retrying" {
                    t.retry = Value::Null;
                }
            }
        }
        match kind {
            "retrying" => {
                if let Some(t) = self.turn.as_mut() {
                    t.retry = json!({"attempt": item["attempt"], "max": item["max"], "at": item["at"], "limited": item["limited"], "ts": ts});
                }
            }
            "checking" | "text" | "text_delta" => {
                if let Some(t) = self.turn.as_mut() {
                    t.checking = item["on"] == true;
                }
            }
            "input" => self.input(item, ts),
            "delivered" => self.written(&str_of("cid"), ts),
            "spawned" => {
                let (pid, start_us) = (
                    item["pid"].as_i64().unwrap_or(0) as i32,
                    item["start_us"].as_u64().unwrap_or(0),
                );
                // A spawn's own input came first and set it up; one with no input knows nothing.
                if item["cid"].is_null() {
                    self.given = None;
                }
                self.child = Some(Child {
                    pid,
                    start_us,
                    backend: str_of("backend"),
                    exited: false,
                });
                self.groups.push((pid, start_us, str_of("dir")));
                (self.tasks, self.typed, self.calls) = Default::default();
                (self.agents, self.pending) = Default::default();
                if let Some(v) = item["cli_version"].as_str() {
                    self.versions.insert(str_of("backend"), v.into());
                }
                self.spawn_settled(&str_of("cid"), false);
            }
            "exited" => self.exited(item, ts),
            "turn_start" => self.turn_started(ts),
            "turn_end" => self.turn_ended(item, ts),
            "mark" => self.mark(item),
            "image" => {
                let image = json!({"id": item["id"], "progress": item["progress"], "attachment": item["attachment"],
                    "name": item["name"], "prompt": item["prompt"], "error": item["error"]});
                match self.images.iter_mut().find(|i| i["id"] == item["id"]) {
                    Some(was) => *was = image,
                    None => self.images.push(image),
                }
            }
            "pending" => self.pending.listed(item, self.turn.as_ref()),
            // A command or watch sent to the background, by what the agent said it does [D187].
            "background" => {
                self.tasks.push((ts, str_of("task")));
                if let Some(label) = item["label"].as_str().filter(|l| !l.is_empty()) {
                    self.typed.insert(str_of("task"), label.into());
                }
            }
            "tool" => {
                if let (Some("run"), Some(input)) = (item["step"].as_str(), item["input"].as_str())
                {
                    self.typed.insert(str_of("id"), input.into());
                }
                if item["step"] == "agent" && item["parent"].is_null() {
                    self.agents.insert(str_of("id"));
                    self.started(str_of("id"));
                }
                if item["parent"].is_null() && item["step"].as_str().is_some_and(|s| !s.is_empty())
                {
                    self.calls.push(json!({"id": item["id"], "step": item["step"], "name": item["name"], "input": item["input"], "description": item["description"]}));
                }
                self.run_started(item, ts);
                let again = str_of("step").is_empty() || !self.new_call(item);
                if let Some(t) = self.turn.as_mut() {
                    t.tool_started(item, ts, again);
                }
            }
            "tool_done" => {
                let typed = self.typed.remove(&str_of("id"));
                self.calls.retain(|c| c["id"] != item["id"]);
                if let (true, Some(task)) = (item["cut"] == true, item["child"].as_str()) {
                    self.tasks.push((ts, task.into()));
                    // What the agent said it does, when its CLI said so first, before the command.
                    if let Some(typed) = typed {
                        self.typed.entry(task.into()).or_insert(typed);
                    }
                }
                if item["parent"].is_null() && self.agents.remove(&str_of("id")) {
                    self.pending.ended(&str_of("id"), self.turn.is_none());
                    // The turn open now deals with its end, unless it started it; with none, or a
                    // held one, its wake does [D48]. An ask's or a summary's turn takes it in but tells
                    // nothing, and leaves no flag a later wake for other work could take: a held
                    // follow-up waits longer, by design [D108].
                    match self.turn.as_mut() {
                        Some(t) if t.tools.contains(&str_of("id")) || t.quiet => {}
                        Some(t) if !t.held => t.took = true,
                        _ => self.pending.agent = true,
                    }
                }
                self.run_done(item, ts);
                if let Some(t) = self.turn.as_mut() {
                    t.tools.remove(&str_of("id"));
                    t.edit_done(item);
                }
            }
            // The backend's own record of a turn's edits [D95].
            "changes" => {
                if let Some(t) = self.turn.as_mut() {
                    t.edited.extend(turns::paths_of(&item["changes"]));
                }
            }
            "question" => {
                self.ask(item, ts);
                if let Some(t) = self.turn.as_mut() {
                    t.question = Some(str_of("text"));
                }
            }
            "approval" => self.ask(item, ts),
            "resolved" => {
                self.end_ask(
                    &str_of("id"),
                    item["decision"].as_str().unwrap_or("withdrawn"),
                );
                self.unhold();
            }
            "reply" => {
                self.replies.insert(str_of("id"), item.clone());
                self.acked(item, ts);
            }
            // The level the agent says it runs at is the one recorded, never the one asked [D175].
            "level" => self.took("level", &item["level"]),
            "model" => self.took("real", &item["id"]),
            "answer" => {
                if let Some(t) = self.turn.as_mut() {
                    t.question = None;
                }
                self.end_ask(&str_of("id"), "answered");
                self.unhold();
            }
            "commands" => {
                self.commands
                    .insert(str_of("backend"), item["list"].clone());
            }
            "resume_id" => {
                self.turn.iter_mut().for_each(|t| t.printed = true);
                let (backend, id) = (str_of("backend"), str_of("id"));
                let account = self.accounts.get(&backend).cloned().unwrap_or_default();
                self.convs.insert((backend.clone(), account, id.clone()));
                self.branched(&backend, &id);
                // A new conversation has no reading; a renewal's estimate waits for its first.
                if self.resume.get(&backend) != Some(&id) {
                    self.context = self.context.take().filter(|c| c["start"].is_null());
                }
                self.resume.insert(backend, id);
            }
            "context" => self.reading(item),
            "plan" => self.planned(&item["steps"]),
            "limits" => self.usage(item, ts),
            "limited" | "sign_in" | "unresumable" => self.limited(kind, item, ts),
            "stopped" => {
                // The user's Stop, a Pause or a lead's ends the limit; a handoff's stop keeps it [D51].
                if matches!(item["by"].as_str(), Some("user" | "pause" | "lead")) {
                    (self.limit, self.resets, self.refused) = (None, None, None);
                    // A Stop during a summary turn stops the renewal too: nothing carries on (D95).
                    self.renewing = None;
                }
                self.stop_from = item["from"].as_str().map(Into::into);
                self.agents.clear();
                self.halt();
                self.close_all("stopped", item["by"].clone(), ts)
            }
            "compaction" => self.compaction(item["progress"].as_str().unwrap_or("done")),
            "unknown" | "unknown_frame" => self.unknown += 1,
            "note" => match item["event"].as_str() {
                Some("interrupted") => self.close_all("interrupted", item["reason"].clone(), ts),
                Some("rebirth_cut") => {
                    (self.cut, self.switched) = (Some(str_of("turn")), item["switch"] == true)
                }
                Some("go_on") => self.go_on = Some(str_of("turn")),
                Some("compact_failed") => self.compaction_failed(),
                Some("level") => self.took("level", &item["level"]), // the running child confirmed it mid-turn [D166]
                Some("setup") => self.setup(item),
                Some("retuned") => self.retuned(item),
                Some("rewound" | "forked" | "unforked") => self.rewound(item),
                Some("spawn_failed") => self.spawn_settled(&str_of("cid"), true),
                Some("confirmed") => self.confirmed(item),
                Some("peer") if item["phase"] == "sent" => self.messaged(item),
                Some("plan_review") => self.plan_review(item),
                // A limit that came with no time: its account's usage read then gives it [D182].
                Some("limit_resets") if self.limit.is_some() && self.resets.is_none() => {
                    self.resets = item["resets"].as_u64()
                }
                Some("hold") => self.hold = (item["phase"] != "answered").then(|| item.clone()),
                Some("mockup") => self.offered(item),
                Some("owner_started") => self.owner_started(ts),
                Some("signal") => {
                    self.signal = json!({"signal": item["signal"], "from": item["from"], "command": item["command"]})
                }
                Some("worker") => self.worker(item),
                Some("outcome") => self.outcomes.push(item.clone()),
                _ => {}
            },
            _ => {}
        }
    }
}

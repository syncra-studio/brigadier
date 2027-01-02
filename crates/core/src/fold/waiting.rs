//! The one open turn and the messages waiting behind it [D75 T1, T2]. Its edges are its CLI's:
//! Claude's `system/init` and `result`, Codex's `turn/started` and `turn/completed`, OpenCode's
//! `session.execution.*`; which messages it took in, the CLI's receipt for each (Claude's
//! `user_message_uuids`, Codex's `turn/steer` reply, OpenCode's `session.inbox.delivered`).
use super::{Fold, Turn};
use crate::adapters::shell_works;
use serde_json::Value;

/// A lead's whole last message when a wake leaves the user nothing to read: no reply, never shown.
pub const NO_REPLY: &str = "NO_REPLY";

/// What each message that wakes a lead ends with: when to reply, and when to end with the marker.
pub const WAKE: &str = "If the user wrote nothing in this turn, reply only when something is ready for them, went wrong or needs their decision, or when your task or all workers of this step are done. Otherwise do what's needed and make your whole last message the one word NO_REPLY: they see no reply.";

/// Nothing to read: the marker alone, however often said, or white space.
pub fn no_words(text: &str) -> bool {
    text.split_whitespace().all(|w| w == NO_REPLY)
}

/// How long a worker's ask may keep its turn hidden, and a finished result out of it.
const SHORT_MS: u64 = 60_000;

/// Whether a step is real work, not a look or a word to a worker: it edits, runs something,
/// starts a subagent, or calls a tool that may act.
fn works(item: &Value) -> bool {
    match item["step"].as_str() {
        Some("edit" | "agent" | "other") => true,
        Some("run") => {
            let command = item["command"].as_str().or(item["input"].as_str());
            shell_works(command.unwrap_or_default())
        }
        _ => false,
    }
}

impl Turn {
    /// Real work began in it: a quiet turn is the user's to see from here on, never a summary's
    /// or a compaction's [D119].
    pub(super) fn shows(&mut self) {
        self.quiet &= matches!(self.origin.as_str(), "summary" | "compact");
    }

    /// As `shows`, if this step is real work.
    pub(super) fn steps(&mut self, item: &Value) {
        if self.quiet && works(item) {
            self.shows();
        }
    }

    /// Its last message is only the marker, on a turn that isn't the user's: no news of its own.
    pub fn silent(&self) -> bool {
        !self.users && !self.reply.trim().is_empty() && no_words(&self.reply)
    }

    /// A worker's ask woke it, for its parent alone to handle [D119].
    pub fn of_ask(&self) -> bool {
        self.origin.starts_with("result:asks:")
    }

    /// Such a turn ended on words, not the marker: they are for the user after all.
    pub fn tells(&self) -> bool {
        self.of_ask() && !no_words(&self.reply)
    }
}

impl Fold {
    /// Whether the open turn is a worker's ask's, still quiet, and has run too long for a short
    /// answer: from when its agent got it, or the turn before it ended.
    pub fn lasts(&self, now: u64) -> bool {
        let ended = self.last.as_ref().and_then(|l| l["ts"].as_u64());
        let since = |t: &Turn| t.delivered.map(|at| at.max(ended.unwrap_or(0)));
        (self.turn.as_ref().filter(|t| t.quiet && t.of_ask()))
            .and_then(since)
            .is_some_and(|at| now > at.saturating_add(SHORT_MS))
    }

    /// Shows such a turn. Whether it did.
    pub(crate) fn lasting(&mut self, now: u64) -> bool {
        let lasts = self.lasts(now);
        if let Some(t) = self.turn.as_mut().filter(|_| lasts) {
            t.shows();
        }
        lasts
    }

    /// A Stop between turns ends the wait to resume the one the network cut [D339], and a switch
    /// under way, unless it's that switch's own stop of the agent it replaces.
    pub(super) fn halt(&mut self, by: &Value) {
        if let Some(l) = self.last.as_mut().filter(|_| self.turn.is_none()) {
            l["halted"] = true.into();
            if by != "handoff" {
                l["left"] = true.into();
            }
        }
    }

    /// Its CLI started a turn. One while a turn is open joins it: the message its last turn left
    /// is that turn's, and a ⌘Enter split's next start is the same block [D75 T1, D73].
    pub(super) fn turn_started(&mut self, ts: u64) {
        let of = self.woke_of();
        // Only the wake a subagent's end starts is proven to deal with it: a message's, an
        // ask's or a summary's turn that starts first may take it in unseen, and a flag kept
        // past it could be taken by a later wake for other work. It ends here, so a held
        // follow-up waits longer, by design: never early [D48, D108].
        let agent = std::mem::take(&mut self.pending.agent);
        // The agent woke: what a held turn's subagent asked ends, as at any new turn.
        if self.turn.as_ref().is_some_and(|t| t.held) {
            self.close("withdrawn", Value::Null, ts);
        }
        if self.turn.is_none() {
            self.promote();
        }
        if self.turn.is_none() {
            self.turn = Some(Turn {
                id: format!("a{}", self.items),
                origin: "agent".into(),
                of,
                backend: self.backend.clone(),
                ts,
                delivered: Some(ts),
                began: true,
                took: agent,
                ..Default::default()
            });
        }
    }

    /// Its CLI ended the turn: stopped if the user asked, else as the CLI says.
    pub(super) fn turn_ended(&mut self, item: &Value, ts: u64) {
        // An end before its CLI confirmed the open turn's own input is a turn of the CLI's own that
        // took none of ours, as Claude's for a notice at resume: ours waits on [D66; session-design-research D98].
        // One that failed or said something is ours, its receipt lost or late.
        let acking = |c: &String| self.acking.contains_key(c);
        let ok = item["ok"].as_bool().unwrap_or(true);
        // Never a /compact of ours: it may end saying nothing.
        let notice = |t: &Turn| {
            ok && !t.stopping && !t.said && t.delivered.is_none() && t.origin != "compact"
        };
        if (self.turn.as_ref()).is_some_and(|t| notice(t) && t.cid.as_ref().is_some_and(acking)) {
            return;
        }
        // Answered, so taken in: nothing is left to recover. Counted from when it was sent.
        if let Some(t) = self.turn.as_mut().filter(|t| t.said)
            && t.cid
                .as_ref()
                .is_some_and(|c| self.acking.remove(c).is_some())
        {
            t.delivered.get_or_insert(t.ts);
        }
        let stopped = self.turn.as_ref().filter(|t| t.stopping);
        let outcome = match () {
            _ if stopped.is_some() => "stopped",
            _ if ok => "done",
            _ => "failed",
        };
        let by = stopped.map(|t| t.stop_by.clone()).unwrap_or_default();
        self.calls.clear();
        // A compaction its CLI never ended by the turn's end didn't take: its CLI is idle now. So
        // with Brigadier's `/compact` turn that ended with none.
        self.unsettled();
        self.close(outcome, by, ts);
    }

    /// A subagent asks after its parent's turn ended, held for it: the ask gets a turn of its own,
    /// so it waits on the user and can be answered [D128, D131].
    pub(super) fn held_ask(&mut self, ts: u64) {
        if self.turn.is_none() && !self.agents.is_empty() {
            self.turn = Some(super::Turn {
                id: format!("a{}", self.items),
                origin: "agent".into(),
                backend: self.backend.clone(),
                ts,
                delivered: Some(ts),
                began: true,
                held: true,
                ..Default::default()
            });
        }
    }

    /// That turn goes once nothing it was opened for waits, nor an answer its agent may still refuse.
    pub(super) fn unhold(&mut self) {
        if self
            .turn
            .as_ref()
            .is_some_and(|t| t.held && t.asks.is_empty() && self.claimed.is_empty())
        {
            self.close_held();
        }
    }

    /// A turn opened only for a held ask goes, leaving no end of its own.
    pub(super) fn close_held(&mut self) {
        self.closed_now.extend(self.turn.take());
        self.promote();
    }

    /// The first message still waiting is the open turn now: its CLI starts it next.
    /// Inbox rows never promote off a stopped or interrupted turn [D65 Q19, D75 T2].
    pub(super) fn promote(&mut self) {
        let ended = self.last.as_ref().and_then(|l| l["outcome"].as_str());
        let halted = matches!(ended, Some("stopped" | "interrupted"));
        if self.turn.is_none()
            && let Some(at) = self.waiting.iter().position(|w| !(halted && w.inbox))
        {
            self.turn = Some(self.waiting.remove(at));
        }
    }

    /// The steers `turn` joined that its CLI hasn't confirmed: they wait, before what came later.
    pub(super) fn carry(&mut self, turn: &Turn) {
        let child = self
            .child
            .as_ref()
            .filter(|c| !c.exited)
            .map(|c| c.start_us);
        let left = (turn.joined.iter()).filter_map(|cid| {
            let i = self
                .acking
                .get(cid)
                .filter(|i| child.is_some() && i["child"] == Value::from(child))?;
            let s = |k: &str| i[k].as_str().unwrap_or("").to_string();
            Some(Turn {
                id: cid.clone(),
                cid: Some(cid.clone()),
                origin: s("origin"),
                backend: s("backend"),
                text: s("text"),
                parts: i["parts"].clone(),
                ts: i["ts"].as_u64().unwrap_or(0),
                mid: true,
                users: i["origin"] == "user",
                // Quiet as it was when written: a worker's ask its parent answers stays unseen [D119].
                quiet: s("origin").starts_with("result:asks:")
                    || matches!(i["origin"].as_str(), Some("summary" | "compact"))
                    || i["switch"]["quiet"] == true,
                ..Default::default()
            })
        });
        let mut all: Vec<Turn> = left.chain(self.waiting.drain(..)).collect();
        all.sort_by_key(|t| t.ts);
        self.waiting = all;
    }

    /// A waiting message its CLI says the open turn took in: a second bubble in it, never a turn
    /// of its own [D75 T1].
    pub(super) fn join(&mut self, cid: &str) {
        let Some(at) = self
            .waiting
            .iter()
            .position(|w| w.cid.as_deref() == Some(cid))
        else {
            return;
        };
        let Some(t) = self.turn.as_mut() else {
            return;
        };
        let w = self.waiting.remove(at);
        t.took |= w.took;
        t.quiet &= w.quiet;
        t.users |= w.users;
        t.joined.push(cid.into());
        if w.origin == "user" {
            self.sent = w.ts;
        }
        self.joined_now = Some(w);
    }

    /// The open turn, then the messages waiting behind it.
    pub fn turns(&self) -> impl Iterator<Item = &Turn> {
        self.turn.iter().chain(&self.waiting)
    }

    pub fn turns_mut(&mut self) -> impl Iterator<Item = &mut Turn> {
        self.turn.iter_mut().chain(&mut self.waiting)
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
}

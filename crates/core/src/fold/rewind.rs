//! What the fold keeps for rewinding [D384]: each finished turn's place in its CLI's own record.

use super::{Fold, Turn};
use crate::adapters::{self, Cut};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// One finished turn: the Brigadier input it answers and where it sits in the CLI's record.
#[derive(Default, Serialize, Deserialize, Clone)]
pub struct Boundary {
    pub cid: String,
    pub origin: String,
    pub backend: String,
    pub account: String,
    /// The conversation it ran in.
    pub conv: String,
    pub generation: u64,
    /// It started on its own: not mid-turn, not carrying a switch.
    pub whole: bool,
    pub start: Option<String>,
    pub end: Option<String>,
    /// A worker's brief: its lead's words, a place to rewind to and try again as a user's (O72).
    #[serde(default)]
    pub brief: bool,
}

impl Fold {
    /// A turn the CLI really ran; one refused before any output has no place in its record.
    pub(super) fn bound(&mut self, t: &Turn) {
        if !t.began {
            return;
        }
        self.boundaries.push(Boundary {
            cid: t.id.clone(),
            origin: t.origin.clone(),
            backend: t.backend.clone(),
            account: self.accounts.get(&t.backend).cloned().unwrap_or_default(),
            conv: self.resume.get(&t.backend).cloned().unwrap_or_default(),
            generation: self.generation,
            whole: !t.mid && t.switch.is_null(),
            start: t.start.clone(),
            end: t.end.clone(),
            brief: t.parts["brief"] == true,
        });
    }

    pub(super) fn mark(&mut self, item: &Value) {
        let (start, end) = (item["start"].as_str(), item["end"].as_str());
        if let Some(t) = self.turn.as_mut() {
            if let Some(s) = start {
                t.start.get_or_insert_with(|| s.into());
            }
            if let Some(e) = end {
                t.end = Some(e.into());
            }
        } else if let (Some(s), Some(b)) = (start, self.boundaries.last_mut()) {
            b.start.get_or_insert_with(|| s.into());
        }
        if let (Some(e), Some(pin)) = (end, self.pin.get_mut(&self.backend)) {
            *pin = e.into();
        }
    }

    /// Resets what the dropped turns left: their boundaries, the last outcome and any limit or
    /// sign-in they ended on. `convs` keeps every conversation, grants and picks stay [D35].
    pub(super) fn rewound(&mut self, item: &Value) {
        if item["event"] == "forked" {
            return self.forked(item);
        }
        if item["event"] == "unforked" {
            return self.unforked(item);
        }
        if let Some(op) = item["op"].as_str() {
            self.rewinds.insert(op.into());
        }
        if let Some(at) = (self.boundaries.iter()).position(|b| b.cid == item["to"]) {
            self.boundaries.truncate(at);
        }
        let gone = self.turn.take().into_iter().chain(self.waiting.drain(..));
        self.closed_now.extend(gone.collect::<Vec<_>>());
        self.workers.clear(); // no block is held past a rewind [D521]
        self.agents.clear();
        self.calls.clear();
        self.pending = Default::default();
        self.hold = None;
        self.last = None;
        (self.limit, self.resets, self.sign_in, self.refused) = (None, None, None, None);
        let backend = item["backend"].as_str().unwrap_or("").to_string();
        if item["fresh"] == true {
            self.resume.remove(&backend);
        }
        if let Some(id) = item["moved"].as_str() {
            let account = self.accounts.get(&backend).cloned().unwrap_or_default();
            self.convs.insert((backend.clone(), account, id.into()));
            self.resume.insert(backend.clone(), id.into());
        }
        match item["pin"].as_str() {
            Some(pin) => self.pin.insert(backend, pin.into()),
            None => self.pin.remove(&backend),
        };
    }

    /// Replays turn-scoped state up to `seq` through `Active` after a rewind or fork so `Fold`
    /// never diverges from `Thread` (stale cards, mockups, context/compactions, runs, unread dot).
    /// Session-lifetime state (`convs`, `grants`, `accounts`, `models`, `efforts`, `fast`, `picked`,
    /// `rewinds`, `child`, `groups`, `windows`, `cids`, `resume`, `pin`, `boundaries`) stays intact.
    pub(crate) fn replay_active(&mut self, dir: &std::path::Path, seq: u64) -> std::io::Result<()> {
        let mut active = Fold::default();
        let mut push = |item: &Value| {
            if item["kind"] == "note"
                && matches!(
                    item["event"].as_str(),
                    Some("rewound" | "forked" | "unforked")
                )
            {
                return;
            }
            active.push(item);
        };
        // A drawing, an offer or a browser tab that came with a fork is its source's to answer.
        for mut item in crate::fork::inherited(dir) {
            if item["kind"] == "draw_page" {
                item["ask"] = false.into();
            }
            if item["event"] != "draw"
                && item["event"] != "offer"
                && item["kind"] != "browser_handoff"
            {
                push(&item);
            }
        }
        crate::rewind::read_active(dir, |item| {
            if item["f"].as_u64().is_some_and(|f| f <= seq) {
                push(item);
            }
        })?;
        self.plan = active.plan;
        self.mockups = active.mockups;
        self.kept = active.kept;
        self.hold = active.hold;
        self.context = active.context;
        self.cycle = active.cycle;
        self.compactions = active.compactions;
        self.runs = active.runs;
        self.plans = active.plans;
        self.finished = active.finished;
        self.sent = active.sent;
        self.heard = active.heard;
        self.ends = active.ends;
        self.images = active.images;
        self.direct = active.direct;
        self.outcomes = active.outcomes;
        self.carried = active.carried;
        self.last = active.last;
        self.drawing = active.drawing;
        self.offers = active.offers;
        self.handoffs = active.handoffs;
        Ok(())
    }

    /// A fork's start [D1063]: the source's agent and account. An older version's may hold a
    /// conversation of its own too, ending at the answer it forked at: the boundary its first own
    /// message rewinds to, so that never starts an empty conversation [D384].
    fn forked(&mut self, item: &Value) {
        let text = |k: &str| item[k].as_str().unwrap_or("").to_string();
        let (backend, account) = (text("backend"), text("account"));
        if !account.is_empty() {
            self.accounts.insert(backend.clone(), account.clone());
        }
        let Some(conv) = item["moved"].as_str() else {
            return;
        };
        // The source's own conversation, which the first launch forked at the answer: never the
        // fork's to resume or delete [D1089]. One not launched yet begins from the hand-off.
        if item["branch"] == true {
            self.branching.insert(backend.clone());
        } else {
            self.convs
                .insert((backend.clone(), account.clone(), conv.into()));
            self.resume.insert(backend.clone(), conv.into());
        }
        self.boundaries.push(Boundary {
            cid: text("at"),
            origin: "fork".into(),
            backend,
            account,
            conv: conv.into(),
            generation: self.generation,
            whole: false,
            start: None,
            end: item["end"].as_str().map(String::from),
            brief: false,
        });
    }

    /// An older version's fork never launched begins from the hand-off: its own start goes, so its
    /// first own turn rewinds to a new conversation [D90, D1089].
    fn unforked(&mut self, item: &Value) {
        let backend = item["backend"].as_str().unwrap_or("");
        self.resume.remove(backend);
        self.pin.remove(backend);
        self.branching.remove(backend);
        (self.boundaries).retain(|b| b.origin != "fork" || b.backend != backend);
    }

    /// An older version's fork's own conversation, made by its first launch: it holds the fork
    /// point [D1089].
    pub(super) fn branched(&mut self, backend: &str, id: &str) {
        if self.branching.remove(backend) {
            let start = |b: &&mut Boundary| b.origin == "fork" && b.backend == backend;
            for b in self.boundaries.iter_mut().filter(start) {
                b.conv = id.into();
                if let Some(end) = &b.end {
                    self.pin.insert(backend.into(), end.clone());
                }
            }
        }
    }

    /// This conversation's turns: on the agent and account it runs on now, since the last switch.
    /// Drops each account `gone` names: its chat is on the computer's login now, and so are its
    /// turns' rewind points, the same conversation [C40].
    pub fn drop_accounts(&mut self, gone: impl Fn(&str) -> bool) {
        if !self.accounts.values().any(|id| gone(id)) {
            return;
        }
        self.accounts.retain(|_, id| !gone(id));
        for b in &mut self.boundaries {
            if !b.account.is_empty() && gone(&b.account) {
                b.account.clear();
            }
        }
    }

    /// The chat's `backend` turns go on with account `to`, its computer's login removed: the same
    /// conversation, so its rewind points come too [#1056].
    pub fn move_login(&mut self, backend: &str, to: &str) {
        self.accounts.insert(backend.into(), to.into());
        self.moved.insert(backend.into(), to.into());
        for b in &mut self.boundaries {
            if b.backend == backend && b.account.is_empty() {
                b.account = to.into();
            }
        }
    }

    fn current(&self) -> Vec<&Boundary> {
        let account = self
            .accounts
            .get(&self.backend)
            .cloned()
            .unwrap_or_default();
        (self.boundaries.iter())
            .filter(|b| {
                b.generation == self.generation && b.backend == self.backend && b.account == account
            })
            .collect()
    }

    /// The user's messages a rewind can go back to: only boundaries the agent can name exactly.
    pub fn points(&self) -> Vec<String> {
        let Some(adapter) = adapters::get(&self.backend) else {
            return vec![];
        };
        let mine = self.current();
        (mine.iter().enumerate())
            .filter(|(i, b)| {
                let kept = i.checked_sub(1).map(|p| mine[p]);
                (b.origin == "user" || b.brief)
                    && b.whole
                    && adapter.can_cut(&Cut { kept, dropped: b })
            })
            .map(|(_, b)| b.cid.clone())
            .collect()
    }

    /// The turn before `cid`, if any, and `cid`'s turn and every later one.
    pub fn range(&self, cid: &str) -> Option<(Option<Boundary>, Vec<Boundary>)> {
        let mine = self.current();
        let at = mine.iter().position(|b| b.cid == cid)?;
        let kept = at.checked_sub(1).map(|p| mine[p].clone());
        Some((kept, mine[at..].iter().map(|b| (*b).clone()).collect()))
    }
}

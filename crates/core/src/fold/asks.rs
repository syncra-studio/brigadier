//! Requests waiting on the user, by the id their CLI gave them, and what reaches a running turn
//! besides a message: answers, steers and stops [D159, D177].

use super::Fold;
use crate::adapters;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// Every reviewer started by this session (kept under `mockups` for backwards-compatible fold cache).
#[derive(Default, Serialize, Deserialize, Clone)]
pub struct Mockups {
    /// Every reviewer it started: the reviewed one's line tells the review,
    /// in the chat they get none of a worker's rows (D48, D77).
    #[serde(default)]
    pub reviewers: Vec<String>,
}

/// Brigadier's own approval cards, a browser action's and an app's [D518, D31], raised with
/// `outlives`: they outlive the turn that raised them, till answered or withdrawn. One recorded
/// before ends with its turn, as it did then.
pub fn outlives(request: &Value) -> bool {
    request["outlives"] == true
}

/// Whether request `new` takes the place of `old`, a question a limit left up: asked again, or
/// another under its id, as an agent's new conversation may count from the start.
pub(crate) fn again(old: &Value, new: &Value) -> bool {
    old["id"] == new["id"] || old["items"].is_array() && old["items"] == new["items"]
}

impl Fold {
    /// A lost host ends delivered turns; unproven inputs stay available for explicit recovery.
    pub(crate) fn interrupt(&mut self, reason: Value, ts: u64) {
        // Its agent is gone though its exit isn't logged yet: what its inbox held goes as at the exit.
        self.inbox_gone();
        while self.turn.as_ref().is_some_and(|t| t.delivered.is_some()) {
            self.close("interrupted", reason.clone(), ts);
        }
    }

    pub(super) fn stopped(&mut self, item: &Value, ts: u64) {
        // The user's Stop, a Pause or a lead's ends the limit; a handoff's stop keeps it [D51].
        if matches!(item["by"].as_str(), Some("user" | "pause" | "lead")) {
            (self.limit, self.resets, self.refused) = (None, None, None);
            // A Stop during a summary turn stops the renewal too: nothing carries on (D95).
            self.renewing = None;
        }
        self.stop_from = item["from"].as_str().map(Into::into);
        self.agents.clear();
        self.pending = Default::default();
        self.unsettled();
        self.halt();
        self.close_all("stopped", item["by"].clone(), ts)
    }

    /// A new host: what it was delivering is lost, and session grants live as long as the host
    /// that holds them [D193, D238].
    pub(super) fn owner_started(&mut self, ts: u64) {
        self.unsettled();
        let signal = std::mem::take(&mut self.signal);
        let died = signal.is_null();
        self.interrupt(
            serde_json::json!({"owner_restarted": true, "signal": signal}),
            ts,
        );
        self.turns_mut()
            .filter(|t| t.delivered.is_none())
            .for_each(|t| {
                t.died |= died && !t.orphaned && !t.stopping;
                t.orphaned = true;
            });
        self.grants.clear();
        self.granting.clear();
    }

    /// The strip's rows still in its agent's inbox never ran: with its agent gone they wait in the
    /// strip again, never a turn of their own here, so no close makes one the open turn [D65 Q19, D75 T2].
    fn inbox_gone(&mut self) {
        for t in self.waiting.extract_if(.., |t| t.inbox) {
            let cid = t.cid.unwrap_or_default();
            if self.acking.remove(&cid).is_some() {
                let gone = serde_json::json!({"id": cid, "error": "Its agent ended before it read it.", "steer": true, "gone": t.backend});
                self.replies.insert(cid, gone);
            }
        }
    }

    /// Its child ended: what its turns come to, by what it had confirmed.
    pub(super) fn exited(&mut self, item: &Value, ts: u64) {
        let pid = item["pid"].as_i64().unwrap_or(0) as i32;
        let Some(child) = self.child.as_mut().filter(|c| c.pid == pid) else {
            return;
        };
        child.exited = true;
        (self.agents, self.pending) = Default::default();
        let per_turn = adapters::get(&child.backend).is_some_and(|a| a.per_turn());
        self.inbox_gone();
        self.unsettled();
        let clean = item["code"].as_i64() == Some(0);
        let delivered = self.turn.as_ref().is_some_and(|t| t.delivered.is_some());
        let first = self.turn.as_ref().and_then(|t| t.cid.clone());
        // Gone with an error, or killed, before printing anything else: it never read its message.
        let mute = (item["code"].as_i64().is_some_and(|c| c != 0) || !item["signal"].is_null())
            && self.turn.as_ref().is_some_and(|t| !t.printed && !delivered);
        if per_turn && clean && delivered {
            self.close("done", Value::Null, ts);
        } else if first
            .as_ref()
            .is_some_and(|c| !delivered && !mute && self.acking.contains_key(c))
        {
            // It died before confirming its message, which it may have taken: uncertain,
            // as when its owner dies, so a Recover asks its record first [D66].
            let died = super::status::unchosen(&json!({"child_exited": item}));
            self.turns_mut().for_each(|t| {
                t.died |= died && !t.orphaned && !t.stopping;
                t.orphaned = true;
            });
        } else {
            if mute && let Some(c) = first {
                self.acking.remove(&c);
            }
            self.close_all(
                if delivered { "interrupted" } else { "failed" },
                json!({"child_exited": {"code": item["code"], "signal": item["signal"]}}),
                ts,
            );
        }
    }

    /// The child an input asked for: started (`spawned`) or never started (`failed`).
    pub(super) fn spawn_settled(&mut self, cid: &str, failed: bool) {
        if let Some(t) = self.turns_mut().find(|t| t.cid.as_deref() == Some(cid)) {
            t.spawning = failed;
            t.orphaned |= failed;
        }
    }

    /// A request the agent made: pending in its turn until answered, withdrawn or ended. One its
    /// parent agent answers says so (`to: parent`). Brigadier's own with no turn waits by itself.
    pub(super) fn ask(&mut self, item: &Value, ts: u64) {
        let id = item["id"].as_str().unwrap_or("");
        let alone = outlives(&item["request"]) && self.turn.is_none();
        if !alone {
            self.held_ask(ts);
        }
        let mut request = item["request"].clone();
        request["asked"] = ts.into();
        if let Some(to) = self.to(item) {
            request["to"] = to.into();
        }
        if alone {
            self.kept.insert(id.into(), request);
            return;
        }
        let taken = |r: &Value| r["left"].is_u64() && again(r, &request);
        let old = (self.kept.iter()).find_map(|(k, r)| taken(r).then(|| k.clone()));
        if let Some(old) = old {
            self.kept.remove(&old);
            self.closed.insert(old, "withdrawn".into());
        }
        self.plan_asked(&mut request);
        if let Some(t) = self.turn.as_mut().filter(|_| !id.is_empty()) {
            t.asks.insert(id.into(), request);
        }
    }

    /// Who answers a request instead of the user: Brigadier, an exact repeat of a command allowed
    /// for the session, as Codex's and OpenCode's helpers do [D389], or a plain computer use call;
    /// or a worker's parent agent.
    pub fn to(&self, item: &Value) -> Option<&'static str> {
        let r = &item["request"];
        let cwd = &r["cli"]["cwd"];
        // Or a plain `brigadier computer` call, which asks on its own card where it must [D31]; by
        // the line its CLI runs, as a card's may be cut to what matters of it.
        let command = r["grant"]["scope"] == "command";
        if command && (self.grants.iter()).any(|g| crate::adapters::repeat(g, &r["command"], cwd))
            || (command || r["safety"] == true)
                && r["whole"].as_str().is_some_and(crate::agent::computer)
        {
            return Some("brigadier");
        }
        // Or a command its CLI's own check asks about on Full access, till Brigadier has read
        // whether it only deletes in the chat's own folders.
        let full = (self.given.as_ref()).is_some_and(|g| g["level"] == "full");
        if r["safety"] == true && full {
            return Some("brigadier");
        }
        if self.held_for_review(item) {
            return Some("review");
        }
        self.for_parent(item).then_some("parent")
    }

    /// Whether a request goes to the parent agent rather than the user: a worker's question, and
    /// its approval on Auto or Full access, its own or its lead's; past an Ask lead's level, its
    /// approvals stay the user's [D126, D131].
    pub fn for_parent(&self, item: &Value) -> bool {
        let Some(g) = self.given.as_ref().filter(|g| g["worker"] == true) else {
            return false;
        };
        // An app of the user's Mac is the user's to allow [D31]; so is what an app card's page asks.
        if matches!(item["request"]["action"].as_str(), Some("computer" | "app")) {
            return false;
        }
        // A turn the user started in it is the user's conversation: its asks are theirs [D305].
        if self.turn.as_ref().is_some_and(|t| t.direct) {
            return false;
        }
        // On Auto while its check gave no verdict, it asks as it would on Auto [D455].
        item["kind"] == "question"
            || self.turn.as_ref().is_some_and(|t| t.unchecked)
            || [&g["level"], &g["lead"]]
                .iter()
                .any(|l| matches!(l.as_str(), Some("auto" | "full")))
    }

    /// A request Brigadier won't answer goes to its answerer: a delete not proven to stay in the
    /// chat's own folders (a `removal` note), or its own yes refused.
    pub(super) fn hand_on(&mut self, id: &str) {
        let parent = self.for_parent(&json!({"kind": "approval"}));
        let asked = self.turn.as_mut().and_then(|t| t.asks.get_mut(id));
        if let Some(r) = asked.filter(|r| r["to"] == "brigadier") {
            r["to"] = parent.then_some("parent").into();
        }
    }

    /// Whether a card its ended turn left up, or one whose agent refused Brigadier's own answer,
    /// waits on the user, not on its parent agent.
    pub fn left_to_user(&self) -> bool {
        self.kept.values().any(|r| r["to"].is_null()) || self.tried().is_some() || self.open_offer()
    }

    /// When the running turn's agent first refused an answer Brigadier gave for an away user, its
    /// card still up: it's never answered for them again.
    pub fn tried(&self) -> Option<u64> {
        let asks = self.turn.iter().flat_map(|t| t.asks.values());
        asks.filter_map(|r| r["tried"].as_u64()).min()
    }

    /// A pending request leaves, saying why: answered, withdrawn, or how its turn ended.
    pub(super) fn end_ask(&mut self, id: &str, why: &str) {
        // One an answer has claimed is over too: a late refusal must not bring it back.
        (self.claimed).retain(|cid, _| self.claims.get(cid).is_none_or(|c| c != id));
        if self.kept.remove(id).is_some() {
            self.closed.insert(id.into(), why.into());
        }
        let mut left = vec![];
        for t in self.turn.iter_mut().chain(&mut self.waiting) {
            if let Some(r) = t.asks.remove(id) {
                left.push(r);
                self.closed.insert(id.into(), why.into());
                if !t.asks.values().any(|r| r["items"].is_array()) {
                    t.question = None;
                }
            }
        }
        left.iter()
            .for_each(|r| self.plan_left(r, &Value::Null, &Value::Null));
    }

    /// Every pending request of the first turn leaves: the turn ended [D77]. Brigadier's own stays
    /// up, its answer told to the agent as a message; so does a question at a limit (`left`, when).
    pub(super) fn end_asks(&mut self, why: &str, ts: u64) {
        self.claimed.clear();
        let ids: Vec<String> = (self.turn.as_ref())
            .map(|t| t.asks.keys().cloned().collect())
            .unwrap_or_default();
        for id in ids {
            let stays = |r: &Value| outlives(r) || why == "limited" && r["items"].is_array();
            let kept = (self.turn.as_mut()).filter(|t| t.asks.get(&id).is_some_and(stays));
            match kept.and_then(|t| t.asks.remove(&id)) {
                Some(mut r) => {
                    if !outlives(&r) {
                        r["left"] = ts.into();
                    }
                    self.kept.insert(id, r);
                }
                None => self.end_ask(&id, why),
            }
        }
    }

    /// An input that controls the running turn rather than starting one. True when it was one.
    /// An answer claims its request at once, so no second answer gets in; only its delivery
    /// makes it answered, and one never proven delivered stays uncertain, never resent [D60].
    pub(super) fn control(&mut self, item: &Value, cid: &str) -> bool {
        let c = &item["control"];
        match c["kind"].as_str() {
            // An instant command (/compact): the agent's own turn events say what it does.
            Some("command") => true,
            Some("answer") => {
                let id = c["request"].as_str().unwrap_or("");
                let Some(t) = self.turn.as_mut() else {
                    return true;
                };
                if let Some(request) = t.asks.remove(id) {
                    // The turn's question line goes with its last question.
                    if !t.asks.values().any(|r| r["items"].is_array()) {
                        t.question = None;
                    }
                    self.plan_left(&request, &c["decision"], &c["by"]);
                    if c["decision"] == "allowSession" && request["grant"].is_object() {
                        self.granting.insert(cid.into(), request.clone());
                    }
                    self.claimed.insert(cid.into(), request);
                    self.claims.insert(cid.into(), id.into());
                    self.closed.insert(id.into(), "uncertain".into());
                }
                // The user's own answer, or one a lead passed on, shows the quiet turn [D119].
                if let Some(t) = self
                    .turn
                    .as_mut()
                    .filter(|_| c["by"].is_null() || c["by"] == "relayed")
                {
                    t.quiet = false;
                }
                self.unhold();
                true
            }
            Some("interrupt") => {
                if let Some(t) = self.turn.as_mut() {
                    t.stopping = true;
                    t.stop_by = c["by"].clone();
                    self.stop_from = c["from"].as_str().map(Into::into); // a graceful stop logs no `stopped` [C76]
                }
                // The user's Stop or Pause, or a lead's, during a summary turn stops its renewal too (D95).
                if matches!(c["by"].as_str(), Some("user" | "pause" | "lead")) {
                    self.renewing = None;
                }
                true
            }
            // A setup the agent confirms before a turn's message: no turn of its own [D222].
            Some("retune") => true,
            Some("stop_task") => true,
            // The chat's new name for its agent's own thread [D54].
            Some("rename") => true,
            // A waiting row's change in its agent's own inbox [D65 Q19].
            Some("inbox") => true,
            // An answer's images, before it.
            Some("beside") => true,
            // A steer joins the turn that runs; with none running it is a message like any other.
            // One that waits in its agent's inbox for the turn's end waits here too, till its
            // receipt says the turn took it in [D65 Q19, D75 T1]; so does one whose agent's reply
            // says it read it, its bubble below the steps run before that.
            _ => {
                let t = self.turn.as_mut().filter(|t| t.began);
                let read = super::input::reads_later(item);
                let joins =
                    item["steer"] == true && item["delivery"] != "queue" && !read && t.is_some();
                if let Some(t) = t.filter(|_| joins) {
                    // The results that went with it join it too [D48].
                    t.took |= item["took"] == true;
                    // Only another worker's ask keeps a quiet turn quiet [D119].
                    t.quiet &=
                        (item["origin"].as_str()).is_some_and(|o| o.starts_with("result:asks:"));
                    t.users |= item["origin"] == "user";
                    t.joined.push(cid.into());
                }
                // The user's steer is a message they sent: its row's place is this one's, as a turn's.
                if joins && item["origin"] == "user" {
                    self.sent = item["ts"].as_u64().unwrap_or(self.sent);
                }
                joins
            }
        }
    }

    /// An input's delivery: its turn's message reached the agent, or its answer is answered.
    pub(super) fn delivered(&mut self, cid: &str, ts: u64) {
        if let Some(t) = self.turns_mut().find(|t| t.cid.as_deref() == Some(cid)) {
            t.delivered = Some(ts);
        }
        self.delivered_control(cid);
    }

    /// The agent's reply to an input it acks [D222]: success delivers it; an error refuses it with
    /// the agent's reason: its request waits again, or its turn fails. No reply keeps it uncertain.
    pub(super) fn acked(&mut self, item: &Value, ts: u64) {
        let cid = item["id"].as_str().unwrap_or("");
        let Some(input) = self.acking.remove(cid) else {
            return;
        };
        let Some(error) = item["error"].as_str() else {
            // A worker's result taken into the running turn ends the wait on its worker, as one
            // that woke a turn does at its end, but not on one this turn messaged [D48, D151].
            let said = input["origin"]
                .as_str()
                .and_then(|o| o.strip_prefix("result:"));
            let messaged = |w: &str| self.turn.as_ref().is_some_and(|t| t.messaged.contains(w));
            if let Some(w) = said
                .and_then(super::turns::result_of)
                .filter(|w| !messaged(w))
            {
                self.workers.remove(w);
            }
            self.join(cid);
            return self.delivered(cid, ts);
        };
        if let Some(id) = self.claims.remove(cid) {
            // Still open there: it waits for an answer again.
            match (self.turn.as_mut(), self.claimed.remove(cid)) {
                (Some(t), Some(mut r)) => {
                    // Refused what Brigadier said for an away user: the card is the user's now.
                    if input["by"] == "overnight" {
                        r["tried"] = ts.into();
                    }
                    if r["items"].is_array() {
                        t.question = r["items"][0]["text"].as_str().map(Into::into);
                    }
                    t.asks.insert(id.clone(), r);
                    self.closed.remove(&id);
                    self.hand_on(&id);
                }
                _ => drop(self.closed.insert(id, "refused".into())),
            }
        }
        self.granting.remove(cid);
        // Never taken in, it's no turn to come: a stop's promote mustn't open it [D75 T2].
        self.waiting.retain(|w| w.cid.as_deref() != Some(cid));
        let turn = self.turn.as_mut();
        let own = turn.as_ref().is_some_and(|t| t.cid.as_deref() == Some(cid));
        if let Some(t) = turn {
            t.joined.retain(|j| j != cid);
        }
        if let Some(r) = self.replies.get_mut(cid).filter(|_| !own) {
            r["steer"] = input["steer"].clone();
        }
        // A Stop's own (its interrupt cancelled the message unread): its turn ends as the Stop
        // has it, so Resume carries it on [D66].
        if (self.turn.as_ref()).is_some_and(|t| t.cid.as_deref() == Some(cid) && !t.stopping) {
            self.close("failed", serde_json::json!({"refused": error}), ts);
        }
    }

    /// Whether steer `cid` was never read: its agent refused it, a Stop cancelled it, or its agent
    /// ended first. One that was a turn of its own by then is that turn's to say.
    pub fn unread(&self, cid: &str) -> bool {
        (self.replies.get(cid)).is_some_and(|r| r["error"].is_string() && r["steer"] == true)
    }

    /// Written to the agent: delivery, unless only its reply says so [D222].
    pub(super) fn written(&mut self, cid: &str, ts: u64) {
        if !self.acking.contains_key(cid) {
            self.delivered(cid, ts);
        }
    }

    /// A Recover settled an input its agent never confirmed [D66]: its agent's record shows it took
    /// it (`accepted`), it went again inside the input `as`, or neither is known (`unknown`).
    pub(super) fn confirmed(&mut self, item: &Value) {
        let cid = item["cid"].as_str().unwrap_or("");
        // One its agent ended with, taken in unseen: its bubble shows now [D75 T1].
        let taken = item["how"] == "accepted" && self.unread(cid);
        if self.acking.remove(cid).is_some() || taken {
            self.replies.insert(cid.into(), item.clone());
        }
        if taken {
            self.joined_now = Some(super::Turn {
                id: cid.into(),
                origin: item["origin"].as_str().unwrap_or("user").into(),
                text: item["text"].as_str().unwrap_or("").into(),
                parts: item["parts"].clone(),
                ts: item["at"].as_u64().unwrap_or(0),
                ..Default::default()
            });
        }
    }

    /// A control input's delivery: its answer is now answered, and a session grant held.
    pub(super) fn delivered_control(&mut self, cid: &str) {
        if let Some(id) = self.claims.remove(cid) {
            self.closed.insert(id, "answered".into());
        }
        self.claimed.remove(cid);
        if let Some(request) = self.granting.remove(cid) {
            self.grants.push(request);
        }
        self.unhold();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_users_steer_into_a_running_turn_is_its_rows_last_send() {
        let mut f = Fold::default();
        let input = |ts: u64, cid: &str, steer: bool| json!({"kind": "input", "ts": ts, "cid": cid, "origin": "user", "text": "hi", "backend": "fake", "steer": steer});
        f.take(&input(10, "a", false));
        f.take(&json!({"kind": "turn_start", "ts": 11}));
        assert_eq!((f.sent, f.turns().count()), (10, 1));
        f.take(&input(20, "b", true));
        assert_eq!(
            (f.sent, f.turns().count()),
            (20, 1),
            "it joins the turn and moves the row"
        );
    }
}

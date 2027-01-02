//! A model or agent picked: its line at once [D76]; a switch's divider live till the new model runs [D241].

use super::Thread;
use brigadier_frames::system::s;
use serde_json::{Value, json};

impl Thread {
    /// A model picked for the conversation's agent: its line at once, where the user is, and the
    /// next turn on it says nothing more [D76, D124, D125].
    /// What a pick's line needs from before it's folded: the model the agent ran, and whether
    /// another agent was picked. A chat never picked for knows its model only by the CLI's own id,
    /// so one named as the pick is the same model: an effort's change alone says nothing.
    pub(super) fn before_pick(&self, note: &Value) -> (Option<String>, bool, bool) {
        let b = s(note, &["backend"]);
        let ran = || self.ran.clone().filter(|(r, _)| r == b).map(|(_, m)| m);
        let same = note["was"].is_string() && note["was"] == note["name"];
        // While an unapplied pick is on screen, compare against the model that actually ran.
        let given = (self.pick_row.is_some() && self.fold.backend == b)
            .then(|| {
                self.fold
                    .given
                    .as_ref()
                    .and_then(|g| g["model"].as_str().map(String::from))
            })
            .flatten();
        let was = given
            .or_else(|| self.fold.models.get(b).cloned())
            .or_else(|| ran().filter(|_| !same));
        // The note's `was` names `fold.models[b]` (or the first pick): use it only when it names `was`.
        let was_named = self
            .fold
            .models
            .get(b)
            .is_none_or(|m| was.as_deref() == Some(m.as_str()));
        (was, self.fold.picked.is_some(), was_named)
    }

    pub(super) fn picked(
        &mut self,
        note: &Value,
        (was, back, was_named): (Option<String>, bool, bool),
    ) {
        match note["pick"] == true {
            false => self.model_picked(s(note, &["backend"]).into(), was, note, back, was_named),
            true if note["to_label"].is_string() => self.agent_picked(note),
            true => {}
        }
    }

    /// The `from` model name carried by a pending model divider (or a switch row that replaced it).
    fn pick_from(&self) -> Option<String> {
        self.pick_row.and_then(|at| {
            let row = &self.items[at];
            match row["kind"] == "line" {
                true => row["from"].as_str(),
                false => row["wasModel"].as_str(),
            }
            .map(String::from)
        })
    }

    /// Its line names both models as the picker does; picked back from another agent, it reads as
    /// that switch's own, even on the same model.
    fn model_picked(
        &mut self,
        backend: String,
        was: Option<String>,
        note: &Value,
        back: bool,
        was_named: bool,
    ) {
        let model = note["model"].as_str().map(String::from);
        let Some(model) = model.or_else(|| self.fold.models.get(&backend).cloned()) else {
            return;
        };
        let named = |k: &str, id: String| note[k].as_str().map_or(id, String::from);
        let to_name = named("name", model.clone());
        let prev_line = self.pick_row.filter(|&at| self.items[at]["kind"] == "line");
        // Same pending model, only effort or Fast changed: its row stays, under the op that drew it.
        if prev_line.is_some_and(|at| self.items[at]["to"] == to_name) {
            self.ran = Some((backend, model));
            return;
        }
        // Back to the conversation that runs (from another agent or a superseded model pick):
        // the pick it undoes never took effect, so it hides, and only a model changed says so.
        let pending = |at: &mut usize| {
            self.items[*at]["state"] == "next" || self.items[*at]["kind"] == "line"
        };
        let prev_from = self.pick_from();
        let reverted = was.as_deref() == Some(model.as_str())
            || prev_from.as_deref() == Some(to_name.as_str());
        let undone = (reverted || (back && note["to_label"].is_string()))
            .then(|| self.pick_row.take_if(pending));
        if let Some(at) = undone.flatten() {
            self.hide(at);
            self.changed_items.insert(at);
        }
        let Some(from) = was.filter(|m| !m.is_empty() && *m != model && !reverted) else {
            // The next turn names it by this id, no change from the CLI's own for it.
            self.ran = Some((backend, model));
            return;
        };
        let from_name = prev_from.unwrap_or_else(|| match was_named {
            true => named("was", from),
            false => from,
        });
        // Waiting till the running child is on it (`pick_taken`), or the next turn is [D241].
        let at = self.pick_line(
            json!({"kind": "line", "reason": "model", "why": "changed", "live": true,
            "from": from_name, "to": to_name, "op": note["op"]}),
        );
        self.pick_row = Some(at);
        self.ran = Some((backend, model));
    }

    /// Whether the running child is on the model picked: its agent confirmed it, or a request of its
    /// showed it.
    pub(super) fn on_pick(&self) -> bool {
        let picked = self.ran.as_ref().map(|(_, m)| m.as_str());
        (self.fold.given.as_ref()).is_some_and(|g| {
            picked.is_some() && (g["model"].as_str() == picked || g["real"].as_str() == picked)
        })
    }

    /// A model's line says it switched only once the running child is on it. It stays the pick's
    /// till that child shows something more: another pick before then takes its place.
    pub(super) fn pick_taken(&mut self, kind: &str) {
        let line = |at: &usize| self.items[*at]["kind"] == "line";
        let at = self.pick_row.filter(line);
        if let Some(at) = at.filter(|_| matches!(kind, "note" | "model") && self.on_pick()) {
            self.switched(at);
        }
    }

    /// The model's line still waiting when a turn on `backend` starts; another agent's turn, which
    /// no pick of the user's led to, leaves it nothing to wait for.
    pub(super) fn pick_waits(&mut self, backend: &str) -> Option<usize> {
        let at = self
            .pick_row
            .filter(|&at| self.items[at]["kind"] == "line")?;
        if self.ran.as_ref().is_some_and(|(b, _)| b == backend) {
            return Some(at);
        }
        self.pick_row = None;
        self.hide(at);
        self.changed_items.insert(at);
        None
    }

    /// Another agent picked: its switch row at once, which the turn that goes to it takes in
    /// place; every pick its own row [D76, D90].
    fn agent_picked(&mut self, note: &Value) {
        let (to, model) = (s(note, &["to_label"]), s(note, &["name"]));
        let (agent, login) = named(s(note, &["backend"]), to);
        // The same pick at another effort: its row as it is, none hidden and drawn again.
        let same = |at: &usize| {
            let row = &self.items[*at];
            row["state"] == "next"
                && row["toBackend"] == note["backend"]
                && row["to"] == to
                && row["model"] == model
        };
        if let Some(at) = self.pick_row.filter(same) {
            self.items[at]["effort"] = note["effort"].clone();
            self.changed_items.insert(at);
            return;
        }
        // Keep any replaced model divider's `from` name so picking back to this agent names it.
        let was_model = self.pick_from();
        // Waiting for the next turn; only becomes "switching" once that turn actually launches
        // [D241, D98, D229; session-design-research D98, D99].
        let mut row = json!({"kind": "switch", "reason": "picked", "state": "next",
            "from": note["from_label"], "to": to, "model": model, "handoff": true,
            "automatic": false, "text": format!("Switched to {to} · {model}"), "op": note["op"],
            "agent": agent, "login": login, "toBackend": note["backend"], "effort": note["effort"]});
        if let Some(was) = was_model {
            row["wasModel"] = was.into();
        }
        let at = self.pick_line(row);
        self.pick_row = Some(at);
    }

    /// A pick's line where the user is: in the running turn, never folded into its work, as the
    /// new model carries on under it [D124]; between turns in none, so the last one's answer keeps
    /// its actions above it.
    fn pick_line(&mut self, row: Value) -> usize {
        // A pick replaced before anything ran on it never took effect: hide it; one already
        // switching settles to switched.
        if let Some(at) = self.pick_row.take() {
            match self.items[at]["kind"] == "line" || self.items[at]["state"] == "next" {
                true => self.hide(at),
                false => self.switched(at),
            }
            self.changed_items.insert(at);
        }
        self.break_group();
        let at = self.add(row);
        // A block held for its helpers takes the next input as a steer: the line is in it, kept out of its work.
        let turn = self.items[at]["turnId"].as_str().unwrap_or("").to_string();
        if self.open.is_none() && !self.held.contains_key(&turn) {
            self.items[at]["turnId"] = "".into();
        }
        at
    }

    /// A pick's line moved below its turn when the CLI ended it (a steer does) has no turn; the turn
    /// carried on, it's in that block again, or the view splits it and draws its header twice.
    pub(super) fn lines_rejoined(&mut self, from: usize, turn: &str) {
        for at in from..self.items.len() {
            if self.items[at]["turnId"] == "" {
                self.items[at]["turnId"] = turn.into();
                self.changed_items.insert(at);
            }
        }
    }

    /// A peer's row that comes between turns, under a pick's line, is in no turn either, or the turn
    /// above is split and a stopped one draws its header twice. A worker's has its own (`team_row`).
    pub(super) fn under_pick(&self, row: &Value) -> bool {
        s(row, &["kind"]) == "peer"
            && self.open.is_none()
            && (self.items.iter().next_back()).is_some_and(|last| last["turnId"] == "")
    }

    /// A rebirth's divider: done once the fresh conversation names itself, failed if its turn ends first [D88, D112].
    pub(super) fn reborn_shown(&mut self, item: &Value, kind: &str) {
        match kind {
            "resume_id" => self.reborn_ended("done"),
            "turn_end" | "exited" | "stopped" | "failed" => self.reborn_ended("failed"),
            "note" if matches!(s(item, &["event"]), "interrupted" | "spawn_failed") => {
                self.reborn_ended("failed");
            }
            _ => {}
        }
    }

    pub(super) fn reborn_ended(&mut self, progress: &str) {
        if let Some(at) = self.reborn.take() {
            self.items[at]["progress"] = progress.into();
            self.changed_items.insert(at);
        }
    }

    /// The host went before a cut carried on: its divider stops running, till a rebirth runs it again.
    pub(super) fn cut_lost(&mut self) {
        if let Some(at) = self
            .cutting
            .filter(|&at| self.items[at]["progress"] == "running")
        {
            self.items[at]["progress"] = "failed".into();
            self.changed_items.insert(at);
        }
    }

    /// A switch is done once the new model draws a row: not its reasoning alone, nor a CLI ack [D241, D245].
    pub(super) fn switch_shown(&mut self, kind: &str) {
        // The hand-off's summary turn is the old agent's, still part of the switch [D229].
        let summary = self
            .fold
            .turn
            .as_ref()
            .is_some_and(|t| t.origin == "summary");
        let shown = !summary
            && matches!(
                kind,
                "text"
                    | "text_delta"
                    | "tool"
                    | "compaction"
                    | "reasoning"
                    | "reasoning_delta"
                    | "question"
                    | "approval"
                    | "plan"
                    | "image"
            );
        if let Some(at) = self.switching.take_if(|_| shown) {
            self.switched(at);
        }
        // A model taken mid-turn and since at work is no longer a pick to take back.
        let used = |at: &mut usize| self.items[*at]["live"] == false;
        self.pick_row.take_if(|at| shown && used(at));
    }

    /// A switch's turn ended before any output, or a picking one with no cut to carry it on: the
    /// next message goes to it [D125, D241].
    pub(super) fn switch_ended(&mut self, cut: bool) {
        let picked = self.pick_row.filter(|_| !cut);
        // Another agent picked mid-turn took over only at its end: its row moves below the turn's
        // last reply, which its old agent wrote [D557].
        // A model's line too, so it sits between the turns.
        let moved = picked.filter(|&at| at + 1 < self.items.len());
        if let Some(at) = moved {
            let mut row = self.items[at].clone();
            self.hide(at);
            self.changed_items.insert(at);
            for key in ["id", "n", "turnId", "hidden"] {
                row.as_object_mut().map(|o| o.remove(key));
            }
            self.pick_row = None;
            self.pick_row = Some(self.pick_line(row));
        } else if let Some(at) =
            picked.filter(|&at| self.open.is_none() && self.items[at]["turnId"] != "")
        {
            self.items[at]["turnId"] = "".into();
            self.changed_items.insert(at);
        }
        // An agent's or login's switch waits for the input that makes it and runs on till the new
        // one's first output, a model's for the next turn [D229; session-design-research D98].
        let waits = |at: &usize| self.items[*at]["kind"] == "line" || self.fold.picked.is_some();
        let picked = self.pick_row.filter(|at| !cut && !waits(at));
        for at in self.switching.take().into_iter().chain(picked) {
            self.switched(at);
        }
    }

    /// A new switch live: one before it that never settled is done, never left switching.
    pub(super) fn set_switching(&mut self, at: Option<usize>) {
        if let Some(was) = self.switching.filter(|&w| Some(w) != at) {
            self.switched(was);
        }
        self.switching = at;
    }

    /// Its launch gone with no output (exited, never spawned): the switch is settled anyway.
    pub(super) fn switch_orphaned(&mut self) {
        if self.fold.turn.as_ref().is_some_and(|t| t.orphaned) {
            self.set_switching(None);
        }
    }

    fn switched(&mut self, at: usize) {
        match self.items[at]["kind"] == "switch" {
            true => self.items[at]["state"] = "switched".into(),
            false => self.items[at]["live"] = false.into(),
        }
        self.changed_items.insert(at);
    }

    /// A sign-in's notice, once a turn: Claude says it as an API error and again as the result.
    pub(super) fn sign_in_row(&mut self, turn: &str, item: &Value) {
        let plugin = item["server"].as_str().map(crate::library::key);
        let same = |r: &Value| {
            r["kind"] == "notice"
                && r["reason"] == "sign-in"
                && r["turnId"] == turn
                && r["plugin"] == json!(plugin)
        };
        if !self.items.iter().next_back().is_some_and(same) {
            self.kept_row(json!({"kind": "notice", "reason": "sign-in", "text": item["message"], "plugin": plugin}));
        }
    }
}

/// The agent by its logo and the login a switch names, from its side's label, "login (Agent)" or
/// the agent alone (switching.rs) [D133, D226, D231].
pub(super) fn named<'a>(backend: &str, label: &'a str) -> (Option<&'static str>, Option<&'a str>) {
    let agent = crate::adapters::get(backend).map(|a| a.label());
    (
        agent,
        agent.and_then(|a| label.strip_suffix(&format!(" ({a})"))),
    )
}

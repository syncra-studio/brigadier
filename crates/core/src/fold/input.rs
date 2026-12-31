//! An input written to the agent, and the app's `set`: what each sets up for the turn it starts.

use super::{Fold, Turn};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// Another agent's model and effort, picked for the next message.
#[derive(Serialize, Deserialize, Clone)]
pub struct Picked {
    pub backend: String,
    pub model: String,
    pub effort: Option<String>,
    #[serde(default)]
    pub fast: bool,
    /// Its name as the picker shows it; the id where none was given.
    #[serde(default)]
    pub name: String,
    /// Another login of the same agent ("" the computer's login): it goes on there in a new
    /// conversation from the hand-off, as another agent does [D98, D226].
    #[serde(default)]
    pub account: Option<String>,
    /// Both sides as the pick's row named them: the logins, for another login's.
    #[serde(default)]
    pub from_label: String,
    #[serde(default)]
    pub to_label: String,
    /// When (ms): picked while a turn runs, it takes over once that turn hands over. 0 waits for
    /// the user's next message.
    #[serde(default)]
    pub at: u64,
}

impl Picked {
    /// Whether a switch there runs this pick.
    pub fn goes(&self, backend: &str, account: &str, model: Option<&str>) -> bool {
        self.backend == backend
            && self.account.as_deref().is_none_or(|a| a == account)
            && model == Some(&self.model)
    }
}

/// A steer its agent answers only once it reads it: it waits till then, as an inbox row does.
pub(super) fn reads_later(item: &Value) -> bool {
    item["steer"] == true
        && item["ack"] == true
        && crate::adapters::get(item["backend"].as_str().unwrap_or(""))
            .is_some_and(|a| a.steer_waits_for_ack())
}

impl Fold {
    /// The id an input goes under now: each time it was sent again names the next [D66].
    pub fn resent<'a>(&'a self, mut id: &'a str) -> &'a str {
        for _ in 0..16 {
            let next = self.replies.get(id).filter(|r| r["how"] == "resent");
            let Some(next) = next.and_then(|r| r["as"].as_str()) else {
                break;
            };
            id = next;
        }
        id
    }

    /// What the running child takes, as its agent confirmed it: its level, or its `real` model.
    pub(super) fn took(&mut self, k: &str, v: &Value) {
        if let Some(g) = self.given.as_mut().filter(|g| g.is_object()) {
            g[k] = v.clone();
        }
    }

    /// The model its requests run on now, as its agent named it: the next window read is its own.
    pub(super) fn runs_on(&mut self, id: &Value) {
        self.took("real", id);
        if let Some(c) = self.context.as_mut().filter(|c| c["moved"] == true) {
            c["moved"] = Value::Null;
        }
    }

    /// What the child runs with now, confirmed between turns, or that it isn't known.
    pub(super) fn retuned(&mut self, item: &Value) {
        self.gave(&item["setup"], false);
    }

    /// A setup the child runs with. A reused child said its real model once, at its start: kept
    /// while it runs that model [D383].
    fn gave(&mut self, setup: &Value, starts: bool) {
        let real = (self.given.as_ref())
            .filter(|g| !starts && g["model"] == setup["model"])
            .map(|g| g["real"].clone())
            .filter(|r| !r.is_null());
        // The window read is the old model's, and the step that runs may still report it.
        let moved = !starts && (self.given.as_ref()).is_some_and(|g| g["model"] != setup["model"]);
        if let Some(c) = (self.context.as_mut()).filter(|_| moved && self.turn.is_some()) {
            (c["moved"], c["window"], c["of"]) = (true.into(), Value::Null, Value::Null);
        }
        self.given = Some(setup.clone());
        real.inspect(|r| self.took("real", r));
    }

    /// The app's `set` [D129]: the conversation's agent takes the model and effort from its next
    /// turn, which drops a pick; another agent is picked, for the next message [D90].
    pub(super) fn setup(&mut self, item: &Value) {
        let b = item["backend"].as_str().unwrap_or("").to_string();
        let model = item["model"].as_str().unwrap_or("").to_string();
        let effort = item["effort"].as_str().map(String::from);
        let fast = item["fast"] == true;
        self.setup_op = item["op"].as_str().map(String::from);
        if item["pick"] == true {
            // A pick after a refused resume is the user's way on; at a limit the switch takes it.
            self.refused = None;
            self.picked = Some(Picked {
                name: item["name"].as_str().unwrap_or(&model).into(),
                backend: b,
                model,
                effort,
                fast,
                account: item["account"].as_str().map(String::from),
                from_label: item["from_label"].as_str().unwrap_or("").into(),
                to_label: item["to_label"].as_str().unwrap_or("").into(),
                at: item["ts"].as_u64().unwrap_or(0),
            });
            return;
        }
        self.picked = None;
        match fast {
            true => self.fast.insert(b.clone()),
            false => self.fast.remove(&b),
        };
        match effort {
            Some(e) => self.efforts.insert(b.clone(), e),
            None => self.efforts.remove(&b),
        };
        self.models.insert(b, model);
    }

    pub(super) fn input(&mut self, item: &Value, ts: u64) {
        self.cycle_input(item);
        // The user's message, or their own answer to a card, or theirs a lead passed on: another's
        // answer names its `by`.
        let control = &item["control"];
        let relayed = control["by"] == "relayed"
            || control["by"] == "parent"
                && (control["reply"].as_str()).is_some_and(|r| r.starts_with(super::RELAYED));
        if control.is_null() && item["origin"] == "user"
            || control["kind"] == "answer" && (control["by"].is_null() || relayed)
        {
            self.heard = ts;
            self.drawing_heard(item);
            if let Some(t) = self.turn.as_mut().filter(|_| !control.is_null()) {
                t.users = true;
            }
        }
        let str_of = |k: &str| item[k].as_str().unwrap_or("").to_string();
        let cid = str_of("cid");
        if self.cids.is_empty()
            || item["retry_of"]
                .as_str()
                .is_some_and(|id| self.first_inputs.contains(id))
        {
            self.first_inputs.insert(cid.clone());
        }
        *self.cids.entry(cid.clone()).or_default() += 1;
        // Steers a Recover gave back went with this input once it was logged, whatever came of
        // the send: only its own confirmation, or a resend of it, settles them now [D66].
        for c in item["parts"]["back"].as_array().into_iter().flatten() {
            let back = c["cid"].as_str().unwrap_or("");
            if self.acking.remove(back).is_some() {
                let went = json!({"event": "confirmed", "cid": back, "how": "resent", "as": cid, "error": "unconfirmed"});
                self.replies.insert(back.into(), went);
            }
        }
        // A Recover's resend of one its agent never confirmed (`<cid>.r<ms>`) is linked to it by its
        // own frame, so a daemon gone before the link's note still settles it by the retry [D66].
        if let Some(of) =
            (item["retry_of"].as_str()).filter(|of| cid.starts_with(&format!("{of}.r")))
            && self.acking.remove(of).is_some()
        {
            let went = json!({"event": "confirmed", "cid": of, "how": "resent", "as": cid, "error": "unconfirmed"});
            self.replies.insert(of.into(), went);
        }
        if item["ack"] == true {
            let keep = ["text", "parts", "origin", "backend", "steer", "n", "ts"]
                .map(|k| (k, item[k].clone()));
            let mut keep: serde_json::Map<String, Value> =
                keep.into_iter().map(|(k, v)| (k.to_string(), v)).collect();
            // A steer is the running child's to confirm: none other ever will [D66].
            let to = self
                .child
                .as_ref()
                .filter(|c| !c.exited && item["steer"] == true);
            keep.insert("child".into(), to.map(|c| c.start_us).into());
            keep.insert("by".into(), item["control"]["by"].clone());
            self.acking.insert(cid.clone(), Value::Object(keep));
        }
        // The user's words to a worker, a steer too, for its parent's one-line note [D294, D303].
        if item["direct"] == true && !self.direct.iter().any(|d| d["cid"] == cid.as_str()) {
            let text: String = item["text"]
                .as_str()
                .unwrap_or("")
                .chars()
                .take(200)
                .collect();
            self.direct
                .push(json!({"cid": cid, "ts": ts, "text": text, "steer": item["steer"] == true}));
        }
        if item["setup"].is_object() {
            self.gave(&item["setup"], item["starts_child"] == true);
            self.plans.on = item["review"] == true;
        }
        // An answer starts the agent's silence over: the wait on the user was none of its own [D327].
        if item["control"]["kind"] == "answer" {
            self.last_out = self.last_out.max(ts);
            if item["control"]["by"].is_null() && item["control"]["reply"].is_string() {
                self.sent = ts;
            }
        }
        if self.control(item, &cid) {
            return;
        }
        // Brigadier's own inputs, a summary's too, leave what ran for the loop guard [D144].
        if !matches!(
            item["origin"].as_str(),
            Some("system" | "summary" | "compact")
        ) {
            self.runs.ran.clear();
        }
        // A message ends what a held turn's subagent asked, as any new turn ends what waits.
        if self.turn.as_ref().is_some_and(|t| t.held) {
            self.close("withdrawn", Value::Null, ts);
        }
        (self.limit, self.resets) = (None, None);
        self.sign_in = None;
        self.refused = None;
        if !matches!(item["origin"].as_str(), Some("compact" | "summary")) {
            self.hold = None;
        }
        // A switch takes effect with the input that continues it, in the same frame [D51].
        let switch = &item["switch"];
        // The turn it carries on, by that turn's stable id where it's the one just ended; so does
        // Brigadier's resume once the network is back [D339] or a usage limit has reset [C34].
        let back = item["origin"] == "system"
            && [
                crate::send::RECONNECT,
                crate::send::DIED,
                crate::reset::LIMIT_RESET,
            ]
            .iter()
            .any(|t| item["text"] == *t);
        // A wake its CLI started ends the turn it carries on.
        let served = |id: &str| {
            let own = |e: &super::End| e.id == id;
            let of = self.ends.iter().find(|(_, ends)| ends.iter().any(own));
            of.map_or(id, |(turn, _)| turn).to_string()
        };
        if let Some(of) = item["retry_of"]
            .as_str()
            .filter(|_| back || switch["to"]["backend"].is_string())
        {
            let last = self.last.as_ref().filter(|l| l["cid"] == of);
            let of = last.and_then(|l| l["id"].as_str()).unwrap_or(of);
            self.carried.insert(served(of), cid.clone());
        } else if let Some(of) = (cid.strip_prefix("rb-")).filter(|_| switch["quiet"] != true) {
            // A rebirth names the turn it carries on in its id alone; a renewal after a turn's end
            // carries none on.
            self.carried.insert(served(of), cid.clone());
        }
        if let Some(to) = switch["to"]["backend"].as_str() {
            self.generation += 1;
            let account = switch["to"]["account"].as_str().unwrap_or("");
            match account {
                "" => self.accounts.remove(to),
                a => self.accounts.insert(to.into(), a.into()),
            };
            if let Some(m) = switch["to"]["model"].as_str() {
                self.models.insert(to.into(), m.into());
            }
            match switch["to"]["effort"].as_str() {
                Some(e) => self.efforts.insert(to.into(), e.into()),
                None => self.efforts.remove(to),
            };
            match switch["to"]["fast"] == true {
                true => self.fast.insert(to.into()),
                false => self.fast.remove(to),
            };
            // A rebirth or cut renews the same agent, and an automatic move goes past a pick that
            // couldn't run: the pick still waits, for the user's next message then.
            if !matches!(switch["why"].as_str(), Some("rebirth" | "cut")) {
                self.picked = self.picked.take().filter(|_| switch["auto"] == true);
                self.picked.iter_mut().for_each(|p| p.at = 0);
            }
            // For delete, `convs` keeps the old conversation, or the same one's new account.
            if switch["fresh"] == true {
                self.renewing = None;
                self.resume.remove(to);
                self.pin.remove(to);
                // What a renewal sent, for `lull_line`'s growth floor once the first reading comes.
                let sent = json!({"sent": switch["sent"]});
                self.context = switch["sent"].is_u64().then_some(sent);
            } else if let Some(id) = self.resume.get(to) {
                self.convs.insert((to.into(), account.into(), id.clone()));
            }
        } else if switch["why"] == "forked" {
            // A fork's hand-off begins its own conversation: one switch more (D219), and keeps
            // `sent` so `lull_line` and `began_past` know Brigadier started it from a hand-off.
            self.generation += 1;
            if switch["fresh"] == true {
                let sent = json!({"sent": switch["sent"]});
                self.context = switch["sent"].is_u64().then_some(sent);
            }
        }
        if item["origin"] == "summary" {
            // A failed one's retry serves the same turn [session-design-research D113].
            let held = (self.renewing.take())
                .filter(|r| self.last.as_ref().is_some_and(|l| l["id"] == r["turn"]));
            let last = held
                .as_ref()
                .map_or(json!(self.last), |r| r["last"].clone());
            let again = held.is_some();
            self.renewing =
                Some(json!({"why": item["renewing"], "turn": cid, "last": last, "again": again}));
        }
        self.backend = str_of("backend");
        if item["origin"] == "user" {
            self.sent = ts;
        }
        let retry_of = item["retry_of"].as_str().map(String::from);
        // A switch's or recovery's continuation of a turn the user started stays the user's [D305].
        let direct = item["direct"] == true || retry_of.as_deref().is_some_and(|t| self.told(t));
        // Brigadier's own inputs carry on the turn before them; its Resume is the user's click.
        let users = match item["origin"].as_str() {
            Some("system") if item["text"] == crate::send::RESUME => true,
            Some("system" | "summary" | "compact") => {
                self.last.as_ref().is_some_and(|l| l["users"] == true)
            }
            origin => origin == Some("user"),
        };
        // One logged while a turn is open waits behind it, never a second open turn [D75 T1].
        let mid = self.turn.is_some();
        let turn = Turn {
            mid,
            id: cid.clone(),
            cid: Some(cid),
            origin: str_of("origin"),
            backend: str_of("backend"),
            text: str_of("text"),
            parts: item["parts"].clone(),
            retry_of,
            model: item["setup"]["model"].as_str().map(String::from),
            switch: item["switch"].clone(),
            ts,
            spawning: item["starts_child"] == true,
            // A worker's ask its parent answers, a summary turn, Brigadier's `/compact` or a
            // renewal's reply to its hand-off: no news of its own [D119, D92, D31, D76].
            quiet: str_of("origin").starts_with("result:asks:")
                || matches!(item["origin"].as_str(), Some("summary" | "compact"))
                || item["switch"]["quiet"] == true,
            direct,
            users,
            took: item["took"] == true,
            inbox: item["delivery"] == "queue" || reads_later(item),
            ..Default::default()
        };
        match mid {
            true => self.waiting.push(turn),
            false => self.turn = Some(turn),
        }
    }

    /// Whether `turn` is one the user started here, or carries one on, back through the switches.
    fn told<'a>(&'a self, mut turn: &'a str) -> bool {
        loop {
            if self
                .direct
                .iter()
                .any(|d| d["cid"] == turn && d["steer"] != true)
            {
                return true;
            }
            match self.carried.iter().find(|(_, to)| to.as_str() == turn) {
                Some((of, _)) => turn = of,
                None => return false,
            }
        }
    }
}

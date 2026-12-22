//! A parent's workers in its thread, as the old app's TeamSentence and lead rows [D3010]: their
//! start, how each ended as its result came, the lead's or the user's End, and "still running"
//! after the user's Stop [D3009, D3011]. Sentences, never cards; each folds with the work, as a
//! subagent's row does [D118].

use super::Thread;
use serde_json::{Value, json};

impl Thread {
    /// A row that stays out of its turn's work fold, as the user's words do [D99].
    /// Why a new chat didn't start on the account picked with Use, said once [C38].
    /// Why a session isn't on its Use pick [C38]: one with an id is drawn once, however often it
    /// was written.
    /// Computer use's first action in the user's own browser: Brigadier's browser is the better place
    /// for web pages, its words the app's [D2032].
    pub(super) fn account_note(&mut self, item: &Value) {
        // Worker milestone and long-review notes stay logged under the hood without cluttering the user's thread.
        if item["id"]
            .as_str()
            .is_some_and(|k| k.starts_with("worker:"))
        {
            return;
        }
        let row = match item["id"].as_str() {
            Some("other_browser") => json!({"kind": "notice", "reason": "other-browser"}),
            Some("other_sim") => json!({"kind": "notice", "reason": "other-sim"}),
            _ => json!({"kind": "notice", "level": "info", "text": item["text"]}),
        };
        let Some(key) = item["id"].as_str().map(|k| format!("account:{k}")) else {
            self.kept_row(row);
            return;
        };
        if !self.named.contains_key(&key) {
            self.kept_as(row, Some(key));
        }
    }

    /// A new row added once its turn was over, holding nothing, is drawn under that turn's
    /// stamp, in time order [D45].
    pub(super) fn mark_row(&mut self, row: &mut Value) {
        if self.open.is_none() && self.held.is_empty() && !self.turns.is_empty() {
            row["after"] = true.into();
        }
    }

    pub(super) fn turn_id(&self) -> Option<String> {
        self.open.as_ref().map(|o| o.id.clone()).or_else(|| {
            self.turns
                .last()
                .and_then(|t| t["id"].as_str())
                .map(String::from)
        })
    }

    pub(super) fn kept_row(&mut self, row: Value) -> usize {
        self.kept_as(row, None)
    }

    /// A board's Review card it has already, since its Live card: a build switched or built again
    /// draws from the same board.
    pub(super) fn reviewed(&self, item: &Value) -> bool {
        let last =
            |c: &str| (self.items.iter()).rposition(|r| r["kind"] == "board" && r["card"] == c);
        item["event"] == "board" && item["card"] == "review" && last("review") > last("live")
    }

    /// Its kind keeps it out of the work fold; it ends the run of steps before it.
    pub(super) fn kept_as(&mut self, row: Value, id: Option<String>) -> usize {
        self.break_group();
        self.add_as(row, id)
    }

    /// An agent's browser tab handed to the user (pause.ts): one row, kept out of the work fold,
    /// that its hand-back settles in place. A new one on the same tab settles one left waiting.
    pub(super) fn handoff(&mut self, item: &Value) {
        let waiting = (self.items.iter()).rposition(|r| {
            r["kind"] == "browser_handoff" && r["tab"] == item["tab"] && r["status"] == "waiting"
        });
        let done = item["kind"] == "browser_handoff_done";
        if let Some(at) = waiting {
            let row = &mut self.items[at];
            (row["status"], row["note"]) = match done {
                true => (item["status"].clone(), item["note"].clone()),
                false => ("ended".into(), Value::Null),
            };
            self.changed_items.insert(at);
        }
        if !done {
            self.kept_row(json!({"kind": "browser_handoff", "tab": item["tab"],
                "site": item["site"], "reason": item["reason"], "status": "waiting", "note": null}));
        }
    }

    /// Overnight's moments, each written to the log till it's there: drawn once, by its id.
    pub(super) fn overnight(&mut self, item: &Value) {
        let id = format!("overnight:{}", item["id"].as_str().unwrap_or(""));
        // A decision's own note is for the hand-off: the morning report shows it.
        if self.named.contains_key(&id) || item["row"].is_null() {
            return;
        }
        let mut row = item["row"].clone();
        row["kind"] = "overnight".into();
        self.kept_as(row, Some(id));
    }

    /// A `worker` note: `started` joins the start row just before it, so one turn's starts read
    /// as one sentence; `ended` and `still` name every worker they're about.
    pub(super) fn team(&mut self, item: &Value, ts: u64) {
        let ids = match item["phase"].as_str() {
            Some("started") => json!([item["id"]]),
            _ => item["ids"].clone(),
        };
        match item["phase"].as_str() {
            Some("started") => {
                if let Some(id) = item["id"].as_str() {
                    self.over.remove(id);
                }
                // Any reviewer, a mockup's or a worker's: its line is under what it reviews, no row
                // of its own [D48, D77]; by the fold's own index, no old rows read back [D503].
                // Also recognize older logs recorded before `of` was written on reviewer starts.
                let review = item["of"].is_string()
                    || item["title"]
                        .as_str()
                        .is_some_and(|t| t.starts_with("Adversarial review of "));
                if review {
                    self.fold
                        .mockups
                        .reviewers
                        .extend(item["id"].as_str().map(String::from));
                    return;
                }
                if let Some(id) = item["id"].as_str() {
                    self.run_from.insert(id.into(), ts);
                }
                let at = self.items.len().checked_sub(1);
                let turn = self.turn_id();
                let joins = at.and_then(|at| self.items.get(at)).is_some_and(|r| {
                    r["kind"] == "team"
                        && r["word"] == "started"
                        && r["hidden"] != true
                        && r["turnId"] == json!(turn)
                });
                if let Some(at) = at.filter(|_| joins) {
                    if let Some(w) = self.items[at]["workers"].as_array_mut() {
                        w.push(item["id"].clone());
                    }
                    self.changed_items.insert(at);
                    if let Some(id) = item["id"].as_str() {
                        self.items[at]["names"][id] = item["title"].clone();
                        self.runs.insert(id.into(), at);
                    }
                    return;
                }
                let at = self.items.len();
                let mut row = json!({"kind": "team", "word": "started", "workers": ids});
                if let Some(id) = item["id"].as_str() {
                    row["names"] = json!({id: item["title"]});
                }
                self.team_row(row, false, ts);
                if let Some(id) = item["id"].as_str() {
                    self.runs.insert(id.into(), at);
                }
            }
            Some("ended") => {
                let ended = ids.as_array().map_or(&[][..], Vec::as_slice);
                for w in ended.iter().filter_map(Value::as_str) {
                    self.over.insert(w.into());
                    self.run_over(w, ts);
                }
                self.worker_ended(ts);
                // An ended worker's result wakes no one, so a block it alone held folds now [D314, D330].
                self.settle_held(false);
                let shown: Vec<Value> = ended
                    .iter()
                    .filter(|w| {
                        w.as_str()
                            .is_some_and(|id| !self.fold.mockups.reviewers.iter().any(|r| r == id))
                    })
                    .cloned()
                    .collect();
                if !shown.is_empty() {
                    self.team_row(json!({"kind": "team_step", "type": "stopped", "byUser": item["by"] == "user", "rewound": item["by"] == "rewind", "workers": shown}), false, ts);
                }
            }
            // The user's Stop ended the block: the workers that run on hold it no longer.
            Some("still") => {
                self.settle_held(false);
                let shown: Vec<Value> = ids
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|w| {
                        w.as_str()
                            .is_some_and(|id| !self.fold.mockups.reviewers.iter().any(|r| r == id))
                    })
                    .cloned()
                    .collect();
                if !shown.is_empty() {
                    self.team_row(json!({"kind": "team_still", "workers": shown}), false, ts);
                }
            }
            // A result its parent's own `wait` or next message took, never sent: its sentence all
            // the same [D97]. No wake comes for it, so a block it alone held folds now.
            Some("result") => {
                self.team_result(item["result"].as_str().unwrap_or(""), None, ts, ts);
                self.settle_held(false);
            }
            // Stopped, its result waits for the parent's next turn and wakes no one [D314].
            Some("held") => {
                self.worker_ended(ts);
                self.settle_held(false);
            }
            // A result its parent refused, and how that cleared: one kept row per result, changed
            // in place; the block it holds is left alone [C26, D48].
            Some("unsent") => {
                let id = format!("unsent:{}", item["result"].as_str().unwrap_or(""));
                let row = json!({"kind": "notice", "level": item["level"], "text": item["text"]});
                match self.named.get(&id).copied() {
                    Some(at) => {
                        self.items[at]["level"] = row["level"].clone();
                        self.items[at]["text"] = row["text"].clone();
                        self.changed_items.insert(at);
                    }
                    None => {
                        self.kept_as(row, Some(id));
                    }
                }
            }
            // A worker waits on the user, at Ask: a block its turn left open waits with it [D551].
            Some("waits") => {
                (self.asking).extend(
                    ids.as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(Value::as_str)
                        .map(String::from),
                );
                self.worker_waits(ts);
                self.review_waits();
            }
            Some("waited") => {
                (ids.as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str))
                .for_each(|w| {
                    self.asking.remove(w);
                });
                self.end_wait(ts);
                self.review_waits();
            }
            // The user's own message to it, in its tab or by its To chip [D293, D303]: one that had
            // ended works again.
            Some("messaged") => {
                let shown: Vec<Value> = ids
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|w| {
                        w.as_str()
                            .is_some_and(|id| !self.fold.mockups.reviewers.iter().any(|r| r == id))
                    })
                    .cloned()
                    .collect();
                for w in shown.iter().filter_map(Value::as_str) {
                    self.runs_again(w, ts);
                }
                if !shown.is_empty() {
                    self.team_row(json!({"kind": "team_step", "type": "messaged", "byUser": true, "workers": shown, "text": item["text"]}), false, ts);
                }
            }
            // The user's Pause and Resume [D3041].
            Some(p @ ("paused" | "resumed")) => {
                let shown: Vec<Value> = ids
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|w| {
                        w.as_str()
                            .is_some_and(|id| !self.fold.mockups.reviewers.iter().any(|r| r == id))
                    })
                    .cloned()
                    .collect();
                if !shown.is_empty() {
                    self.team_row(
                        json!({"kind": "team_step", "type": p, "workers": shown}),
                        false,
                        ts,
                    );
                }
            }
            _ => {}
        }
    }

    /// A result's input `cid`, the wake's or a steer's: its row once, however often it comes in.
    /// `to`: when it came, which a wait in the queue can put before `ts`.
    pub(super) fn result_row(&mut self, rest: &str, cid: &str, ts: u64, to: u64) {
        let key = Some(format!("result:{cid}"));
        let waits = self.results.iter().any(|(k, ..)| *k == key);
        if !waits && !key.as_ref().is_some_and(|k| self.named.contains_key(k)) {
            self.team_result(rest, key, ts, to);
        }
    }

    /// A result's input (`result:<how>:<worker>[:merged=<base>|:unmerged=<base>][:open|:wakes]`): how it
    /// ended and whether it merged back [D97], in its place once no step runs.
    fn team_result(&mut self, rest: &str, key: Option<String>, ts: u64, to: u64) {
        // One whose worker has a later task open leaves it at work.
        let open = rest.strip_suffix(":open");
        let rest = open.unwrap_or(rest.strip_suffix(":wakes").unwrap_or(rest));
        let (how, wid) = rest.split_once(':').unwrap_or(("finished", rest));
        // A worker's ask to its parent is no row in the parent's thread [D121].
        if how == "asks" {
            return;
        }
        let (wid, merge) = wid.split_once(':').unwrap_or((wid, ""));
        if self.fold.mockups.reviewers.iter().any(|r| r == wid) {
            self.worker_ended(ts);
            return;
        }
        // A stop its End's row already said reads once, in that row's place [D328].
        let said = how == "stopped" && self.over.contains(wid);
        if open.is_none() {
            self.over.insert(wid.into());
        }
        let run = self.run_over(wid, to);
        if open.is_some() {
            self.run_from.insert(wid.into(), to);
        }
        self.worker_ended(ts);
        let merge = json!(
            (merge.split_once('=')).map(|(m, into)| json!({"into": into, "ok": m == "merged"}))
        );
        let word = match how {
            "finished" => "finished",
            "stopped" => "stopped",
            _ => "failed",
        };
        // The block's newest row on this worker says just that, nobody's message to it since: its
        // next task's end, or one end told by both a note and an input, is no second row.
        let turn = self.turn_id().unwrap_or_default();
        let from = self.first_rows.get(&turn).copied();
        let on = |r: &Value| {
            (r["workers"].as_array()).is_some_and(|all| all.iter().any(|each| each == wid))
        };
        let row = (from.unwrap_or(self.items.len())..self.items.len())
            .rev()
            .find(|&at| {
                let r = &self.items[at];
                (r["turnId"] == turn.as_str() || r["turnId"] == "") && on(r)
            });
        // One still waiting to land, when it came after that row.
        let waits = (self.results.iter().rev())
            .find(|(_, came, r)| on(r) && row.is_none_or(|at| at < *came));
        let told = waits.map(|(_, _, r)| r).or(row.map(|at| &self.items[at]));
        if told.is_some_and(|r| {
            r["kind"] == "team" && r["how"] == how && r["merge"] == merge && r["hidden"] != true
        }) {
            return;
        }
        // How this run ended, in its place and kept as it was, whatever its worker does next: its
        // start row keeps its start [D103, D175, D328]. It is also its wake's input.
        let mut row = json!({"kind": "team", "word": word, "how": how, "workers": [wid],
            "merge": merge, "hidden": said});
        if let Some(run) = run {
            row["runs"] = json!({wid: run});
        }
        self.results.push((key, self.items.len(), row));
        self.land_results(false, ts);
    }

    /// A worker's run is over: the start row it last joined keeps its start, never reading the
    /// worker's later state, as the row of how it ended says that [D328]. The run's own times,
    /// when its start is known, written once.
    fn run_over(&mut self, wid: &str, to: u64) -> Option<Value> {
        let run = (self.run_from.remove(wid)).map(|from| json!({"from": from, "to": to.max(from)}));
        let Some(at) = self.runs.remove(wid) else {
            return run;
        };
        let row = &mut self.items[at];
        if !row["done"].is_array() {
            row["done"] = json!([]);
        }
        if let Some(done) = row["done"]
            .as_array_mut()
            .filter(|d| !d.iter().any(|x| x == wid))
        {
            done.push(wid.into());
            self.changed_items.insert(at);
        }
        if let Some(run) = &run {
            self.items[at]["runs"][wid] = run.clone();
        }
        run
    }

    /// A message to a worker that had ended starts its next run.
    pub(super) fn runs_again(&mut self, wid: &str, ts: u64) {
        if self.over.remove(wid) {
            self.run_from.insert(wid.into(), ts);
        }
    }

    /// An image made, one row from its start to its end, out of the turn's work fold as the
    /// user's words are; a worker's comes to its parent's thread too [D289].
    pub(super) fn image(&mut self, item: &Value) {
        let id = format!("image-{}", item["id"].as_str().unwrap_or(""));
        let row = json!({"kind": "image", "progress": item["progress"], "attachment": item["attachment"],
            "name": item["name"], "prompt": item["prompt"], "error": item["error"], "from": item["from"]});
        if let Some(at) = self.named.get(&id).copied() {
            // An end that names no prompt (OpenCode's notice) keeps the start's.
            let kept = |(k, v): &(&String, &Value)| !(*k == "prompt" && v.is_null());
            for (k, v) in row.as_object().into_iter().flatten().filter(kept) {
                self.items[at][k] = v.clone();
            }
            self.changed_items.insert(at);
            return;
        }
        self.kept_as(row, Some(id));
    }
}

impl Thread {
    /// A `shell` note: a `!` command the user ran [D316]. `start` adds its row, out of the work
    /// fold; `end` sets how it ended and its newest output in place.
    pub(super) fn shell(&mut self, item: &Value) {
        let id = format!("shell:{}", item["id"].as_str().unwrap_or(""));
        let at = match self.named.get(&id).copied() {
            Some(at) => at,
            None => self.kept_as(
                json!({"kind": "shell", "cmd": item["id"], "command": item["command"], "progress": "running", "output": "", "exitCode": null}),
                Some(id),
            ),
        };
        if item["phase"] == "end" {
            for k in ["progress", "exitCode", "output", "ms", "error"] {
                self.items[at][k] = item[k].clone();
            }
            self.changed_items.insert(at);
        }
    }

    /// Whether a worker waits on the user: only one still at work, as a Stop or a failure lets go
    /// of them all [D3011].
    pub(super) fn worker_asks(&self) -> bool {
        self.asking.iter().any(|w| self.fold.workers.contains(w))
    }

    /// With no turn running, a worker's wait on the user is the newest held block's, from `ts`.
    pub(super) fn worker_waits(&mut self, ts: u64) {
        if self.open.is_some() || !self.worker_asks() {
            return;
        }
        let held = self.held.values_mut().map(|(o, _)| o).max_by_key(|o| o.at);
        if let Some(o) = held.filter(|o| o.wait.is_none()) {
            o.wait = Some(ts);
            self.turns[o.at]["waitingSince"] = ts.into();
            self.changed_turns.insert(o.at);
        }
    }

    /// Each held plan's card says whether its reviewer waits on the user, read from the workers
    /// known to wait, so it holds whatever order the notes came in and after a reload (proposed,
    /// C71); the composer's cards go again when it changes.
    pub(super) fn review_waits(&mut self) {
        for at in self.pending.clone() {
            let review = &self.items[at]["request"]["review"];
            let Some(by) = review["by"].as_str() else {
                continue;
            };
            let waits = self.asking.contains(by);
            if review["waits"].as_bool().unwrap_or(false) != waits {
                self.items[at]["request"]["review"]["waits"] = waits.into();
                self.pending_changed = true;
                self.changed_items.insert(at);
            }
        }
    }
}

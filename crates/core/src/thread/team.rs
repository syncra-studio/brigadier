//! A parent's workers in its thread, as the old app's TeamSentence and lead rows [D3010]: their
//! start, how each ended as its result came, the lead's or the user's End, and "still running"
//! after the user's Stop [D3009, D3011]. Sentences, never cards; each folds with the work, as a
//! subagent's row does [D118].

use super::Thread;
use serde_json::{Value, json};

impl Thread {
    /// A worker's row, its own and never a step under a group's header, folds with its turn's
    /// work as a subagent's does [D115, D118].
    pub(super) fn team_row(&mut self, row: Value) {
        self.break_group();
        self.add(row);
    }

    /// A row that stays out of its turn's work fold, as the user's words do [D99].
    /// Why a new chat didn't start on the account picked with Use, said once [C38].
    /// Why a session isn't on its Use pick [C38]: one with an id is drawn once, however often it
    /// was written.
    pub(super) fn account_note(&mut self, item: &Value) {
        let row = json!({"kind": "notice", "level": "info", "text": item["text"]});
        let Some(key) = item["id"].as_str().map(|k| format!("account:{k}")) else {
            self.kept_row(row);
            return;
        };
        if !self.named.contains_key(&key) {
            self.kept_as(row, Some(key));
        }
    }

    pub(super) fn kept_row(&mut self, row: Value) -> usize {
        self.kept_as(row, None)
    }

    fn kept_as(&mut self, row: Value, id: Option<String>) -> usize {
        self.break_group();
        let at = self.add_as(row, id);
        if let Some(o) = self.open.as_mut() {
            o.kept.push(at as u64 + 1);
        }
        at
    }

    /// A mockup's variant worker's start is said by its mockup's own row: it leaves its start row, which
    /// goes once it names no one.
    pub(super) fn unlisted(&mut self, wid: &Value) {
        let starts = |r: &Value| {
            r["kind"] == "team"
                && r["word"] == "started"
                && r["workers"].as_array().is_some_and(|w| w.contains(wid))
        };
        let Some(at) = self.items.iter().rposition(starts) else {
            return;
        };
        if let Some(w) = self.items[at]["workers"].as_array_mut() {
            w.retain(|x| x != wid);
            if w.is_empty() {
                self.items[at]["hidden"] = true.into();
            }
        }
        self.changed_items.insert(at);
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
                let at = self.items.len().checked_sub(1);
                let joins = at.and_then(|at| self.items.get(at)).is_some_and(|r| {
                    r["kind"] == "team" && r["word"] == "started" && r["hidden"] != true
                });
                if let Some(at) = at.filter(|_| joins) {
                    if let Some(w) = self.items[at]["workers"].as_array_mut() {
                        w.push(item["id"].clone());
                    }
                    self.changed_items.insert(at);
                    return;
                }
                self.team_row(json!({"kind": "team", "word": "started", "workers": ids}));
            }
            Some("ended") => {
                let ended = ids.as_array().map_or(&[][..], Vec::as_slice);
                self.over
                    .extend(ended.iter().filter_map(Value::as_str).map(String::from));
                self.worker_ended(ts);
                // An ended worker's result wakes no one, so a block it alone held folds now [D314, D330].
                self.settle_held(false);
                self.team_row(json!({"kind": "team_step", "type": "stopped", "byUser": item["by"] == "user", "workers": ids}));
            }
            // The user's Stop ended the block: the workers that run on hold it no longer.
            Some("still") => {
                self.settle_held(false);
                self.team_row(json!({"kind": "team_still", "workers": ids}));
            }
            // A result its parent's own `wait` or next message took, never sent: its sentence all
            // the same [D97]. No wake comes for it, so a block it alone held folds now.
            Some("result") => {
                self.team_result(item["result"].as_str().unwrap_or(""), ts);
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
                        let at = self.kept_as(row, Some(id)) as u64 + 1;
                        // Out of the block its workers hold too, which its result carries on [D59].
                        if self.open.is_none() {
                            self.held.values_mut().for_each(|(o, _)| o.kept.push(at));
                        }
                    }
                }
            }
            // A worker waits on the user, at Ask: its block waits with it, that time waited [D551].
            Some("waits") => {
                (self.asking).extend(
                    ids.as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(Value::as_str)
                        .map(String::from),
                );
                if self.asking.iter().any(|w| self.fold.workers.contains(w)) {
                    self.worker_waits(ts);
                }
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
            // The user's own message to it, in its tab or by its To chip [D293, D303].
            Some("messaged") => {
                self.team_row(json!({"kind": "team_step", "type": "messaged", "byUser": true, "workers": ids, "text": item["text"]}));
            }
            // The user's Pause and Resume [D3041].
            Some(p @ ("paused" | "resumed")) => {
                self.team_row(json!({"kind": "team_step", "type": p, "workers": ids}));
            }
            _ => {}
        }
    }

    /// A result's input (`result:<how>:<worker>[:merged=<base>|:unmerged=<base>][:open|:wakes]`): how it
    /// ended and whether it merged back [D97], in its place.
    pub(super) fn team_result(&mut self, rest: &str, ts: u64) {
        // One whose worker has a later task open leaves it at work.
        let open = rest.strip_suffix(":open");
        let rest = open.unwrap_or(rest.strip_suffix(":wakes").unwrap_or(rest));
        let (how, wid) = rest.split_once(':').unwrap_or(("finished", rest));
        // A worker's ask to its parent is no row in the parent's thread [D121].
        if how == "asks" {
            return;
        }
        let (wid, merge) = wid.split_once(':').unwrap_or((wid, ""));
        if open.is_none() {
            self.over.insert(wid.into());
        }
        self.worker_ended(ts);
        let merge =
            (merge.split_once('=')).map(|(m, into)| json!({"into": into, "ok": m == "merged"}));
        let word = match how {
            "finished" => "finished",
            "stopped" => "stopped",
            _ => "failed",
        };
        // Hidden: its batch's row says it once all are done, its merge there opened or in the
        // Workers tab [D103, D175]; the row stays as its wake's input.
        self.team_row(
            json!({"kind": "team", "word": word, "workers": [wid], "merge": merge, "hidden": true}),
        );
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
        self.break_group();
        let at = self.add_as(row, Some(id));
        if let Some(o) = self.open.as_mut() {
            o.kept.push(at as u64 + 1);
        }
    }
}

impl Thread {
    /// A `shell` note: a `!` command the user ran [D316]. `start` adds its row, out of the work
    /// fold; `end` sets how it ended and its newest output in place.
    pub(super) fn shell(&mut self, item: &Value) {
        let id = format!("shell:{}", item["id"].as_str().unwrap_or(""));
        let at = match self.named.get(&id).copied() {
            Some(at) => at,
            None => {
                self.break_group();
                let row = json!({"kind": "shell", "cmd": item["id"], "command": item["command"], "progress": "running", "output": "", "exitCode": null});
                let at = self.add_as(row, Some(id));
                if let Some(o) = self.open.as_mut() {
                    o.kept.push(at as u64 + 1);
                }
                at
            }
        };
        if item["phase"] == "end" {
            for k in ["progress", "exitCode", "output", "ms", "error"] {
                self.items[at][k] = item[k].clone();
            }
            self.changed_items.insert(at);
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

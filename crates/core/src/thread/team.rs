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

    /// A new row: hidden in a quiet turn; one added once its turn was over, holding nothing, is
    /// drawn under that turn's stamp, in time order [D45].
    pub(super) fn mark_row(&mut self, row: &mut Value) {
        if self.open.is_none() && self.held.is_empty() && !self.turns.is_empty() {
            row["after"] = true.into();
        }
        self.quiet_row(row);
    }

    /// A row of a quiet turn is hidden, unless it asks the user or the user's own words join it.
    pub(super) fn quiet_row(&mut self, row: &mut Value) {
        if let Some(o) = self.open.as_mut().filter(|o| o.quiet) {
            match row["kind"].as_str() {
                Some("approval" | "question" | "compaction") => {}
                // How a worker's run ended: its start row no longer says it [D328].
                Some("team") if row["word"] != "started" => {}
                Some("message") if row["origin"] == "user" => {
                    o.quiet = false;
                    self.turns[o.at]["quiet"] = false.into();
                    self.changed_turns.insert(o.at);
                }
                _ => row["hidden"] = true.into(),
            }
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

    /// A mockup's moment in its lead's chat, as a few frozen words, out of the work fold: started,
    /// a round drawn, notes sent, the pick, built, a variant lost, stopped, ended [mockup-rebuild D46].
    pub(super) fn mockup_row(&mut self, item: &Value) {
        let letter = item["letter"].as_str().unwrap_or("");
        let n = |k: &str, one: &str| match item[k].as_u64().unwrap_or(0) {
            1 => format!("1 {one}"),
            n => format!("{n} {one}s"),
        };
        let on: Vec<&str> = (item["on"].as_array().into_iter().flatten())
            .filter_map(Value::as_str)
            .collect();
        let on = match on.split_last() {
            Some((last, rest)) if !rest.is_empty() => format!("{} and {last}", rest.join(", ")),
            _ => on.join(""),
        };
        let text = match item["phase"].as_str().unwrap_or("") {
            "started" => format!("Started a mockup · {}", n("count", "variant")),
            "ready" => format!("Round {} drawn", item["ready"].as_u64().unwrap_or(1)),
            "notes" => format!("You sent {} on {on}", n("count", "note")),
            "picked" => format!("You picked {letter}"),
            "built" => format!("{letter} built"),
            "lost" => format!("{letter} couldn’t be drawn"),
            "reviewed" => {
                let by = item["reviewer"]
                    .as_str()
                    .map_or(String::new(), |r| format!(" by {r}"));
                match item["findings"].as_u64().unwrap_or(0) {
                    0 => format!("Reviewed{by}: no findings"),
                    _ => format!(
                        "Reviewed{by}: {}, {} fixed",
                        n("findings", "finding"),
                        item["fixed"]
                    ),
                }
            }
            "stopped" => "Mockup stopped".into(),
            "failed" => "Mockup couldn’t start".into(),
            "ended" => "Mockup ended".into(),
            _ => return,
        };
        if item["phase"] == "started" {
            self.unbatch(&item["id"]);
        }
        let row = json!({"kind": "mockup", "worker": item["id"], "text": text});
        if let Some(picked) = self.picked.take() {
            self.team_row(picked);
        }
        // The pick is in the block of the build and its review, its first row; between turns it
        // waits for the turn it wakes.
        match item["phase"] == "picked" {
            true if self.open.is_none() && self.held.is_empty() => self.picked = Some(row),
            true => self.team_row(row),
            false => {
                // One while its block is held by the build stays out of that block's fold too.
                let at = self.kept_row(row);
                let turn = self.items[at]["turnId"].as_str().unwrap_or("").to_string();
                if let Some((o, _)) = self.held.get_mut(&turn).filter(|_| self.open.is_none()) {
                    o.kept.push(at as u64 + 1);
                }
            }
        }
    }

    /// A mockup's worker leaves its batch's start row: "Started a mockup" says it, and the batch
    /// row's words would change as it works [mockup-rebuild D46]. Alone in it, the row goes.
    fn unbatch(&mut self, wid: &Value) {
        let Some(at) = (self.items.iter()).rposition(|r| {
            r["kind"] == "team"
                && r["word"] == "started"
                && r["workers"].as_array().is_some_and(|w| w.contains(wid))
        }) else {
            return;
        };
        let row = &mut self.items[at];
        if let Some(w) = row["workers"].as_array_mut() {
            w.retain(|x| x != wid);
            if w.is_empty() {
                row["hidden"] = true.into();
            }
        }
        self.changed_items.insert(at);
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
                    if let Some(id) = item["id"].as_str() {
                        self.runs.insert(id.into(), at);
                    }
                    return;
                }
                let at = self.items.len();
                self.team_row(json!({"kind": "team", "word": "started", "workers": ids}));
                if let Some(id) = item["id"].as_str() {
                    self.runs.insert(id.into(), at);
                }
            }
            Some("ended") => {
                let ended = ids.as_array().map_or(&[][..], Vec::as_slice);
                for w in ended.iter().filter_map(Value::as_str) {
                    self.over.insert(w.into());
                    self.run_over(w);
                }
                self.worker_ended(ts);
                // An ended worker's result wakes no one, so a block it alone held folds now [D314, D330].
                self.settle_held(false);
                // A mockup's worker ended is its "Mockup ended" or "Mockup stopped" row, not a second one.
                let mockup = |id: &Value| {
                    (self.items.iter()).any(|r| r["kind"] == "mockup" && r["worker"] == *id)
                };
                if ended.is_empty() || !ended.iter().all(mockup) {
                    self.team_row(json!({"kind": "team_step", "type": "stopped", "byUser": item["by"] == "user", "rewound": item["by"] == "rewind", "workers": ids}));
                }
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
            // The user's own message to it, in its tab or by its To chip [D293, D303]: one that had
            // ended works again.
            Some("messaged") => {
                for w in ids
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                {
                    self.over.remove(w);
                }
                self.team_row(json!({"kind": "team_step", "type": "messaged", "byUser": true, "workers": ids, "text": item["text"]}));
            }
            // The user's Pause and Resume [D3041].
            Some(p @ ("paused" | "resumed")) => {
                self.team_row(json!({"kind": "team_step", "type": p, "workers": ids}));
            }
            _ => {}
        }
    }

    /// A result's input `cid`, the wake's or a steer's: its row once, however often it comes in.
    pub(super) fn result_row(&mut self, rest: &str, cid: &str, ts: u64) {
        let key = format!("result:{cid}");
        if !self.named.contains_key(&key) {
            self.named.insert(key, self.items.len());
            self.team_result(rest, ts);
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
        // A stop its End's row already said reads once, in that row's place [D328].
        let said = how == "stopped" && self.over.contains(wid);
        if open.is_none() {
            self.over.insert(wid.into());
        }
        self.run_over(wid);
        self.worker_ended(ts);
        let merge =
            (merge.split_once('=')).map(|(m, into)| json!({"into": into, "ok": m == "merged"}));
        let word = match how {
            "finished" => "finished",
            "stopped" => "stopped",
            _ => "failed",
        };
        // How this run ended, in its place and kept as it was, whatever its worker does next: its
        // start row keeps its start [D103, D175, D328]. It is also its wake's input.
        self.team_row(
            json!({"kind": "team", "word": word, "how": how, "workers": [wid],
            "merge": merge, "hidden": said}),
        );
    }

    /// A worker's run is over: the start row it last joined keeps its start, never reading the
    /// worker's later state, as the row of how it ended says that [D328].
    fn run_over(&mut self, wid: &str) {
        let Some(at) = self.runs.remove(wid) else {
            return;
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

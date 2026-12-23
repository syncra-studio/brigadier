//! A subagent's own steps, kept on its row for the side panel: the thread shows only that it
//! started and how it ended [D78, D115]. A step carries no output, so a row
//! sent again on each step stays small.

use super::{Open, Thread};
use crate::fold::DUE_MS;
use serde_json::{Value, json};
use std::collections::BTreeSet;

impl Thread {
    /// The subagent row a request at row `at` is for, or asked inside.
    pub(super) fn agent_of(&self, at: usize) -> Option<usize> {
        let row = &self.items[at];
        let r = &row["request"];
        let id = r["parent"].as_str().or(r["tool"].as_str())?;
        let turn = row["turnId"].as_str().unwrap_or("");
        // Or one of its own steps asks (Claude names the step, not the subagent).
        let step = |c: usize| format!("{}:{id}", self.items[c]["id"].as_str().unwrap_or(""));
        let in_log = |c: &usize| {
            (self.items[*c]["log"].as_array().into_iter().flatten())
                .any(|s| s["id"] == step(*c).as_str())
        };
        (self
            .row_of(turn, id)
            .or_else(|| self.children.values().copied().find(in_log)))
        .filter(|&a| self.items[a]["kind"] == "childAgent")
    }

    /// A turn's end: its work folds now, or, with no reply yet while in-process CLI subagents it
    /// started run on, it stays one open block. After a reply it folds at once. Independent
    /// background workers live in their own sessions, so the lead's block settles cleanly; a
    /// subagent still running stays shown, out of the fold.
    pub(super) fn end_work(&mut self, o: Open, status: &str, ts: u64) {
        self.undrawn();
        if status != "done" && !o.cut() {
            self.end_turn_children(&o.id, o.at, status, ts);
        }
        let helpers = self.helpers(&o.id);
        // A summary turn is never held.
        let waits = o.cut() || !o.replied();
        if helpers > 0 && waits && self.turns[o.at]["summary"] != true {
            self.turns[o.at]["helpers"] = helpers.into();
            self.turns[o.at]["held"] = true.into();
            self.ended = Some(o.clone());
            self.held.insert(o.id.clone(), (o, Value::Null));
            self.worker_waits(ts);
        } else {
            let mut o = o;
            self.project(&mut o, Some((status, ts)));
            self.ended = Some(o);
        }
    }

    /// A worker ended, by its result or an End: a block held meanwhile counts its time up to now,
    /// and no longer waits on the user for it [D551].
    pub(super) fn worker_ended(&mut self, ts: u64) {
        let over = &self.over;
        self.asking.retain(|w| !over.contains(w));
        self.end_wait(ts);
        for turn in self.held.keys().cloned().collect::<Vec<_>>() {
            self.held_left(&turn, ts);
        }
    }

    /// Workers holding an ended turn that the daemon finds `over`, though no note of their end is in
    /// the log (a build before results were noted, or a note a dead host missed): they hold it no
    /// more, its time still its own end's [D328, D336].
    pub fn workers_over(&mut self, over: impl Fn(&str) -> bool) {
        let n = self.fold.workers.len();
        if !self.held.is_empty() {
            self.fold.workers.retain(|w| !over(w));
        }
        if self.fold.workers.len() < n {
            self.settle_held(false);
        }
    }

    /// A fork's copy of its source's rows: the workers its source still waits on aren't the
    /// fork's, so no block of it is held for them.
    pub(crate) fn settled(items: &[Value]) -> Thread {
        let mut from = Thread::default();
        items.iter().for_each(|item| from.push(item));
        from.fold.workers.clear();
        // A subagent still at work in the source never ends in the copy, which has none running:
        // it and its steps are cancelled, and no block waits on it.
        for at in 0..from.items.len() {
            let row = &from.items[at];
            if row["kind"] == "childAgent"
                && matches!(row["progress"].as_str(), Some("pending" | "running"))
            {
                from.items[at]["progress"] = "cancelled".into();
                settle(&mut from.items[at], "cancelled");
            }
        }
        from.children.clear();
        for at in from.held.values().map(|(o, _)| o.at).collect::<Vec<_>>() {
            from.turns[at]["helpers"] = 0.into();
        }
        from.settle_held(false);
        from
    }

    /// A subagent at row `row` ended: the turn that waits on it counts one fewer. With none left it
    /// stays open for the turn its agent wakes for next, which carries it on; one that can't come
    /// now, as another turn runs, folds it at once.
    pub(super) fn helper_ended(&mut self, row: usize, ts: u64) {
        let turn = self.items[row]["turnId"].as_str().unwrap_or("").to_string();
        self.count_helpers(&turn);
        self.held_left(&turn, ts);
        self.fold_ended(&turn, row as u64 + 1);
    }

    /// Row `n`'s subagent ran on past its block's fold, shown out of it: ended, it folds in.
    fn fold_ended(&mut self, turn: &str, n: u64) {
        if self.held.contains_key(turn) || self.open.as_ref().is_some_and(|o| o.id == turn) {
            return;
        }
        let (Some(mut work), Some(at)) = (
            self.work.iter().find(|w| w["turnId"] == turn).cloned(),
            self.turns.iter().rposition(|t| t["id"] == turn),
        ) else {
            return;
        };
        let Some(kept) = self.turns[at]["kept"].as_array_mut() else {
            return;
        };
        kept.retain(|k| *k != n);
        let kept = kept.clone();
        let refold = |span: &mut Value| {
            let end = span["folded"][1].as_u64().unwrap_or(0).max(n);
            span["folded"][1] = end.into();
            let within = kept.iter().filter(|k| k.as_u64() <= Some(end));
            span["kept"] = within.cloned().collect();
        };
        refold(&mut work);
        if let Some(fold) = work["folds"].as_array_mut().and_then(|f| f.last_mut()) {
            refold(fold);
        }
        self.changed_turns.insert(at);
        self.put_work(work);
    }

    fn held_left(&mut self, turn: &str, ts: u64) {
        let Some(at) = self.held.get(turn).map(|(o, _)| o.at) else {
            return;
        };
        let left = self.helpers(turn);
        self.turns[at]["helpers"] = left.into();
        self.turns[at]["endedAt"] = ts.into();
        self.changed_turns.insert(at);
        if left == 0 && self.open.is_some() {
            self.settle_held(false);
        }
    }

    /// Every held turn whose subagents all ended, and whose wake didn't come, folds now: its time
    /// up to its last subagent's end, its last answer final. A Brigadier cut waits for its carry-on
    /// past its process's end, until `cuts` says another turn came instead [D108, D124].
    pub(super) fn settle_held(&mut self, cuts: bool) {
        self.settle_unwoken(cuts, u64::MAX);
    }

    /// Settles every held turn unconditionally before opening a new user/peer workblock so only
    /// one workblock is ever live at a time.
    pub(super) fn settle_held_all(&mut self) {
        for id in self.held.keys().cloned().collect::<Vec<_>>() {
            self.settle_one(&id);
        }
    }

    /// The same for those whose wake didn't come in the time their row waits for one: a later one
    /// still carries the block on [D117].
    pub(super) fn settle_unwoken(&mut self, cuts: bool, now: u64) {
        let late = |t: &Value| t["endedAt"].as_u64().is_some_and(|at| at + DUE_MS <= now);
        let done: Vec<String> = (self.held.iter())
            .filter(|(_, (o, _))| (cuts || !o.cut()) && self.turns[o.at]["helpers"] == 0)
            .filter(|(_, (o, _))| late(&self.turns[o.at]))
            .map(|(id, _)| id.clone())
            .collect();
        for id in done {
            self.settle_one(&id);
        }
    }

    fn settle_one(&mut self, id: &str) {
        let Some((mut o, _)) = self.held.remove(id) else {
            return;
        };
        let ended = self.turns[o.at]["endedAt"].as_u64().unwrap_or(o.started);
        self.turns[o.at]["held"] = Value::Null;
        // Its subagent's ask still waited: the wait ends with it.
        if let Some(since) = o.wait.take() {
            o.waited += ended.saturating_sub(since);
            o.waits.push((since, ended));
            self.turns[o.at]["waitingSince"] = Value::Null;
            self.turns[o.at]["waitedMs"] = o.waited.into();
        }
        // A cut whose carry-on never came ended where it was stopped.
        if o.cut() {
            self.turns[o.at]["status"] = "cancelled".into();
        }
        self.changed_turns.insert(o.at);
        let status = self.turns[o.at]["status"]
            .as_str()
            .unwrap_or("done")
            .to_string();
        self.project(&mut o, Some((&status, ended)));
        // Kept to carry on from, its waits while held are no worked time there either.
        if let Some(e) = self.ended.as_mut().filter(|e| e.id == id) {
            *e = o.clone();
        }
        // A turn nobody sees may have come since: the next wake finds it aside.
        if !o.quiet && !o.internal {
            self.aside = Some(o);
        }
    }

    /// A Brigadier cut, held open for its carry-on: one block, its answer an update in it [D108,
    /// D124]. A reply it cut mid-way, only its divider or thinking (its group too) after it, stays
    /// out of the fold with the carry-on that finishes it: one reply under "Worked for" [D118].
    pub(super) fn hold_cut(&mut self, mut o: Open) {
        let mid = |n: u64| o.kept.contains(&n) || passes(&self.items[n as usize - 1]);
        if let Some(answer) = (o.answer).filter(|&a| (a + 1..=self.items.len() as u64).all(mid)) {
            o.kept.push(answer);
        }
        self.turns[o.at]["held"] = true.into();
        self.turns[o.at]["helpers"] = 0.into();
        self.held.insert(o.id.clone(), (o, Value::Null));
    }

    /// The turn the agent woke for, on its own or at Brigadier's word, carries on the one its
    /// subagents held: one block, counting from that turn's start, folding above the new answer;
    /// the earlier answer becomes part of its work [D106].
    pub(super) fn rejoin(&mut self, mut o: Open) {
        // A reply a Stop or a cut left mid-way, nothing after it but lines and thinking, is
        // finished by the carry-on's text in the same row: one reply [D124, D154].
        let mid = |n: u64| o.kept.contains(&n) || passes(&self.items[n as usize - 1]);
        // Not a model picked mid-turn: its carry-on starts under the divider, where it was picked [D124, D362].
        let cut = (o.cut() && !self.fold.switched)
            || matches!(o.stop.0.as_deref(), Some("user" | "lead"));
        o.joins = (o.answer)
            .filter(|&a| cut && (a + 1..=self.items.len() as u64).all(mid))
            .map(|a| {
                (
                    a,
                    self.items[a as usize - 1]["text"]
                        .as_str()
                        .unwrap_or("")
                        .into(),
                    String::new(),
                )
            });
        // Its "You stopped" line would sit under the one reply, its pause a wait in its header.
        for at in o.joins.as_ref().map_or(self.items.len(), |j| j.0 as usize)..self.items.len() {
            if self.items[at]["reason"] == "stopped" {
                self.hide(at);
                self.changed_items.insert(at);
            }
        }
        self.lines_rejoined(o.from, &o.id);
        self.rejoin_intervening(o.from, &o.id);
        // A Stop of the turn that carries it on draws its own line.
        o.stop = (None, false);
        let turn = &mut self.turns[o.at];
        turn["status"] = "running".into();
        turn["endedAt"] = Value::Null;
        turn["held"] = Value::Null;
        self.changed_turns.insert(o.at);
        self.drop_work(&o.id);
        self.open = Some(o);
    }

    /// A step the subagent at row `at` began; a repeated start only fills in its input.
    pub(super) fn sub_started(&mut self, at: usize, item: &Value, ts: u64) {
        let row = &mut self.items[at];
        let id = format!(
            "{}:{}",
            row["id"].as_str().unwrap_or(""),
            item["id"].as_str().unwrap_or("")
        );
        let turn = row["turnId"].clone();
        // A skill's steps are the agent's own; a subagent's go on its row alone.
        let own = row["kind"] == "tool";
        let log = log(row);
        match log.iter_mut().find(|s| s["id"] == id.as_str()) {
            Some(s) => s["input"] = item["input"].clone(),
            None => log.push(json!({"id": id, "turnId": turn, "kind": "tool", "name": item["name"],
                "input": item["input"], "output": "", "progress": "running", "exitCode": null,
                "step": item["step"], "server": item["server"], "description": item["description"], "command": item["command"], "startedAt": item["at"].as_u64().unwrap_or(ts), "endedAt": null})),
        }
        let step = log.iter_mut().find(|s| s["id"] == id.as_str());
        if let Some((step, used)) = step
            .filter(|_| own)
            .and_then(|s| super::uses::uses(s).map(|u| (s, u)))
        {
            step["uses"] = used;
            self.live_card();
        }
        self.changed_items.insert(at);
        self.heard(at, ts);
    }

    /// A step of the subagent at row `at` ended.
    pub(super) fn sub_done(&mut self, at: usize, item: &Value, ts: u64) {
        let row = &mut self.items[at];
        let id = format!(
            "{}:{}",
            row["id"].as_str().unwrap_or(""),
            item["id"].as_str().unwrap_or("")
        );
        if let Some(s) = log(row).iter_mut().find(|s| s["id"] == id.as_str()) {
            s["progress"] = if item["ok"] == true { "done" } else { "failed" }.into();
            s["exitCode"] = item["exit"].clone();
            s["endedAt"] = item["at"].as_u64().unwrap_or(ts).into();
            // Which files, never their diffs: its turn counts them with its own (`made`).
            let changes = item["changes"].as_array().into_iter().flatten();
            let files: Vec<Value> = changes
                .map(|c| json!({"path": c["path"], "change": c["change"], "added": c["added"], "removed": c["removed"]}))
                .collect();
            if !files.is_empty() {
                s["changes"] = files.into();
            }
            count(row);
            self.changed_items.insert(at);
        }
        self.heard(at, ts);
    }

    /// A held turn's subagent did something: its quiet clock starts again [D114].
    fn heard(&mut self, row: usize, ts: u64) {
        let turn = self.items[row]["turnId"].as_str().unwrap_or("");
        if let Some(at) = self.held.get(turn).map(|(o, _)| o.at) {
            self.turns[at]["heardAt"] = ts.into();
            self.changed_turns.insert(at);
        }
    }
}

/// A row a cut reply's carry-on may pass over to finish it: Brigadier's own lines, notices and
/// cards, thinking, what nobody sees. Never the user's words, a question, an approval or a mockup:
/// text after those is a reply of its own.
fn passes(row: &Value) -> bool {
    row["hidden"] == true
        || matches!(
            row["kind"].as_str(),
            Some("reasoning" | "compaction" | "line" | "notice" | "switch" | "a2ui" | "drawing")
        )
        || (row["kind"] == "group" && row["steps"].as_array().is_some_and(Vec::is_empty))
}

/// The subagent row's steps, made on its first.
fn log(row: &mut Value) -> &mut Vec<Value> {
    if !row["log"].is_array() {
        row["log"] = json!([]);
    }
    row["log"].as_array_mut().unwrap()
}

/// Steps' counts per kind, in the order the kinds came: ended steps only, so a live count only goes
/// up [D173]. Edits count distinct files [D48]; an MCP server's calls count apart [D176].
pub(super) fn counts<'a>(rows: impl Iterator<Item = &'a Value>) -> Vec<Value> {
    let mut steps: Vec<(String, Value, u64)> = vec![];
    let (mut files, mut unnamed) = (BTreeSet::new(), 0u64);
    for row in rows {
        // Thoughts and workers' lines are lines of the group, never counted as steps [D752].
        if row["hidden"] == true
            || matches!(
                row["kind"].as_str(),
                Some("reasoning" | "team" | "team_step")
            )
            || matches!(row["progress"].as_str(), Some("running" | "pending"))
        {
            continue;
        }
        let kind = match row["kind"].as_str().unwrap_or("") {
            "fileChange" => "edit",
            "childAgent" => "agent",
            _ => row["step"].as_str().unwrap_or("other"),
        };
        let server = &row["server"];
        match steps.iter_mut().find(|(k, s, _)| k == kind && s == server) {
            Some((_, _, n)) => *n += 1,
            None => steps.push((kind.into(), server.clone(), 1)),
        }
        if kind == "edit" {
            let changes = row["changes"].as_array().map(Vec::as_slice).unwrap_or(&[]);
            files.extend(changes.iter().filter_map(|c| c["path"].as_str()));
            unnamed += changes.is_empty() as u64;
        }
    }
    steps
        .into_iter()
        .map(|(kind, server, n)| {
            let n = if kind == "edit" {
                files.len() as u64 + unnamed
            } else {
                n
            };
            json!({"kind": kind, "n": n, "server": server})
        })
        .collect()
}

/// Its steps still running, or waiting for an approval, when the subagent itself ends end with it,
/// so none spins or waits on.
pub(super) fn settle(row: &mut Value, progress: &str) {
    let open = |s: &&mut Value| matches!(s["progress"].as_str(), Some("running" | "pending"));
    for s in log(row).iter_mut().filter(open) {
        // One still held never ran, however its subagent ended.
        let held = s["progress"] == "pending";
        s["progress"] = if held { "cancelled" } else { progress }.into();
    }
    count(row);
}

/// Its ended steps counted as a group's, for a skill's row to group them as the thread does [D227].
fn count(row: &mut Value) {
    row["logSteps"] = counts(log(row).iter()).into();
}

/// A reply a stop cut mid-way and its carry-on, as one text. A carry-on that starts the cut line
/// again (its first words, at a line's start) takes that line's place, any words before it gone;
/// until its first words show which, it adds nothing. One that starts afresh (no CLI keeps the cut
/// words, so a fresh conversation or a Resume never finishes them) follows the cut's last whole
/// sentence, the unfinished words gone, never glued to them.
pub(super) fn joined(cut: &str, next: &str) -> String {
    let (head, tail) = cut.rsplit_once('\n').unwrap_or(("", cut));
    let next = next.trim_start_matches(' ');
    let key = tail
        .split_whitespace()
        .take(2)
        .collect::<Vec<_>>()
        .join(" ");
    if !key.is_empty() {
        let again = (next.match_indices(&key).map(|(i, _)| i))
            .find(|&i| i == 0 || next[..i].ends_with('\n'));
        if let Some(i) = again {
            return [head, &next[i..]]
                .join("\n")
                .trim_start_matches('\n')
                .into();
        }
        if key.starts_with(next.trim_end()) {
            return cut.into();
        }
    }
    let first = next.chars().next();
    if !first.is_some_and(|c| c.is_lowercase() || ".,;:!?)".contains(c)) {
        let t = cut.trim_end();
        let line = cut.len() - tail.len();
        let keep = if cut.ends_with('\n') {
            cut
        } else if t.ends_with(['.', '!', '?', ':']) {
            t
        } else {
            // A sentence's end, not a list's number (2. ).
            (tail.match_indices(['.', '!', '?', ':']))
                .rfind(|&(i, _)| {
                    tail[i + 1..].starts_with(' ')
                        && tail[..i].ends_with(|c: char| !c.is_ascii_digit())
                })
                .map_or(&cut[..line], |(i, _)| &cut[..line + i + 1])
        };
        // A list goes on as one list; anything else after the cut is a paragraph of its own.
        let item = |l: &str| {
            let l = l.trim_start();
            let n = l.trim_start_matches(|c: char| c.is_ascii_digit());
            ["- ", "* ", "+ "].iter().any(|m| l.starts_with(m))
                || (n.len() < l.len() && (n.starts_with(". ") || n.starts_with(") ")))
        };
        let (keep, next) = (keep.trim_end(), next.trim_start());
        let last = keep.rsplit('\n').next().unwrap_or("");
        let gap = match keep {
            "" => "",
            _ if item(last) && item(next) => "\n",
            _ => "\n\n",
        };
        return format!("{keep}{gap}{next}");
    }
    // shortcut: a word cut in two gets a space inside it; no CLI says where its cut fell.
    let gap = match (cut.chars().last(), first) {
        (Some(c), _) if c.is_whitespace() => "",
        (_, Some(c)) if ".,;:!?)".contains(c) => "",
        _ => " ",
    };
    format!("{cut}{gap}{next}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_held_step_never_reads_as_run_however_its_subagent_ended() {
        for end in ["done", "failed", "cancelled"] {
            let mut row = json!({"log": [
                {"kind": "tool", "progress": "pending"},
                {"kind": "tool", "progress": "running"},
                {"kind": "tool", "progress": "done"},
            ]});
            settle(&mut row, end);
            let got: Vec<_> = (row["log"].as_array().unwrap().iter())
                .map(|s| s["progress"].as_str().unwrap())
                .collect();
            assert_eq!(got, ["cancelled", end, "done"]);
        }
    }
}

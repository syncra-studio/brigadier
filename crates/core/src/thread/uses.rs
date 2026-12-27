//! Steps the thread sets apart: one that uses the browser, an app or a simulator, which the turn's one
//! live card shows, and pictures the agent looks at, which are a run of their own.

use super::Thread;
use crate::message::is_image;
use serde_json::{Value, json};
use std::path::Path;

/// Verbs that use nothing on screen: lists, help, settings and tidying up.
const ASIDE: [&str; 13] = [
    "help",
    "tabs",
    "list",
    "status",
    "credentials",
    "subprofile",
    "apps",
    "install",
    "setup",
    "licence",
    "download",
    "close",
    "",
];

/// What a step's `brigadier browser|computer|sim <verb> …` uses, where a command starts: never as
/// another command's words (a grep for it).
pub fn uses(step: &Value) -> Option<Value> {
    let line = (step["command"].as_str()).or_else(|| step["input"].as_str())?;
    (line.match_indices("brigadier")).find_map(|(at, name)| {
        let mut before = &line[..at];
        if before.ends_with('/') {
            before =
                before.trim_end_matches(|c: char| !c.is_whitespace() && !"'\";&|(".contains(c));
        }
        let before = before.trim_end_matches([' ', '\t']);
        // A shell's own script: `zsh -lc "brigadier …"`.
        let script = before
            .strip_suffix(['"', '\''])
            .is_some_and(|b| b.trim_end().ends_with(" -c") || b.trim_end().ends_with(" -lc"));
        if !(before.is_empty() || before.ends_with(['\n', ';', '&', '|', '(']) || script) {
            return None;
        }
        let call = line[at + name.len()..]
            .split(['\n', ';', '&', '|'])
            .next()?;
        if !call.starts_with([' ', '\t']) || call.contains(" --help") {
            return None;
        }
        let (surface, call) = call.trim().split_once(char::is_whitespace)?;
        let (verb, rest) = call
            .trim_start()
            .split_once(char::is_whitespace)
            .unwrap_or((call, ""));
        let verb = verb.trim_end_matches(['"', '\'', ')']);
        (matches!(surface, "browser" | "computer" | "sim")
            && verb.starts_with(|c: char| c.is_ascii_lowercase())
            && !ASIDE.contains(&verb)
            && !(verb == "resize" && rest.trim_start().starts_with("reset")))
        .then(|| json!({"surface": surface, "verb": verb, "rest": rest.trim()}))
    })
}

/// A picture the agent looks at, by any backend: it reads an image's file.
pub(super) fn sees(row: &Value) -> bool {
    row["kind"] == "tool"
        && row["step"] == "read"
        && is_image(Path::new(row["input"].as_str().unwrap_or("")))
}

impl Thread {
    /// Adds a call's row where it goes, under the turn's live card when it uses something on screen.
    pub(super) fn call(&mut self, mut row: Value) -> usize {
        if let Some(used) = uses(&row).filter(|_| row["kind"] == "tool") {
            row["uses"] = used;
            self.live_card();
        }
        if sees(&row) {
            self.look(&mut row);
        }
        self.step(row)
    }

    /// Names the copy kept of the picture `row` looks at, by when and what: the same file looked at
    /// again may hold another picture. An old log folded again copies nothing.
    fn look(&mut self, row: &mut Value) {
        use std::hash::{DefaultHasher, Hash, Hasher};
        let path = row["input"].as_str().unwrap_or("").to_string();
        let at = row["startedAt"].as_u64().unwrap_or(0);
        let mut hash = DefaultHasher::new();
        path.hash(&mut hash);
        let id = crate::images::plain(&format!("{at}-{:016x}", hash.finish()));
        row["picture"] = id.as_str().into();
        if brigadier_frames::log::now_ms().saturating_sub(at) < 24 * 60 * 60 * 1000 {
            self.looks.push(super::draw::Kept::Picture(id, path));
        }
    }

    /// The row at `at` was told more by a repeated start. One that only now says what it is goes
    /// where it would have: a new row, the old one hidden. Where it is.
    pub(super) fn retold(&mut self, at: usize) -> usize {
        self.changed_items.insert(at);
        let row = &self.items[at];
        let apart = |g: &usize| (self.items[*g]["seen"] == true) != sees(row);
        let moves = row["kind"] == "tool"
            && (row["uses"].is_null() && uses(row).is_some()
                || row["input"] != "" && self.member.get(&at).is_some_and(apart));
        let mut row = row.clone();
        if !moves {
            if sees(&row) && row["picture"].is_null() {
                self.look(&mut row);
                self.items[at] = row;
            }
            return at;
        }
        self.items[at]["hidden"] = true.into();
        if let Some(g) = self.member.remove(&at) {
            self.recount(g);
        }
        self.call(row)
    }

    /// The turn's one live card, where its first step on screen is; it stays there to the end.
    pub(super) fn live_card(&mut self) {
        let Some(id) = self.open.as_ref().map(|o| format!("{}:live", o.id)) else {
            return;
        };
        if !self.named.contains_key(&id) {
            let picture = crate::images::plain(&id);
            self.kept_as(json!({"kind": "live", "picture": picture}), Some(id));
        }
    }

    /// Ends the open run when `row` is no step of its kind: pictures looked at stand apart from other
    /// steps, and go on with the ones before them when only thoughts came between.
    pub(super) fn part_group(&mut self, row: &Value) {
        let Some((from, g)) = self.open.as_ref().and_then(|o| Some((o.from, o.group?))) else {
            return;
        };
        // A read still being written stays where it is until its file is named.
        let unnamed = row["step"] == "read" && row["input"] == "";
        let seen = sees(row);
        if unnamed || (self.items[g]["seen"] == true) == seen {
            return;
        }
        let of = |i: usize| self.member.get(&i).copied();
        let before = (seen
            && (g + 1..self.items.len())
                .all(|i| of(i).is_none() || self.items[i]["kind"] == "reasoning"))
        .then(|| (from..g).rev().find(|&i| self.items[i]["hidden"] != true))
        .flatten()
        .and_then(of)
        .filter(|&p| self.items[p]["seen"] == true);
        self.break_group();
        let Some(p) = before else {
            return;
        };
        for i in g + 1..self.items.len() {
            if self.member.get(&i) == Some(&g) {
                self.member.insert(i, p);
            }
        }
        self.recount(g);
        self.items[p]["run"] = true.into();
        if let Some(o) = self.open.as_mut() {
            o.group = Some(p);
        }
    }
}

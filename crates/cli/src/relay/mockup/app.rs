//! What the app reads and asks of a session's board, and its push with the thread.

use super::ask;
use brigadier_core::board::{self, Board};
use brigadier_core::{self as core};
use serde_json::{Value, json};
use std::fs;
use std::io;
use std::path::Path;
use std::time::SystemTime;

pub(crate) const OFF: &str =
    "Mockups is off. If the task needs it: `brigadier offer mockups --why \"…\"`.";

/// Whether a tab of `kind` may open: the board's only while Mockups is on.
pub(crate) fn tab(data: &Path, kind: &str) -> io::Result<()> {
    match kind == "mockups" && !crate::mods::mockups_on(data) {
        true => Err(io::Error::other(OFF)),
        false => Ok(()),
    }
}

/// Mockups turned off: every board's open tab closes.
pub(crate) fn off(data: &Path) {
    let boards = core::sessions(data).into_iter();
    for s in boards.filter(|s| board::path(&core::session_dir(data, s)).exists()) {
        let open = crate::tabs::run(data, &["tabs".into(), s.clone()]).unwrap_or_default();
        for t in (open["tabs"].as_array().into_iter().flatten()).filter(|t| t["kind"] == "mockups")
        {
            let id = t["id"].as_str().unwrap_or_default();
            let _ = crate::tabs::run(data, &["tabs", &s, "close", id].map(String::from));
        }
    }
}

/// App & mobile RPC:
/// - `brigadier mockup <session>` -> the session's board, or null
/// - `brigadier mockup <session> <verb> <json>` -> a `BoardAsk`, answered with the board as it is now
pub fn app(data: &Path, args: &[String]) -> io::Result<Value> {
    let session = args.get(1).map(String::as_str).unwrap_or("");
    core::check_id(session)?;
    let dir = core::session_dir(data, session);
    let on = crate::mods::mockups_on(data);
    match args.get(2).map(String::as_str) {
        None => Ok(json!({
            "ok": true,
            "board": board(&dir).filter(|_| on)
        })),
        Some(_) if !on => Err(io::Error::other(OFF)),
        Some(verb) => {
            let v: Value = match args.get(3) {
                Some(raw) => serde_json::from_str(raw)
                    .map_err(|e| io::Error::other(format!("Bad JSON: {e}")))?,
                None => json!({}),
            };
            ask::run(data, session, verb, &v)
        }
    }
}

/// The board as the app shows it: with the comments of messages still waiting in the queue, without
/// what no app reads.
pub(super) fn board(dir: &Path) -> Option<Board> {
    // The queue first: a message that goes meanwhile has its comments on the board already.
    let waiting = crate::queue::waiting(dir);
    let mut b = board::read(dir)?;
    for parts in &waiting {
        b.comment(parts, None);
    }
    b.each(|b| {
        (b.brief, b.folder) = (String::new(), String::new());
        b.rounds.iter_mut().for_each(|r| r.said.clear());
        for f in &mut b.frames {
            (f.why, f.path, f.server) = (None, None, None);
            (f.versions, f.version) = (0, 0);
        }
    });
    Some(b)
}

/// Watches a session's board file and queue: the board, or null, when it changed.
#[derive(Default)]
pub struct Watch {
    at: [Option<SystemTime>; 2],
    sent: Value,
}

impl Watch {
    /// Asked ten times a second: the board is read only when a file of it changed.
    pub fn changed(&mut self, data: &Path, session: &str, force: bool) -> Option<Value> {
        let dir = core::session_dir(data, session);
        let on = crate::mods::mockups_on(data);
        let at = [board::path(&dir), dir.join("queue.json")].map(|p| {
            fs::metadata(p)
                .and_then(|m| m.modified())
                .ok()
                .filter(|_| on)
        });
        if !force && at == self.at {
            return None;
        }
        self.at = at;
        let now = at[0].map_or(Value::Null, |_| json!(board(&dir)));
        // Most changes of the queue aren't the board's.
        if !force && now == self.sent {
            return None;
        }
        self.sent = now.clone();
        Some(now)
    }
}

//! What the app reads and asks of a session's board, and its push with the thread.

use super::{KEYS, ask, gate};
use super::files::valid;
use brigadier_core::board;
use brigadier_core::mockup::{self as record, Kind};
use brigadier_core::{self as core};
use brigadier_frames::log::now_ms;
use serde_json::{Value, json};
use std::fs;
use std::io;
use std::path::Path;
use std::time::SystemTime;

pub(crate) const OFF: &str = "Mockups is off in Settings › Plugins.";

/// A call's mockup id and option key, checked: they name files.
fn named(args: &[String]) -> io::Result<(&str, &str)> {
    let mid = args.get(3).map(String::as_str).unwrap_or("");
    let key = args.get(4).map(String::as_str).unwrap_or("");
    if !valid(mid) {
        return Err(io::Error::other("Invalid mockup id."));
    }
    if !KEYS.contains(&key) {
        return Err(io::Error::other("Invalid option key."));
    }
    Ok((mid, key))
}

/// App & mobile RPC:
/// - `brigadier mockup <session>` -> the session's board, or null
/// - `brigadier mockup <session> <verb> <json>` -> a `BoardAsk`, answered with the board as it is now
/// - `brigadier mockup <session> page <mid> <key>` -> return raw HTML of an HTML option (mobile)
/// - `brigadier mockup <session> alive <mid> <key>` -> whether a live option's server still answers
/// - `brigadier mockup <session> send <text> --cid <cid> [--no-answer]` -> Build's message, as `send`
pub fn app(data: &Path, args: &[String]) -> io::Result<Value> {
    let session = args.get(1).map(String::as_str).unwrap_or("");
    core::check_id(session)?;
    let dir = core::session_dir(data, session);
    let on = crate::mods::mockups_on(data);
    match args.get(2).map(String::as_str) {
        None => Ok(json!({"ok": true, "board": board::read(&dir).filter(|_| on)})),
        Some(_) if !on => Err(io::Error::other(OFF)),
        Some("page") => {
            let (mid, key) = named(args)?;
            let file = record::files_dir(&dir, mid).join(format!("{key}.html"));
            let html = fs::read_to_string(&file)?;
            Ok(json!({"ok": true, "html": html}))
        }
        Some("alive") => {
            let (mid, key) = named(args)?;
            let mockup = record::read(&record::path(&dir, mid));
            let alive = (mockup.as_ref().and_then(|m| m.option(key)))
                .is_some_and(|o| o.kind == Kind::Url && gate::alive(&o.url));
            Ok(json!({"ok": true, "alive": alive}))
        }
        // Build's message: from older clients, as any plain message, it answers a question waiting, never queues behind
        // it. `--no-answer`: the card it was for closed, so it answers nothing else waiting, a question or a plan.
        Some("send") => {
            let answer = !args.iter().any(|a| a == "--no-answer");
            let send: Vec<String> = [&["send".into(), session.into()], &args[3..]].concat();
            let send: Vec<String> = send.into_iter().filter(|a| a != "--no-answer").collect();
            crate::send::message(data, &send, answer)
        }
        Some(verb) => {
            let v: Value = match args.get(3) {
                Some(raw) => serde_json::from_str(raw).map_err(|e| io::Error::other(format!("Bad JSON: {e}")))?,
                None => json!({}),
            };
            if verb == "fill" && board::read(&dir).is_none() {
                let b = ask::new_board(session, "", "", 0, now_ms());
                board::start(&dir, &b).map_err(io::Error::other)?;
            }
            ask::run(data, session, verb, &v)
        }
    }
}

/// Watches a session's board file: the board, or null, when it changed.
#[derive(Default)]
pub struct Watch {
    seen: Option<Option<SystemTime>>,
}

impl Watch {
    pub fn changed(&mut self, data: &Path, session: &str, force: bool) -> Option<Value> {
        let dir = core::session_dir(data, session);
        let at = fs::metadata(board::path(&dir)).and_then(|m| m.modified()).ok();
        // Turned off or on in Settings, the board goes or comes back.
        let at = at.filter(|_| crate::mods::mockups_on(data));
        if !force && self.seen == Some(at) {
            return None;
        }
        self.seen = Some(at);
        Some(json!(board::read(&dir).filter(|_| crate::mods::mockups_on(data))))
    }
}

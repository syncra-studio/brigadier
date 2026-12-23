//! What the app reads and asks of a session's board, and its push with the thread.

use super::ask;
use brigadier_core::board;
use brigadier_core::{self as core};
use serde_json::{Value, json};
use std::fs;
use std::io;
use std::path::Path;
use std::time::SystemTime;

pub(crate) const OFF: &str = "Mockups is off in Settings › Plugins.";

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

/// Closes the tabs of the sets `ids`, gone with their last design.
pub(super) fn close(data: &Path, owner: &str, ids: &[u32]) {
    if ids.is_empty() {
        return;
    }
    let of = |t: Option<&str>| t.is_some_and(|t| ids.iter().any(|id| id.to_string() == t));
    let open = crate::tabs::run(data, &["tabs".into(), owner.into()]).unwrap_or_default();
    for t in (open["tabs"].as_array().into_iter().flatten()).filter(|t| t["kind"] == "mockups") {
        if of(t["target"].as_str())
            && let Some(tid) = t["id"].as_str()
        {
            let _ = crate::tabs::run(data, &["tabs", owner, "close", tid].map(String::from));
        }
    }
    let _ = crate::pins::drop_where(data, |pin| {
        matches!(pin, crate::pins::Pin::Tab { owner: o, tab_kind, target, .. }
            if o == owner && tab_kind == "mockups" && of(target.as_deref()))
    });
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
            "board": board::read(&dir).filter(|_| on)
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

/// Watches a session's board file: the board, or null, when it changed.
#[derive(Default)]
pub struct Watch(Option<SystemTime>);

impl Watch {
    /// Asked ten times a second: the board is read only when its file changed.
    pub fn changed(&mut self, data: &Path, session: &str, force: bool) -> Option<Value> {
        let dir = core::session_dir(data, session);
        let at = fs::metadata(board::path(&dir))
            .and_then(|m| m.modified())
            .ok()
            .filter(|_| crate::mods::mockups_on(data));
        if !force && at == self.0 {
            return None;
        }
        self.0 = at;
        Some(at.map_or(Value::Null, |_| json!(board::read(&dir))))
    }
}

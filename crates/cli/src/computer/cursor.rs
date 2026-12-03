//! The agent cursor's Show cursor switch [D956].

use super::{CALL_WAIT, CURSOR, HUB, lock, on, send, verbs};
use serde_json::{Value, json};
use std::path::Path;

/// Cua's switch for one session's agent cursor.
pub(super) const SHOW_CURSOR: &str = "set_agent_cursor_enabled";

fn cursor(data: &Path) -> bool {
    crate::settings::get(data, CURSOR) == "true"
}

/// Show cursor was switched: each session that used the computer sees it at once, whichever chat
/// it is in [D956]. Never starts the helper for it.
pub(crate) fn cursor_switched(data: &Path) {
    if !on(data) || !lock(&HUB.link).ready {
        return;
    }
    let data = data.to_path_buf();
    let all = verbs::known();
    std::thread::spawn(move || {
        for me in all {
            sync_cursor(&data, &json!(me), &|| false);
        }
    });
}

/// Cua's cursor for `session` as Show cursor says [D956]. Cua's sessions forget a hidden cursor
/// after 5 minutes idle, so a hide goes with each call; a show goes once, after a hide.
pub(super) fn sync_cursor(data: &Path, session: &Value, cancel: &dyn Fn() -> bool) {
    let show = cursor(data);
    let key = session.as_str().unwrap_or("").to_string();
    {
        let mut hidden = lock(&HUB.hidden);
        match show {
            true if !hidden.remove(&key) => return,
            true => {}
            false => {
                hidden.insert(key);
            }
        }
    }
    let args = json!({"session": session, "enabled": show});
    let _ = send(
        "tools/call",
        json!({"name": SHOW_CURSOR, "arguments": args}),
        CALL_WAIT,
        cancel,
    );
}

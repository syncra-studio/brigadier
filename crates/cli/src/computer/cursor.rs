//! The agent cursor's Show cursor switch [D956].

use super::{CALL_WAIT, CURSOR, HUB, lock, on, send, verbs};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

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
/// after 5 minutes idle, so a hide goes with each call; a show goes once, after a hide or a page
/// step.
/// Before `name` goes for `args`' session its cursor is synced; the caller gone meanwhile, the
/// action isn't sent.
pub(super) fn synced(
    data: &Path,
    name: &str,
    args: &Value,
    cancel: &dyn Fn() -> bool,
) -> Result<(), String> {
    if let Some(session) = args.get("session").filter(|_| name != SHOW_CURSOR) {
        sync_cursor(data, session, cancel);
        // Cua hides the cursor itself for a page step on a tab out of sight and never says so:
        // the next call shows it again.
        if name.starts_with("browser_") && !looks(name) {
            lock(&HUB.hidden).insert(session.as_str().unwrap_or("").to_string());
        }
        if cancel() {
            return Err("Stopped.".into());
        }
    }
    Ok(())
}

/// `id`'s turn ended: its cursor, shown since its last call, hides at once rather than idle for
/// Cua's 15 s; its next call shows it again. Never starts the helper.
pub(super) fn rest(id: &str) {
    // Once per turn that used it; its next call sets its motion again too.
    if lock(&MOVED).remove(id).is_none() || !lock(&HUB.link).ready {
        return;
    }
    lock(&HUB.hidden).insert(id.to_string());
    let id = id.to_string();
    std::thread::spawn(move || {
        // A call of its next turn came first: it shows the cursor, so this hide never goes.
        if lock(&HUB.hidden).contains(&id) {
            let args = json!({"session": id, "enabled": false});
            let call = json!({"name": SHOW_CURSOR, "arguments": args});
            let _ = send("tools/call", call, CALL_WAIT, &|| false);
        }
    });
}

/// A driver call that only looks or sets the cursor: no input, so a pause doesn't hold it.
pub(super) fn looks(name: &str) -> bool {
    [
        "list_apps",
        "list_windows",
        "check_permissions",
        "get_window_state",
        "get_browser_state",
        "browser_dialog",
        "screenshot",
        "move_cursor",
        SHOW_CURSOR,
    ]
    .contains(&name)
}

fn sync_cursor(data: &Path, session: &Value, cancel: &dyn Fn() -> bool) {
    let show = cursor(data);
    let key = session.as_str().unwrap_or("").to_string();
    let tell = {
        let mut hidden = lock(&HUB.hidden);
        match show {
            true => hidden.remove(&key),
            false => {
                hidden.insert(key.clone());
                true
            }
        }
    };
    let call = |name: &str, args: Value| {
        let _ = send(
            "tools/call",
            json!({"name": name, "arguments": args}),
            CALL_WAIT,
            cancel,
        );
    };
    if tell {
        call(SHOW_CURSOR, json!({"session": session, "enabled": show}));
    }
    if show && unset(&key) {
        call(
            MOTION,
            json!({"session": session, "timing": "fixed", "glide_duration_ms": GLIDE_MS, "dwell_after_click_ms": 0}),
        );
    }
}

/// Cua's glide takes 600 ms or more by default, and each action waits for it to land: ours is
/// short, the cursor still seen moving to the control [D956].
const MOTION: &str = "set_agent_cursor_motion";
const GLIDE_MS: u64 = 80;
/// Cua forgets an idle session's cursor, its motion too, after 5 minutes.
const FORGOT: Duration = Duration::from_secs(4 * 60);

/// Each session's last call with the cursor shown.
static MOVED: LazyLock<Mutex<HashMap<String, Instant>>> = LazyLock::new(Mutex::default);

/// Whether `key`'s cursor may have Cua's default motion: new, idle long enough that Cua forgot
/// it, or a helper launched since.
fn unset(key: &str) -> bool {
    let helper = *lock(&HUB.launched);
    let now = Instant::now();
    let before = lock(&MOVED).insert(key.to_string(), now);
    before.is_none_or(|at| now - at >= FORGOT || helper.is_some_and(|l| l > at))
}

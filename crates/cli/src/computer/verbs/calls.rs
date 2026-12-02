//! The calls log under a session's `computer/` folder [D2032].

use super::{said, tool, window::ours};
use crate::agent::refuse;
use serde_json::Value;
use std::cell::RefCell;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

thread_local! {
    /// This call's line for the calls log, until it is written.
    pub(super) static UNLOGGED: RefCell<Option<(PathBuf, &'static str)>> = const { RefCell::new(None) };
}

/// Brigadier's own count of the calls that went through or reached the app, not those it refused,
/// which a worker's result carries so its lead needn't take its word [D2032]. Written as the
/// action leaves, so a turn stopped while it waits still counts it.
pub(super) fn sent() {
    let Some((calls, verb)) = UNLOGGED.take() else {
        return;
    };
    let _ = fs::create_dir_all(&calls).and_then(|()| {
        let mut f = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(calls.join("calls"))?;
        writeln!(f, "{} {verb}", brigadier_frames::log::now_ms())
    });
}

/// Cuts a reply to the agent's cap from its end: its first line names the window and says what
/// was done, so that stays.
pub(super) fn cap(text: &str) -> String {
    const ROOM: usize = crate::agent::CAP - 100;
    if text.len() <= crate::agent::CAP {
        return text.to_string();
    }
    let mut to = ROOM;
    while !text.is_char_boundary(to) {
        to -= 1;
    }
    format!(
        "{}\n[cut: {} more bytes; read less with --query]",
        &text[..to],
        text.len() - to
    )
}

pub(super) fn call(
    data: &Path,
    name: &str,
    args: Value,
    here: &dyn Fn() -> bool,
) -> Result<Value, Value> {
    // Past a lookup, the call reaches the app's window.
    if !["list_apps", "list_windows", "check_permissions"].contains(&name) {
        sent();
    }
    tool(data, name, args, &|| !here())
        .map_err(said)?
        .map_err(|e| refuse(&cap(&ours(&e))))
}

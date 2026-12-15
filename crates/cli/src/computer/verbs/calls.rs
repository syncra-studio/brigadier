//! The calls log under a session's `computer/` folder [D2032].

use super::{said, tool, window::ours};
use crate::agent::refuse;
use serde_json::Value;
use std::cell::{Cell, RefCell};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

thread_local! {
    /// This call's line for the calls log, until it is written.
    static UNLOGGED: RefCell<Option<(PathBuf, &'static str)>> = const { RefCell::new(None) };
    /// The driver calls this thread made since `spent` last took them: tool and ms.
    static SPENT: RefCell<Vec<(String, u128)>> = const { RefCell::new(Vec::new()) };
    /// This call's driver calls and their ms, for its line in the calls log.
    static TOTAL: RefCell<(usize, u128)> = const { RefCell::new((0, 0)) };
    /// This call's line once written, for its `spent` line at its end.
    static LOGGED: RefCell<Option<(PathBuf, &'static str)>> = const { RefCell::new(None) };
    /// A native run is logged whole, as one call: its steps aren't logged apart.
    static RUN: Cell<bool> = const { Cell::new(false) };
}

/// A native run begins (`on`) or ends: one "run" line once it reaches the app, then its "spent"
/// line with all its driver calls, as a page run's.
pub(super) fn run(dir: PathBuf, on: bool) {
    RUN.set(on);
    match on {
        true => UNLOGGED.set(Some((dir, "run"))),
        false => unlog(),
    }
}

/// A call begins, to be logged as `verb` once it reaches the app; a native run's step is logged
/// by its run.
pub(super) fn begin(dir: PathBuf, verb: &'static str) {
    if !RUN.get() {
        UNLOGGED.set(Some((dir, verb)));
    }
}

/// One driver call's tool and time, which a run's reply counts.
pub(crate) fn timed(tool: &str, ms: u128) {
    SPENT.with_borrow_mut(|v| v.push((tool.to_string(), ms)));
    TOTAL.with_borrow_mut(|t| *t = (t.0 + 1, t.1 + ms));
}

/// The call has ended: one that was logged gets its driver calls and their ms, known only now,
/// as "<ms> spent <verb> <driver calls> <their ms>".
pub(super) fn unlog() {
    if RUN.get() {
        return;
    }
    UNLOGGED.set(None);
    let (n, ms) = TOTAL.take();
    if let Some((calls, verb)) = LOGGED.take().filter(|_| n > 0) {
        line(&calls, &format!("spent {verb} {n} {ms}"));
    }
}

fn line(calls: &Path, words: &str) {
    let _ = fs::create_dir_all(calls).and_then(|()| {
        let mut f = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(calls.join("calls"))?;
        f.write_all(format!("{} {words}\n", brigadier_frames::log::now_ms()).as_bytes())
    });
}

/// The driver calls since the last take, as "7 driver calls, 412 ms: get_browser_state 3× 96 ms, …",
/// the slowest tool first.
pub(super) fn spent() -> String {
    let all = SPENT.take();
    let mut by: Vec<(String, usize, u128)> = vec![];
    for (tool, ms) in &all {
        match by.iter_mut().find(|b| &b.0 == tool) {
            Some(b) => (b.1, b.2) = (b.1 + 1, b.2 + ms),
            None => by.push((tool.clone(), 1, *ms)),
        }
    }
    by.sort_by_key(|b| std::cmp::Reverse(b.2));
    let each: Vec<String> = by
        .iter()
        .map(|(t, n, ms)| format!("{t} {n}× {ms} ms"))
        .collect();
    format!(
        "{} driver calls, {} ms: {}",
        all.len(),
        all.iter().map(|c| c.1).sum::<u128>(),
        each.join(", ")
    )
}

/// Brigadier's own count of the calls that went through or reached the app, not those it refused,
/// which a worker's result carries so its lead needn't take its word [D2032]. Written as the
/// action leaves, so a turn stopped while it waits still counts it: "<ms> <verb>".
pub(super) fn sent() {
    let Some((calls, verb)) = UNLOGGED.take() else {
        return;
    };
    line(&calls, verb);
    LOGGED.set(Some((calls, verb)));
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

//! The calls log under a session's `computer/` folder [D2032].

use std::cell::RefCell;
use std::fs;
use std::io::Write;
use std::path::PathBuf;

thread_local! {
    /// This call's line for the calls log, until it is written.
    pub(super) static UNLOGGED: RefCell<Option<(PathBuf, &'static str)>> = const { RefCell::new(None) };
    /// The driver calls this thread made since `spent` last took them: tool and ms.
    static SPENT: RefCell<Vec<(String, u128)>> = const { RefCell::new(Vec::new()) };
}

/// One driver call's tool and time, which a run's reply counts.
pub(crate) fn timed(tool: &str, ms: u128) {
    SPENT.with_borrow_mut(|v| v.push((tool.to_string(), ms)));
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
    let each: Vec<String> = by.iter().map(|(t, n, ms)| format!("{t} {n}× {ms} ms")).collect();
    format!(
        "{} driver calls, {} ms: {}",
        all.len(),
        all.iter().map(|c| c.1).sum::<u128>(),
        each.join(", ")
    )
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

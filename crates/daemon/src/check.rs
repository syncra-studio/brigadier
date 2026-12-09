//! A session's turn end, off the daemon's loop: a summary turn's end, however it ended, frees
//! the tools [rev 3 §2.2]; on a CLI with no `Stop` hook, the reply check its hook would run
//! [D17, D52]. Questions go through the question tool [D36].

use brigadier_core as core;
use std::path::{Path, PathBuf};
use std::thread;

/// The reply check's follow-up, by the turn it checked: its cid, once.
const MARK: &str = "reply-check-";

/// A session's turn just ended: judged off the daemon's loop.
pub fn turn_ended(data: &Path, id: &str) {
    let (data, id): (PathBuf, String) = (data.into(), id.into());
    thread::spawn(move || check(&data, &id));
}

fn check(data: &Path, id: &str) -> Option<()> {
    let dir = core::session_dir(data, id);
    let f = core::fold(&dir, true).ok()?.fold;
    let last = f.last.as_ref().filter(|_| f.turn.is_none())?;
    if last["origin"] == "summary" {
        let _ = std::fs::remove_file(core::summary::flag(&dir));
        return Some(());
    }
    // A lead's turn that ended done, once: never its own follow-up's end, a stopped or cut turn,
    // nor a worker's, whose result has gone to its lead already (D17 is the lead's check).
    let cid = last["cid"].as_str().unwrap_or("");
    let hook = core::adapters::get(&f.backend).is_some_and(|a| a.stop_hook());
    if hook
        || cid.starts_with(MARK)
        || last["outcome"] != "done"
        || dir.join("worker.json").exists()
    {
        return Some(());
    }
    let input =
        serde_json::json!({"last_assistant_message": last["reply"], "stop_hook_active": false});
    let why = core::standing::reply::stop(&dir, &input)?;
    let mark = format!("{MARK}{}", last["id"].as_str()?);
    brigadier::control::tell(data, id, &mark, why["reason"].as_str()?, true);
    Some(())
}

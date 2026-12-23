//! What waits on a user who isn't there, answered for them: by the night, or for a scheduled run.

use crate::control;
use brigadier_core as core;
use serde_json::{Value, json};
use std::io;
use std::path::Path;

/// What an ask that would wait on the user hears instead.
const AWAY: &str = "The user is away overnight and can't answer. Decide it yourself by research, and go on without asking.";
const SCHEDULED: &str = "This is a scheduled run and nobody is at the computer to answer. Decide it yourself by research, and go on without asking.";

/// Whether a request waits on the user and was never answered for them: once its agent refused
/// that, it stays up for the user.
fn ours(r: &Value) -> bool {
    r["to"].is_null() && r["tried"].is_null()
}

/// Every request of `id`'s that waits on its user, answered for them: a question hears they're
/// away, an approval is denied with that, a plan goes ahead, a mockup is skipped, a worker out of
/// quota waits for its reset.
pub(super) fn answer(data: &Path, id: &str) -> io::Result<()> {
    let f = core::fold(&core::session_dir(data, id), true)?.fold;
    let choose = |request: &str, choice: &str| {
        let answers = json!([choice]).to_string();
        let args = ["answer", id, request, "--answers", &answers].map(String::from);
        control::answer(data, &args).map(|_| ())
    };
    if let Some(hold) = f.hold.as_ref().filter(|_| core::fold::held(&f)) {
        let options = hold["request"]["items"][0]["options"].as_array();
        // Out of retries it stops, its lead told; else it waits.
        let at = match hold["retry"] == true {
            true => options.and_then(|o| o.last()),
            false => options.and_then(|o| o.first()),
        };
        let choice = at.and_then(|o| o["label"].as_str()).unwrap_or("");
        return choose(hold["id"].as_str().unwrap_or(""), choice);
    }
    let Some(turn) = f.turn.as_ref() else {
        return Ok(());
    };
    for (request, r) in turn.asks.iter().filter(|(_, r)| ours(r)) {
        if r["items"].is_array() {
            control::reply(data, id, request, AWAY, "overnight")?;
        } else if r["action"] == "plan" {
            control::answer_as(data, id, request, "allow", None, "overnight")?;
        } else {
            control::answer_as(data, id, request, "deny", Some(AWAY), "overnight")?;
        }
    }
    Ok(())
}

/// Every allow card of scheduled run `id`'s still up, denied as `answer` denies one; questions and plans wait.
pub(super) fn deny(data: &Path, id: &str) -> io::Result<()> {
    let f = core::fold(&core::session_dir(data, id), true)?.fold;
    let Some(turn) = f.turn.as_ref() else {
        return Ok(());
    };
    let cards = (turn.asks.iter())
        .filter(|(_, r)| ours(r) && !r["items"].is_array() && r["action"] != "plan");
    for (request, _) in cards {
        control::answer_as(data, id, request, "deny", Some(SCHEDULED), "overnight")?;
    }
    Ok(())
}

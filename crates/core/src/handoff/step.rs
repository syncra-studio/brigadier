//! Continuation instruction for `## Next`, shared by deterministic skeleton renewals and the
//! legacy note so cut, switched, stopped, forked, and limit handoffs tell the fresh conversation
//! what to resume and what not to repeat.

use super::Past;
use serde_json::Value;

/// Builds the fixed continuation instruction for `## Next`.
pub(super) fn next(
    id: &str,
    p: &Past,
    why: &str,
    last: &Value,
    branch: &str,
    pending: &str,
    ahead: bool,
) -> String {
    let newest = p
        .entries
        .iter()
        .rev()
        .find(|e| matches!(e.from, "user" | "worker" | "peer"));
    match why {
        "cut" | "switched" if why == "cut" || last["outcome"] != "done" => {
            let tool = p
                .entries
                .iter()
                .rev()
                .find(|e| e.from == "tool" && !e.who.is_empty());
            let at = tool.map_or(String::new(), |t| {
                format!(", its last step {} ({id}#{})", t.who, t.at)
            });
            let asked = newest.map_or(String::new(), |n| {
                format!(" of the newest message ({id}#{})", n.at)
            });
            let check = if branch.is_empty() {
                "Carry on"
            } else {
                "Check `git status` first, then carry on"
            };
            let cause = match why {
                _ if last["outcome"] == "failed" && last["why"] == "context" => format!(
                    "The model's window refused your last turn{at}: the old conversation was too full to go on"
                ),
                _ => format!(
                    "Brigadier stopped your last turn mid-way{at} to renew its full context"
                ),
            };
            let cut = p
                .entries
                .iter()
                .rev()
                .take_while(|e| !matches!(e.from, "user" | "worker" | "peer"))
                .any(|e| e.from == "cut");
            let cut = if cut {
                " A step it stopped while starting is listed as stopped: redo it if still needed."
            } else {
                ""
            };
            format!(
                "{cause}; nobody refused anything.{cut} Any other that failed is listed as failed, the rest went through. {check} with the next step{asked}; don't redo what's done, nor what an older message asked. A step above that returned output gives its size and reference: take what you need from it, or for a file read only the lines you need, rather than running it again."
            )
        }
        "lost" | "picked" | "forked" if ahead => {
            "The user's command comes next, as its own message: say only that you're ready for it, and start nothing before it.".into()
        }
        // Its CLI's own words for why the old one couldn't go on, so the step that did it isn't
        // taken again, as a file too big for it read whole.
        "unresumable" if last["outcome"] == "unresumable" => format!(
            "The old conversation couldn't go on: {}. Carry on from where it stopped, without repeating what caused that: don't read a large image or video whole again; check a file's size first, and take only what you need of a big one another way, or ask the user.",
            last["reason"].as_str().unwrap_or("").trim_end_matches('.')
        ),
        "rebirth" | "lost" | "picked" | "forked" | "limited" if !pending.is_empty() => {
            super::FOLLOWS.into()
        }
        _ if last["outcome"] == "done" => {
            "Your last turn was done. Look at the live state above, then say only that you're ready for the next message.".into()
        }
        _ if last["began"] == true => {
            "The last turn stopped early. Check the files, carry on from where it stopped, and don't redo anything already done.".into()
        }
        _ => "The last message wasn't worked on yet. Do it now.".into(),
    }
}

/// A fresh conversation that couldn't go on in its very first turn, as the one before it:
/// another would only end the same, so it stops here, once, with its reason.
pub(super) fn again(why: &str, last: &Value) -> std::io::Result<()> {
    if why != "unresumable" || last["switch"]["why"] != "unresumable" {
        return Ok(());
    }
    let said = last["reason"].as_str().unwrap_or("").trim_end_matches('.');
    Err(std::io::Error::other(format!(
        "the new conversation stopped the same way at once ({said}), so no other was started. Send a message without what caused it to go on."
    )))
}

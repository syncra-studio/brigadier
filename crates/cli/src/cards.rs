//! Brigadier's own cards that wait on the user: a browser action's yes [D518], an app's on the Mac
//! [D31] and a mockup offer's pick [D2055]. The call that raises one waits a while, then says it
//! waits; the card stays up, and the answer comes to the agent as a message.

use crate::owner;
use brigadier_core::{self as core, fold::outlives};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

/// How long a call waits on its card: inside the 30 s after which a Codex `exec` hands back what it
/// has and the 40 s and 120 s a Claude lead gave its shell, with room for the call around it. A
/// pipe into `tail` shows nothing till the call ends, so only its end tells the agent.
pub(crate) const WAIT: Duration = Duration::from_secs(20);

/// What a call hears while its card is still up, `then` what a yes asks of it: one line, so a
/// `tail` shows it whole.
pub(crate) fn waiting(question: &str, then: &str) -> Value {
    json!({"ok": true, "text": format!("Waiting for the user's yes: {question} Nothing was done. Don't repeat or stop this call; go on with other work or end your turn. Their answer comes to you as a message, even after your turn ends, and may be in before your reply is: don't write that it waits on them; {then}")})
}

/// What a call hears at once when its card is still up from before it.
pub(crate) fn still(question: &str) -> Value {
    json!({"ok": true, "text": format!("Still waiting for the user's yes: {question} Nothing was done. Don't call again: their answer comes to you as a message, and may be in before your reply is: don't write that it waits on them.")})
}

/// A daemon's first look at each session that needs the user or works: a card the daemon before it
/// left up has no call to let through, so it's withdrawn, and an agent mid-turn hears so.
pub fn left_up(data: &Path, rows: &BTreeMap<String, Value>) {
    static LOOKED: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
    for (id, row) in rows {
        let first = LOOKED.lock().unwrap().insert(id.clone());
        // A worker's card its lead answers doesn't mark it; a failed turn's amber hides a tab left
        // to the user.
        let up = matches!(row["mark"].as_str(), Some("needs" | "working" | "amber"))
            || row["worker"]["asks"] == true;
        if first && up {
            let (data, id) = (data.to_path_buf(), id.clone());
            thread::spawn(move || withdraw(&data, &id));
        }
    }
}

fn withdraw(data: &Path, id: &str) {
    let Ok(f) = core::fold(&core::session_dir(data, id), true).map(|f| f.fold) else {
        return;
    };
    let asked = (f.turn.as_ref().map(|t| &t.asks).into_iter().flatten()).chain(&f.kept);
    let ours = |c: &str| {
        crate::browser::ours(c)
            || crate::computer::ours(c)
            || crate::sim::live(c)
            || crate::mcp::app::live(c)
    };
    let left: Vec<_> = asked.filter(|(c, r)| outlives(r) && !ours(c)).collect();
    // Its host may have gone meanwhile: it writes what's withdrawn.
    let host = || core::load(data, id).and_then(|spec| owner::ensure(data, &spec));
    // A tab handed to the user in a window the daemon before it knew.
    let lost = (f.handoffs.keys()).filter(|tab| !crate::browser::handoff::waits(tab));
    for tab in lost {
        let item = json!({"kind": "browser_handoff_done", "tab": tab, "status": "ended"});
        crate::browser::handoff::tell(data, id, item);
    }
    if left.is_empty() || host().is_err() {
        return;
    }
    for (card, r) in left {
        let event = card.split('-').next().unwrap_or("");
        let item = json!({"kind": "resolved", "id": card, "decision": null});
        let note = json!({"op": "note", "data": {"event": event, "item": item}});
        if let Err(e) = owner::call(data, id, note) {
            eprintln!("brigadierd: {id} keeps {card} up: {e}");
            continue;
        }
        // A page asked, not the agent.
        if event == "app" {
            continue;
        }
        let text = format!(
            "[decision] Brigadier restarted while your card was up (\u{201c}{}\u{201d}), so it was withdrawn and nothing was done. Make that call again if you still need it: it asks the user once more.",
            r["reason"].as_str().unwrap_or("")
        );
        crate::control::tell(data, id, &format!("{card}.gone"), &text, false);
    }
}

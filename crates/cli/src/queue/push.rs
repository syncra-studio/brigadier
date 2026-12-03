//! A queued message the user pushes: into the turn that runs, or as the next one where none does.

use super::*;
use std::time::{Duration, Instant};

/// What a command on a message no longer queued answers: it went, or was deleted, meanwhile, which
/// is nothing to show the user. Not ok, so a client that doesn't know `gone` takes it as before.
pub(super) fn gone(qid: &str) -> Value {
    json!({"ok": false, "gone": true, "error": missing(qid).to_string()})
}

/// Whether a refusal only says the session is between states (a turn not begun yet, a summary, a
/// switch or restart under way, an agent that just exited): it passes by itself, so it's tried
/// again and never shown.
pub(super) fn passing(reply: &Value) -> bool {
    let busy = [
        "not_running",
        "busy",
        "changed",
        "busy: a turn is running",
        "no_child",
    ];
    reply["error"].as_str().is_some_and(|e| busy.contains(&e))
}

/// When a push between states is answered by: within the phone's 30 s deadline.
const WAIT: Duration = Duration::from_secs(28);
/// A try's longest: one that starts a turn waits for its agent's start (`owner::call`'s spawn).
const TRY: Duration = Duration::from_secs(20);

/// `queue <id> steer <qid>`, under its queued id: gone from the queue once the log has it. Between
/// states nothing takes it yet: it's tried again a second apart, the lock let go between, as the
/// judge's is. A Stop since it was clicked (`--stops`, those its row showed) or its first try ends
/// it, a Resume after it too; a queue paused before then doesn't (Send now on a paused row). Still
/// refused, it stays queued, and its refusal is answered. With no turn it starts one, so never
/// beside a `!` command.
pub(super) fn steer(
    data: &Path,
    id: &str,
    dir: &Path,
    qid: &str,
    args: &[String],
) -> io::Result<Option<Value>> {
    let start = Instant::now();
    let mut stops = flag(args, "--stops").and_then(|n| n.parse().ok());
    loop {
        let (reply, went) = change(dir, |q| {
            if !q.items.iter().any(|i| i.id == qid) {
                return Ok((gone(qid), false));
            }
            let first = *stops.get_or_insert(q.stops);
            if q.stops != first {
                return Ok((json!({"ok": false, "error": "paused"}), false));
            }
            let item = (q.items.iter())
                .find(|i| i.id == qid && i.shell.is_none())
                .ok_or_else(|| missing(qid))?;
            if item.to.is_some() {
                let n = q.items.len();
                return Ok(match to::give(data, id, q, qid, true)? {
                    Some(reply) => (reply, q.items.len() < n),
                    None if q.items.len() < n => (Value::Null, true),
                    // Its worker is paused: it waits for Resume, said so rather than as sent.
                    None => (json!({"ok": false, "error": "paused"}), false),
                });
            }
            if !q.running.is_empty() && core::fold(dir, true)?.fold.turns.is_empty() {
                let message = "A command is running: this goes once it ends.";
                return Ok((
                    json!({"ok": false, "error": "command_running", "message": message}),
                    false,
                ));
            }
            // A try begun past this, the lock waited for, could answer after the phone gave up.
            if start.elapsed() + TRY > WAIT {
                return Ok((json!({"ok": false, "error": "busy"}), false));
            }
            let origin = item.origin.as_deref().unwrap_or("user");
            let (text, parts) = (item.text.clone(), item.parts.clone());
            let reply = control::steer_as(data, id, &text, &parts, Some(qid), origin, true)?;
            let went = went(dir, &reply, qid);
            if went {
                q.items.retain(|i| i.id != qid);
            }
            Ok((reply, went))
        })?;
        if went {
            return Ok(None);
        }
        if !passing(&reply) || start.elapsed() + Duration::from_secs(1) + TRY > WAIT {
            return Ok(Some(reply));
        }
        thread::sleep(Duration::from_secs(1));
    }
}

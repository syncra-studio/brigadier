//! Carrying a cut turn on by itself: after a passing failure [D339] or a death nobody chose [D58].

use super::super::Fold;
use crate::adapters;
use serde_json::{Value, json};

/// How many times Brigadier resumes a turn the network cut, by itself, before Try again [D339].
pub const RECONNECTS: u64 = 3;

/// The resume due for a last turn a passing failure ended (no connection, busy servers, a timeout)
/// [D339], or a death nobody chose cut after its input was taken [D58]: its command id, one per
/// try, so a repeat or a racing pass finds it logged; which try; the turn it carries on. `now`:
/// the user's Try again, past the tries or a Stop.
pub fn reconnect(fold: &Fold, now: bool) -> Option<Value> {
    let last = fold.last.as_ref().filter(|_| fold.turn.is_none())?;
    // A summary turn's failure isn't carried on: its renewal goes ahead without it [rev 3 §4].
    // Another agent or login picked by the user halts automatic reconnect on the old one.
    if last["origin"] == "summary" || (!now && (last["halted"] == true || fold.picked.is_some())) {
        return None;
    }
    let backend = last["backend"].as_str().unwrap_or("");
    let died = last["outcome"] == "interrupted"
        && unchosen(&last["reason"])
        && fold.resume.contains_key(backend);
    let has_prompt = last["origin"] == "user"
        || last["origin"]
            .as_str()
            .is_some_and(|o| o.starts_with("peer:"))
        || last["parts"]["parts"].is_array();
    let passing = last["outcome"] == "failed"
        && last["why"].as_str().is_some_and(adapters::temporary)
        && (fold.resume.contains_key(backend) || has_prompt);
    if !died && !passing {
        return None;
    }
    let cid = last["cid"].as_str().or(last["id"].as_str())?;
    due(cid, &last["id"], backend, died, now)
}

/// The carry-on due for a delivered turn whose host died with no signal it logged (a crash, an
/// unsent KILL): the same due its new host's start leaves once it ends that turn [D58].
pub fn host_died(fold: &Fold) -> Option<Value> {
    let t = fold.turn.as_ref().filter(|t| {
        t.delivered.is_some()
            && t.origin != "summary"
            && fold.signal.is_null()
            && fold.resume.contains_key(&t.backend)
    })?;
    due(
        t.cid.as_deref().unwrap_or(&t.id),
        &t.id.as_str().into(),
        &t.backend,
        true,
        false,
    )
}

fn due(cid: &str, turn: &Value, backend: &str, died: bool, now: bool) -> Option<Value> {
    let (root, n) = match cid.rsplit_once(".n").map(|(r, n)| (r, n.parse::<u64>())) {
        Some((root, Ok(n))) => (root, n),
        _ => (cid, 0),
    };
    (now || n < RECONNECTS).then(|| {
        json!({"cid": format!("{root}.n{}", n + 1), "attempt": n + 1, "max": RECONNECTS,
               "turn": turn, "of": cid, "backend": backend, "died": died})
    })
}

/// Whether a turn's agent or host died of what nobody chose [D58]: a crash (a non-zero exit, a
/// signal other than HUP, INT, QUIT or TERM, so a KILL with no sender too), or a host gone with no
/// signal it logged. HUP, INT, QUIT and TERM, or a shell's 128+ exit for them, are someone's stop.
fn unchosen(reason: &Value) -> bool {
    const STOPS: [i64; 4] = [1, 2, 3, 15];
    if reason["owner_restarted"] == true {
        return reason["signal"].is_null();
    }
    let exit = &reason["child_exited"];
    match (exit["signal"].as_i64(), exit["code"].as_i64()) {
        (Some(s), _) => !STOPS.contains(&s),
        (None, Some(c)) => c != 0 && !STOPS.iter().any(|s| c == 128 + s),
        _ => false,
    }
}

//! A new chat's agent opened while its first message is still being typed, so Enter finds it ready
//! [D186, D202]. Its session is made as Enter's would be, kept out of every list (`WARM`) until
//! Enter takes it or a delete ends it.

use super::Call;
use crate::fold::Fold;
use crate::{Spec, adapters, cli_version};
use serde_json::{Value, json};

/// Marks a session opened ahead of its first message: listed nowhere, deleted when not taken.
pub const WARM: &str = "warm";
/// Marks a warm session while `start` is replacing its spec: still hidden from lists until written.
pub const CLAIMED: &str = "warm.start";
/// The mark the daemon's sweep took from one never taken, before its delete: still listed nowhere.
pub const SWEPT: &str = "warm.gone";

/// Whether a session directory is still in its hidden warm-up/claim/sweep phase.
pub fn hidden(dir: &std::path::Path) -> bool {
    [WARM, CLAIMED, SWEPT].iter().any(|f| dir.join(f).exists())
}

/// Launches `spec`'s agent with no message, in `cwd` (its project's folder: the worktree is made at
/// Enter, its first turn moving the thread there), and notes what it runs with, so Enter's message
/// goes straight into it.
pub fn warm(spec: &Spec, f: &Fold, call: Call, cwd: &str) -> Value {
    let refused = |e: String| json!({"ok": false, "result": "refused", "error": e});
    let b = spec.backend.as_str();
    let Some(a) = adapters::get(b).filter(|a| a.warms()) else {
        return refused(format!("{b} isn't opened ahead"));
    };
    let Some(run) = crate::account::first_run(spec, f, b, None) else {
        return crate::account::unavailable_login();
    };
    if let Err(e) = crate::trust::ensure(&run, a) {
        return refused(e);
    }
    let held = crate::projects::held(&crate::data_of(spec), spec);
    let level = match super::level(spec, a, held) {
        Ok(level) => level.map(String::from),
        Err(e) => return refused(e.to_string()),
    };
    let run = match (Spec { level, ..run }).ruled(b) {
        Ok(run) => run,
        Err(e) => return refused(e),
    };
    // As a first message's input would say it: Enter's compares with it.
    let mut setup = adapters::setup(&run);
    crate::summary::stamp(&run, b, &mut setup);
    super::setup::marks(spec, held, &mut setup);
    let mut run = Spec {
        cwd: cwd.into(),
        ..run
    };
    crate::standing::extensions::pin(&mut run, b, false);
    let launch = a.launch(&run, None, None);
    let env: serde_json::Map<String, Value> =
        launch.env.into_iter().map(|(k, v)| (k, v.into())).collect();
    let req = json!({"op": "spawn", "backend": b, "argv": launch.argv, "env": env, "cwd": cwd,
        "keep_stdin": launch.keep_stdin, "input": launch.input, "cli_version": cli_version(spec, a)});
    let reply = match crate::host::accounts::launch(&run, call, req) {
        Ok(reply) if reply["ok"] == true => reply,
        Ok(reply) => return reply,
        Err(e) => return refused(e.to_string()),
    };
    match call(json!({"op": "note", "data": {"event": "retuned", "setup": setup}})) {
        Ok(_) => reply,
        Err(e) => refused(e.to_string()),
    }
}

//! The thread's open: started or resumed with the session's setup, then its skills listed.

use super::{Shared, call, reply, say};
use serde_json::{Value, json};
use std::thread;

/// A failed open ends the helper with the first message's refusal: no turn runs on a setup that
/// didn't take [D222].
pub(super) fn open(state: &Shared, c: &Value) -> Result<(), String> {
    let o = &c["open"];
    {
        let mut st = state.lock().unwrap();
        st.cwd = o["cwd"].as_str().unwrap_or("").into();
        st.grants = c["grants"].as_array().cloned().unwrap_or_default();
    }
    // The library's skills, as its one extra root: this server is this session's alone [D2043].
    let mut o = o.clone();
    if let Some(roots) = o.as_object_mut().and_then(|o| o.remove("skillRoots"))
        && let Err(e) = call(state, "skills/extraRoots/set", json!({"extraRoots": roots}))
    {
        eprintln!("Codex took no library skills: {e}");
    }
    let inject = o.as_object_mut().and_then(|o| o.remove("inject"));
    let method = if o["threadId"].is_string() {
        "thread/resume"
    } else {
        "thread/start"
    };
    let memory = o["config"]["memories.generate_memories"] == true;
    match call(state, method, o) {
        Ok(r) => {
            let thread = r["thread"]["id"].clone();
            state.lock().unwrap().thread = thread.as_str().unwrap_or("").into();
            // Best effort: a refusal leaves the thread as it was [archived-bench D55].
            if let Some(items) = inject
                && let Err(e) = call(
                    state,
                    "thread/inject_items",
                    json!({"threadId": thread, "items": items}),
                )
            {
                eprintln!("Codex took no summary of its old thread: {e}");
            }
            // A resume keeps the thread's stored memory mode whatever its config says (codex-rs
            // `ThreadMetadataSync::for_resume`), so the switch is set on it too [D469].
            if method == "thread/resume" {
                let mode = if memory { "enabled" } else { "disabled" };
                let set = json!({"threadId": thread, "mode": mode});
                if let Err(e) = call(state, "thread/memoryMode/set", set) {
                    eprintln!("Codex kept this thread's memory mode: {e}");
                }
            }
            // Its result names the model it runs (`ran.real`).
            say(
                json!({"method": "thread/started", "params": {"thread": {"id": thread, "model": r["model"]}}}),
            );
            skills(state);
            Ok(())
        }
        Err(e) => {
            reply(c["id"].as_str().unwrap_or(""), Some(e.clone()));
            Err(format!("Codex refused {method}: {e}"))
        }
    }
}

/// Its skills for the session's folder, listed again whenever it says they changed [D2009].
pub(super) fn skills(state: &Shared) {
    let state = state.clone();
    thread::spawn(move || {
        let cwd = state.lock().unwrap().cwd.clone();
        match call(&state, "skills/list", json!({"cwds": [cwd]})) {
            Ok(r) => say(json!({"type": "brigadier.skills", "data": r})),
            Err(e) => eprintln!("Codex listed no skills: {e}"),
        }
    });
}

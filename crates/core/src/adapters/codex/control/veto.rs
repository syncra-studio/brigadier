//! Codex's hook: the shell guard, Brigadier's `hook drive` as a PreToolUse hook on every tool.
//! Given in the thread's settings and trusted there by its own hash, so no other hook's trust
//! changes (`bypass_hook_trust` would run a repo's untrusted ones too).

use crate::Spec;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::Path;

/// Whether Codex `v` takes the shell guard: from 0.135, never one whose version can't be read.
fn guarded(v: &str) -> bool {
    let newer = brigadier_frames::system::newer;
    newer(v, "0") && !newer("0.135.0", v)
}

/// Whether a guard that can't run blocks the call on Codex `v`: from 0.173, where `onFailure` was
/// proved. Not on Windows: the proof is of the trust key as macOS and Linux write it.
fn blocks(v: &str) -> bool {
    let newer = brigadier_frames::system::newer;
    !cfg!(windows) && newer(v, "0") && !newer("0.173.0", v)
}

/// What a worker's start says when its Codex runs without the guard: it never refuses to start.
pub(in super::super) fn unguarded(v: &str) -> Option<String> {
    (!guarded(v)).then(|| match v.is_empty() {
        true => "Brigadier couldn't read this Codex's version, so the worker runs without the guard that keeps it in its own worktree. Update Codex if it's older than 0.135.".into(),
        false => format!("This Codex ({v}) is too old for the guard that keeps a worker in its own worktree, so the worker runs without it. Update Codex to 0.135 or later."),
    })
}

/// Adds the hook to `open`'s settings on a version that has it: the shell guard every agent has,
/// the computer-use one and the agent CLIs' [D28, D175] (`codex::rules::drive`). From 0.135 Codex takes the guard by the same key and hash, but
/// `onFailure` only from 0.173 (`blocks`), so before that a guard that can't run lets the call
/// through.
pub(super) fn add(spec: &Spec, open: &mut Value, me: &Path) {
    let v = crate::cli_version(spec, &super::super::Codex);
    if !guarded(&v) {
        return;
    }
    // Windows runs a hook under PowerShell, Codex's shell there whenever it finds one, from 0.135
    // (codex-rs `build_hooks_config`, `default_user_shell`; seen refusing on 0.179).
    let me = match cfg!(windows) {
        true => format!("& '{}'", me.display().to_string().replace('\'', "''")),
        false => format!("'{}'", me.display().to_string().replace('\'', r"'\''")),
    };
    // The shell guard waits while the build output copies in (D56), under 10 minutes.
    let mut handler = json!({"async": false, "command": format!("{me} hook drive codex"), "timeout": 600, "type": "command"});
    if blocks(&v) {
        handler["onFailure"] = "block".into();
    }
    let group = json!({"hooks": [handler], "matcher": "*"});
    // Codex trusts a hook by its definition's hash: keys sorted, compact (codex-rs `hook_hash`).
    let mut hashed = json!({"event_name": "pre_tool_use"});
    for (key, value) in group.as_object().into_iter().flatten() {
        hashed[key] = value.clone();
    }
    hashed.sort_all_objects();
    let hash: String = (Sha256::digest(hashed.to_string()).iter())
        .map(|b| format!("{b:02x}"))
        .collect();
    // The session-flags layer's key, its path under `C:\` on Windows (codex-rs
    // `synthetic_layer_path`).
    let root = if cfg!(windows) {
        r"C:\<session-flags>\"
    } else {
        "/<session-flags>/"
    };
    let key = format!("{root}config.toml:pre_tool_use:0:0");
    let mut hooks = json!({"PreToolUse": [group]});
    hooks["state"][key] = json!({"trusted_hash": format!("sha256:{hash}")});
    open["config"]["hooks"] = hooks;
}

/// Codex's own hint on subagents comes after the start text and else holds a session back from its
/// own and from starting workers too, so this one frees the first, a worker's too, and tells a lead
/// them apart.
const OWN: &str = "Spawn sub-agents with `spawn_agent` whenever you see fit, code included.";
const LEAD: &str = " Asked for a sub-agent, call `spawn_agent`, never `brigadier start`. Brigadier's workers are not sub-agents: start one with `brigadier start` whenever your developer instructions say to, without asking.";

/// A code-mode-only model (gpt-6.2-sol) otherwise gets the blocking question tool only inside
/// `exec`, and its async one top-level, which asks in text and sleeps (0.177.4). Only a Codex known
/// to be 0.150 or later gets the flag: an older one may not know this table under `features`, nor
/// the hint, and refuses to start a thread with a key it doesn't know.
pub(super) fn direct(spec: &Spec, open: &mut Value) {
    let v = crate::cli_version(spec, &super::super::Codex);
    if brigadier_frames::system::newer("0.150.0", &v) || !brigadier_frames::system::newer(&v, "0") {
        return;
    }
    // A helper that only writes or makes one call starts none.
    let helper = ["no_tools", "sealed", "connector"];
    if !helper.iter().any(|k| spec.opts.contains_key(*k)) {
        let lead = if spec.naked { "" } else { LEAD };
        open["config"]["features.multi_agent_v2.multi_agent_mode_hint_text"] =
            format!("{OWN}{lead}").into();
    }
    let mut launch = open["launch"].as_array().cloned().unwrap_or_default();
    launch.extend(
        [
            "-c",
            "features.code_mode.direct_only_tool_namespaces=[\"message_user\"]",
        ]
        .map(Value::from),
    );
    open["launch"] = launch.into();
}

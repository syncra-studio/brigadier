//! The summary turn's tool block on Codex [D92, D65 Q11]: Brigadier's `hook tool` as a PreToolUse
//! hook on every tool, as on Claude, which refuses each call before it runs while a summary turn
//! does; and the shell guard, `hook drive`. Given in the thread's settings and trusted there by
//! their own hashes, so no other hook's trust changes (`bypass_hook_trust` would run a repo's untrusted ones too). A hook that fails or times
//! out blocks too. Hosted web search runs on OpenAI's side, past any hook: the summary's check
//! counts it as a tool and fails that summary. The tools stay as they are, so the prompt cache holds.

use crate::Spec;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::Path;

/// Adds the hooks to `open`'s settings on a version that has them: the veto, and the shell guard
/// every agent has, the computer-use one and the agent CLIs' [D28, D175]. From 0.135 Codex takes
/// the guard by the same key and hash, but `onFailure` only with the veto, so before that a guard
/// that can't run lets the call through.
/// shortcut: no guard on Windows, where the key, path and quoting differ; add it once seen there.
pub(super) fn add(spec: &Spec, open: &mut Value, me: &Path) {
    let vetoes = crate::summary::vetoes(spec, "codex");
    let newer = crate::adapters::setup::newer;
    let v = crate::cli_version(spec, &super::super::Codex);
    if !vetoes && (cfg!(windows) || !newer(&v, "0") || newer("0.135.0", &v)) {
        return;
    }
    let q = |p: &Path| p.display().to_string().replace('\'', r"'\''");
    let (me, flag) = (q(me), q(&crate::summary::flag(&spec.dir)));
    let (mut groups, mut state) = (vec![], serde_json::Map::new());
    // `tool` is skipped under skeleton renewal (no summary turn runs) and guarded by the flag
    // otherwise; `drive codex` is the shell guard every Codex run needs (`codex::rules::drive`).
    let mut specs = vec![];
    if vetoes && !crate::handoff::skeleton::on() {
        specs.push((3, format!("test ! -e '{flag}' || '{me}' hook tool")));
    }
    // The shell guard waits while the build output copies in (D56), under 10 minutes.
    specs.push((600, format!("'{me}' hook drive codex")));
    for (at, (timeout, command)) in specs.into_iter().enumerate() {
        let mut handler = json!({"async": false, "command": command});
        if vetoes {
            handler["onFailure"] = "block".into();
        }
        handler["timeout"] = timeout.into();
        handler["type"] = "command".into();
        // Codex trusts a hook by its definition's hash: keys sorted, compact (codex-rs `hook_hash`).
        let hashed = json!({"event_name": "pre_tool_use", "hooks": [handler], "matcher": "*"});
        let hash: String = (Sha256::digest(hashed.to_string()).iter())
            .map(|b| format!("{b:02x}"))
            .collect();
        // The session-flags layer's key on macOS and Linux; Windows' starts `C:\`, so there
        // no hook is given and no summary turn runs.
        let key = format!("/<session-flags>/config.toml:pre_tool_use:{at}:0");
        state.insert(key, json!({"trusted_hash": format!("sha256:{hash}")}));
        groups.push(json!({"matcher": "*", "hooks": hashed["hooks"]}));
    }
    open["config"]["hooks"] = json!({"PreToolUse": groups});
    open["config"]["hooks"]["state"] = state.into();
}

/// A code-mode-only model (gpt-6.2-sol) otherwise gets the blocking question tool only inside
/// `exec`, and its async one top-level, which asks in text and sleeps (0.177.4). Only a Codex known
/// to be 0.150 or later gets the flag: an older one may not know this table under `features`.
pub(super) fn direct(spec: &Spec, open: &mut Value) {
    let v = crate::cli_version(spec, &super::super::Codex);
    if crate::adapters::setup::newer("0.150.0", &v) || !crate::adapters::setup::newer(&v, "0") {
        return;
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

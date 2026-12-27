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

/// Whether Codex `v` takes the shell guard: from 0.135, never one whose version can't be read.
fn guarded(v: &str) -> bool {
    let newer = crate::adapters::setup::newer;
    newer(v, "0") && !newer("0.135.0", v)
}

/// What a worker's start says when its Codex runs without the guard: it never refuses to start.
pub(in super::super) fn unguarded(v: &str) -> Option<String> {
    (!guarded(v)).then(|| match v.is_empty() {
        true => "Brigadier couldn't read this Codex's version, so the worker runs without the guard that keeps it in its own worktree. Update Codex if it's older than 0.135.".into(),
        false => format!("This Codex ({v}) is too old for the guard that keeps a worker in its own worktree, so the worker runs without it. Update Codex to 0.135 or later."),
    })
}

/// Adds the hooks to `open`'s settings on a version that has them: the veto, and the shell guard
/// every agent has, the computer-use one and the agent CLIs' [D28, D175]. From 0.135 Codex takes
/// the guard by the same key and hash, but `onFailure` only with the veto, so before that a guard
/// that can't run lets the call through.
pub(super) fn add(spec: &Spec, open: &mut Value, me: &Path) {
    let vetoes = crate::summary::vetoes(spec, "codex");
    if !vetoes && !guarded(&crate::cli_version(spec, &super::super::Codex)) {
        return;
    }
    let q = |p: &Path| p.display().to_string().replace('\'', r"'\''");
    // Windows runs a hook under PowerShell, Codex's shell there whenever it finds one, from 0.135
    // (codex-rs `build_hooks_config`, `default_user_shell`; seen refusing on 0.179).
    let me = match cfg!(windows) {
        true => format!("& '{}'", me.display().to_string().replace('\'', "''")),
        false => format!("'{}'", q(me)),
    };
    let flag = q(&crate::summary::flag(&spec.dir));
    let (mut groups, mut state) = (vec![], serde_json::Map::new());
    // `tool` is skipped under skeleton renewal (no summary turn runs) and guarded by the flag
    // otherwise; `drive codex` is the shell guard every Codex run needs (`codex::rules::drive`).
    let mut specs = vec![];
    if vetoes && !crate::handoff::skeleton::on() {
        specs.push((3, format!("test ! -e '{flag}' || {me} hook tool")));
    }
    // The shell guard waits while the build output copies in (D56), under 10 minutes.
    specs.push((600, format!("{me} hook drive codex")));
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
        // The session-flags layer's key, its path under `C:\` on Windows (codex-rs
        // `synthetic_layer_path`). The veto's `test` is sh's, so no summary turn runs there.
        let root = if cfg!(windows) {
            r"C:\<session-flags>\"
        } else {
            "/<session-flags>/"
        };
        let key = format!("{root}config.toml:pre_tool_use:{at}:0");
        state.insert(key, json!({"trusted_hash": format!("sha256:{hash}")}));
        groups.push(json!({"matcher": "*", "hooks": hashed["hooks"]}));
    }
    open["config"]["hooks"] = json!({"PreToolUse": groups});
    open["config"]["hooks"]["state"] = state.into();
}

/// Codex's own hint on subagents comes after the start text and else stops a lead from starting
/// workers too, so this one tells them apart.
const HINT: &str = "Do not spawn sub-agents unless the user, AGENTS.md, a skill or your developer instructions ask for them. Brigadier's workers are not sub-agents: the user's settings already ask for them, so start one with `brigadier start` whenever your developer instructions say to, without asking.";

/// A code-mode-only model (gpt-6.2-sol) otherwise gets the blocking question tool only inside
/// `exec`, and its async one top-level, which asks in text and sleeps (0.177.4). Only a Codex known
/// to be 0.150 or later gets the flag: an older one may not know this table under `features`, nor
/// the hint, and refuses to start a thread with a key it doesn't know.
pub(super) fn direct(spec: &Spec, open: &mut Value) {
    let v = crate::cli_version(spec, &super::super::Codex);
    if crate::adapters::setup::newer("0.150.0", &v) || !crate::adapters::setup::newer(&v, "0") {
        return;
    }
    if !spec.opts.contains_key("no_tools") && !spec.opts.contains_key("sealed") {
        open["config"]["features.multi_agent_v2.multi_agent_mode_hint_text"] = HINT.into();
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

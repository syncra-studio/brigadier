//! `agents test <agent>` [D617, D618]: one tiny prompt on a throwaway conversation, through the
//! adapter's own launch and parse as the message writer runs it. It passes at the agent's first
//! words, thought or step, fails at its first error, and one silent for a minute didn't answer [D70].
//! Whether it answered is the reply's `passed`; why not is its `why`, in our words, with what to do
//! about it as `kind` and the CLI's own words as `reason`. Failing to run the check at all is the
//! command's error.

use brigadier_core::adapters::{self, Adapter, Event};
use brigadier_core::{Run, Spec, writer};
use brigadier_frames::log;
use brigadier_frames::system;
use serde_json::{Value, json};
use std::fs;
use std::io;
use std::path::Path;
use std::time::{Duration, Instant};

/// A working agent shows its first word in 2–4 s, a broken one fails sooner [D70]; its first run on
/// a slow computer or line takes far longer.
const SECS: u64 = 60;

/// How CLIs say that the account isn't allowed this agent or model, in no code of their own.
const NO_ACCESS: [&str; 6] = [
    "no credits left",
    "not have access",
    "not supported when using",
    "not included in your plan",
    "is required to connect",
    "subscription",
];

pub(super) fn test(data: &Path, a: &'static dyn Adapter) -> io::Result<Value> {
    // The check just made for the card, never another folder's older list.
    let home = system::home_path("");
    let card = super::saved(data, a, &home, None);
    let listed = card["models"].as_array().cloned().unwrap_or_default();
    let (local, models): (Vec<Value>, Vec<Value>) =
        listed.into_iter().partition(|m| m["local"] == true);
    // Local models only, or none listed: no account to check, so nothing to test [D618].
    if models.is_empty() {
        return Ok(json!({"ok": true, "passed": true, "skipped": true}));
    }
    let dir = data.join("setup").join(format!("test-{}", a.name()));
    fs::create_dir_all(&dir)?;
    // The account's own default, the one it runs unpicked: a cheaper one may not be the account's to
    // use. None named: left unpicked, so its CLI takes it.
    // Nor from a list kept from an earlier check: it may be another account's.
    let default = (models.iter()).find(|m| m["default"] == true && card["models_kept"] != true);
    let text = |v: &Value| v.as_str().map(String::from);
    let model = default.and_then(|m| text(&m["id"]));
    let effort = default.and_then(|m| text(&m["efforts"][0]));
    // On the account new sessions start on, without paying a redundant live CLI check first.
    let (account, on) = crate::accounts::check_as_cached(data, a, &dir);
    // Never on a computer's login removed from Brigadier [#1056].
    if account.is_empty() && brigadier_core::account::login_off(data, a.name()) {
        return Err(io::Error::other(crate::accounts::no_account(a, "test")));
    }
    let mut run = Run::own_login(&Spec {
        id: format!("agent-test-{}", a.name()),
        backend: a.name().into(),
        cwd: dir.display().to_string(),
        model,
        effort,
        level: a.can().levels.first().map(|l| l.to_string()),
        created: log::now_ms(),
        dir: dir.clone(),
        opts: [("test_prompt".into(), String::new())].into(),
        ..Default::default()
    });
    run.account = on.account;
    run.cid = Some(system::uuid());
    let active = brigadier_frames::wait_lock(&dir.join("writer.lock"))?;
    // Clean up any prior leftover records before starting.
    for (_, _, id, paths) in writer::left(&dir) {
        let _ = writer::remove(a, &run, &id, &paths);
    }
    let ask = |run: &Run| {
        let began = Instant::now();
        let outcome = writer::write(a, run, &account, "Reply with OK.", &active, SECS);
        let late = began.elapsed() >= Duration::from_secs(SECS);
        outcome.err().and_then(|f| problem(a.label(), f, late))
    };
    let mut wrong = ask(&run);
    // The account can't be used, but a local model needs none: it works all the same if one answers.
    if let (Some("access" | "sign-in"), Some(m)) = (
        wrong.as_ref().and_then(|w| w["kind"].as_str()),
        local.first(),
    ) {
        let mut on_local = run.clone();
        (on_local.model, on_local.effort) = (text(&m["id"]), None);
        on_local.cid = Some(system::uuid());
        if ask(&on_local).is_none() {
            wrong = None;
        }
    }
    // Clean up throwaway test conversation asynchronously so onboarding never waits 15-60s on
    // CLI session deletion after the agent already answered.
    let cleanup_run = run.clone();
    brigadier_core::wait_at_exit(std::thread::spawn(move || {
        let _held = active;
        let all_gone = writer::left(&dir)
            .into_iter()
            .all(|(_, _, id, paths)| writer::remove(a, &cleanup_run, &id, &paths).is_ok());
        if all_gone {
            let _ = brigadier_core::background::drop_temp(&dir);
            let _ = fs::remove_dir_all(&dir);
        }
    }));
    Ok(wrong.unwrap_or_else(|| json!({"ok": true, "passed": true})))
}

/// Why a test prompt failed, as its reply; none where the agent works all the same: a limit ends by itself.
fn problem(label: &str, failure: writer::Failure, late: bool) -> Option<Value> {
    let failed = |kind: &str, why: String, reason: Option<String>| {
        Some(json!({"ok": true, "passed": false, "kind": kind, "why": why, "reason": reason}))
    };
    // Silent to the end: any error it named would have ended the wait.
    if late {
        return failed(
            "timeout",
            format!("{label} didn't answer in time. Check your internet, then try again."),
            None,
        );
    }
    // Its last line, the CLI's own words, without the terminal's escapes.
    let reason = system::reason(failure.why.as_bytes()).unwrap_or(failure.why);
    let said = adapters::classify(&reason);
    if matches!(said, Some(Event::Limited(..))) {
        return None;
    }
    let low = reason.to_lowercase();
    let (kind, why) = if matches!(said, Some(Event::OutOfCredits))
        || NO_ACCESS.iter().any(|words| low.contains(words))
    {
        (
            "access",
            format!("Your account's plan or credits don't cover {label}."),
        )
    } else if failure.sign_in || matches!(said, Some(Event::SignIn(_))) {
        (
            "sign-in",
            format!("{label} isn't signed in. Sign in again."),
        )
    } else if failure.offline {
        (
            "offline",
            format!("{label} couldn't get online. Check your internet, then try again."),
        )
    } else {
        ("failed", format!("{label} couldn't answer. Try again."))
    };
    failed(kind, why, Some(reason))
}

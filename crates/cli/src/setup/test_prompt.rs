//! `agents test <agent>` [D617, D618]: one tiny prompt on a throwaway conversation, through the
//! adapter's own launch and parse as the message writer runs it. It passes at the agent's first
//! words, thought or step, fails at its first error, and one silent for 15 s didn't answer [D70].
//! Whether it answered is the reply's `passed`; failing to run the check at all is the command's
//! error. Only a sign-in failure says to sign in again.

use brigadier_core::adapters::{self, Adapter};
use brigadier_core::{Spec, writer};
use brigadier_frames::log;
use serde_json::{Value, json};
use std::fs::{self, File};
use std::io;
use std::path::Path;

/// A working agent shows its first word in 2–4 s, a broken one fails sooner [D70].
const SECS: u64 = 15;

pub(super) fn test(data: &Path, a: &'static dyn Adapter) -> io::Result<Value> {
    let (local, models): (Vec<_>, Vec<_>) =
        (crate::commit::models(data, a.name()).into_iter()).partition(|m| m.local);
    // Local models only, or none listed: no account to check, so nothing to test [D618].
    if models.is_empty() {
        return Ok(json!({"ok": true, "passed": true, "skipped": true}));
    }
    let dir = data.join("setup").join(format!("test-{}", a.name()));
    fs::create_dir_all(&dir)?;
    // Its cheapest beside the one it runs unpicked, else that one, else the first it lists: its
    // own default answers where the first listed may take 40 s to start [D70].
    let default = models.iter().find(|m| m.default).map(|m| m.id.as_str());
    let model = (a.cheap(default, &models))
        .or(default.map(String::from))
        .or_else(|| models.first().map(|m| m.id.clone()));
    let effort = (models.iter().find(|m| Some(&m.id) == model.as_ref()))
        .and_then(|m| m.efforts.first().cloned());
    // On the account new sessions start on, without paying a redundant live CLI check first.
    let (account, on) = crate::accounts::check_as_cached(data, a, &dir);
    // Never on a computer's login removed from Brigadier [#1056].
    if account.is_empty() && brigadier_core::account::login_off(data, a.name()) {
        return Err(io::Error::other(crate::accounts::no_account(a, "test")));
    }
    let run = Spec {
        account: on.account,
        id: format!("agent-test-{}", a.name()),
        backend: a.name().into(),
        cwd: dir.display().to_string(),
        model,
        effort,
        level: a.can().levels.first().map(|l| l.to_string()),
        cid: Some(adapters::uuid()),
        created: log::now_ms(),
        dir: dir.clone(),
        opts: [("test_prompt".into(), String::new())].into(),
        ..Default::default()
    };
    let active = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join("writer.lock"))?;
    active.lock()?;
    // Clean up any prior leftover records before starting.
    for (_, _, id, paths) in writer::left(&dir) {
        let _ = writer::remove(a, &run, &id, &paths);
    }
    let outcome = writer::write(a, &run, &account, "Reply with OK.", &active, SECS);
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
    Ok(match outcome {
        Ok(_) => json!({"ok": true, "passed": true}),
        Err(failure) => {
            // Its last line, the CLI's own words, without the terminal's escapes.
            let reason = adapters::setup::reason(failure.why.as_bytes()).unwrap_or(failure.why);
            let kind = adapters::classify(&reason);
            let signed_out = failure.sign_in || matches!(kind, Some(adapters::Event::SignIn(_)));
            // It works all the same: a limit ends by itself, and its local models need no account.
            let local_only = signed_out || matches!(kind, Some(adapters::Event::OutOfCredits));
            if matches!(kind, Some(adapters::Event::Limited(..)))
                || (local_only && !local.is_empty())
            {
                return Ok(json!({"ok": true, "passed": true}));
            }
            let login = (a.sign_in())
                .filter(|_| signed_out)
                .map(|(_, words)| format!("{} {}", a.bin().0, words.join(" ")));
            json!({"ok": true, "passed": false, "reason": reason, "login": login})
        }
    })
}

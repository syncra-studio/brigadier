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

pub(super) fn test(data: &Path, a: &dyn Adapter) -> io::Result<Value> {
    let models: Vec<_> = (crate::commit::models(data, a.name()).into_iter())
        .filter(|m| !m.local)
        .collect();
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
    // On the account new sessions start on, as its check is [D2082].
    let (account, on) = crate::accounts::check_as(data, a, &dir);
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
    // A conversation a test couldn't remove stays recorded and is tried again; the folder goes once none is left.
    let clean = || {
        (writer::left(&dir).into_iter())
            .all(|(_, _, id, paths)| writer::remove(a, &run, &id, &paths).is_ok())
    };
    clean();
    let active = File::create(dir.join("writer.lock"))?;
    let outcome = writer::write(a, &run, &account, "Reply with OK.", &active, SECS);
    if clean() {
        // Its agent's TMPDIR link in /tmp goes with it.
        let _ = brigadier_core::background::drop_temp(&dir);
        let _ = fs::remove_dir_all(&dir);
    }
    Ok(match outcome {
        Ok(_) => json!({"ok": true, "passed": true}),
        Err(failure) => {
            // Its last line, the CLI's own words, without the terminal's escapes.
            let reason = adapters::setup::reason(failure.why.as_bytes()).unwrap_or(failure.why);
            let signed_out = failure.sign_in
                || matches!(
                    adapters::classify(&reason),
                    Some(adapters::Event::SignIn(_))
                );
            let login = (a.sign_in())
                .filter(|_| signed_out)
                .map(|(_, words)| format!("{} {}", a.bin().0, words.join(" ")));
            json!({"ok": true, "passed": false, "reason": reason, "login": login})
        }
    })
}

//! Agent-facing integration dispatch: dynamic `brigadier help`, `brigadier help <verb>`, and
//! `brigadier <verb> [args…]` for enabled mods under `<data>/mods/<id>/`.

use crate::agent::{cap, refuse};
use brigadier_core::{self as core, mods};
use serde_json::{Value, json};
use std::fs;
use std::io::Read;
use std::path::Path;
use std::process::Stdio;
use std::thread;
use std::time::{Duration, Instant};

/// Most time one external integration command may run before Brigadier stops it.
const TIMEOUT: Duration = Duration::from_secs(60);

fn project_of(data: &Path, me: &str) -> Option<String> {
    core::load(data, me).ok().and_then(|s| s.project)
}

/// Extra lines appended to `brigadier help` when the session has enabled CLI integrations.
pub fn help_footer(data: &Path, me: &str) -> String {
    let project = project_of(data, me);
    let verbs: Vec<(String, String)> = mods::enabled_for(data, project.as_deref())
        .into_iter()
        .filter_map(|m| {
            let verb = m.verb()?.to_string();
            Some((verb, m.manifest.line))
        })
        .collect();
    if verbs.is_empty() {
        return String::new();
    }
    let mut out = String::from("\nInstalled integrations:\n");
    for (verb, line) in verbs {
        out += &format!("  brigadier {verb:<16} {line}\n");
    }
    out
}

/// Help text for `brigadier help <verb>` when `<verb>` belongs to an enabled integration.
pub fn help_for(data: &Path, me: &str, verb: &str) -> Option<String> {
    let project = project_of(data, me);
    let m = mods::by_verb(data, verb, project.as_deref())?;
    Some(m.help_text())
}

/// Dispatches `brigadier <verb> [args…]` if `<verb>` belongs to an enabled integration for `me`.
pub fn run_agent(data: &Path, me: &str, args: &[String], here: &dyn Fn() -> bool) -> Option<Value> {
    let verb = args.first()?.as_str();
    let project = project_of(data, me);
    let m = mods::by_verb(data, verb, project.as_deref())?;
    if args.iter().any(|a| a == "--help") {
        return Some(json!({"ok": true, "text": m.help_text()}));
    }
    let Some(exec) = m.exec_path() else {
        return Some(refuse(&format!(
            "Integration `{}` has no runnable command.",
            m.manifest.name
        )));
    };
    let spec = match core::load(data, me) {
        Ok(s) => s,
        Err(e) => return Some(refuse(&e.to_string())),
    };
    let out_dir = spec.dir.join("mods").join(&m.manifest.id);
    if let Err(e) = fs::create_dir_all(&out_dir) {
        return Some(refuse(&format!("Couldn't prepare output folder: {e}")));
    }
    let mut cmd = brigadier_frames::spawn::windowless(&exec);
    cmd.args(&args[1..])
        .current_dir(&spec.cwd)
        .env("BRIGADIER_SESSION", &spec.dir)
        .env("BRIGADIER_MOD_DATA", &m.root)
        .env("BRIGADIER_MOD_OUT", &out_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            return Some(refuse(&format!(
                "Couldn't start integration `{}`: {e}",
                m.manifest.name
            )));
        }
    };
    let mut stdout = child.stdout.take();
    let mut stderr = child.stderr.take();
    let read_out = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(r) = stdout.take() {
            let _ = r.take(1 << 20).read_to_end(&mut buf);
        }
        buf
    });
    let read_err = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(r) = stderr.take() {
            let _ = r.take(256 << 10).read_to_end(&mut buf);
        }
        buf
    });
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Ok(None) if !here() => {
                let _ = child.kill();
                let _ = child.wait();
                break Err("cancelled".to_string());
            }
            Ok(None) if started.elapsed() >= TIMEOUT => {
                let _ = child.kill();
                let _ = child.wait();
                break Err(format!(
                    "`brigadier {verb}` timed out after {} s.",
                    TIMEOUT.as_secs()
                ));
            }
            Ok(None) => thread::sleep(Duration::from_millis(50)),
            Err(e) => break Err(e.to_string()),
        }
    };
    let out_bytes = read_out.join().unwrap_or_default();
    let err_bytes = read_err.join().unwrap_or_default();
    match status {
        Err(why) => Some(refuse(&why)),
        Ok(st) => {
            let mut combined = String::from_utf8_lossy(&out_bytes).into_owned();
            let err_str = String::from_utf8_lossy(&err_bytes);
            if !err_str.trim().is_empty() {
                if !combined.is_empty() && !combined.ends_with('\n') {
                    combined.push('\n');
                }
                combined.push_str(err_str.trim_end());
            }
            let code = st.code().unwrap_or(1);
            Some(json!({
                "ok": st.success(),
                "exit": code,
                "text": cap(&combined),
            }))
        }
    }
}

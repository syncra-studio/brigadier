//! `brigadier`: the one way in for every drill. Each command prints one JSON line.
//!
//! The daemon says who is calling [D3030]: the app or a drill runs its command here, as it always
//! has; a session's agent gets only the agent commands, answered by the daemon; anyone it can't
//! tell is refused.

mod hook;
#[cfg(not(windows))]
mod passkey_device;
mod reach;

use brigadier_frames::procs;
use reach::{cut, reach};
use serde_json::{Value, json};
use std::fmt::Display;
use std::io::Write;
use std::path::Path;
use std::time::Duration;
use std::{env, process};

fn main() {
    // Fast path when Cargo invokes `brigadier` as `RUSTC_WRAPPER`: branch out before anything loads.
    brigadier_core::agent::budget::wrap();
    // The git it runs itself takes Windows' long paths too; no thread runs yet.
    #[cfg(windows)]
    brigadier_frames::win::private_handles();
    #[cfg(windows)]
    for (key, value) in brigadier_core::adapters::setup::long_paths() {
        unsafe { env::set_var(key, value) };
    }
    let args: Vec<String> = env::args().skip(1).collect();
    let data = brigadier_core::data_dir();
    // Installers run this before removing binaries; an agent cannot invoke app cleanup.
    if args == ["uninstall-cleanup"] {
        let done = if procs::hosts_above(process::id() as i32).is_some_and(|h| h.is_empty()) {
            brigadier_core::adapters::all()
                .iter()
                .try_for_each(|a| a.uninstall(&data))
        } else {
            Err(std::io::Error::other(
                "An agent cannot uninstall Brigadier's files.",
            ))
        };
        if let Err(e) = done {
            complain(e);
            process::exit(1);
        }
        print(json!({"ok": true}));
        return;
    }
    // An agent's helper process (an adapter's channel to its CLI's server), not a command. Only a
    // session's host starts it, as its own child: an agent's `brigadier helper` is a call.
    if args.first().is_some_and(|a| a == "helper") && host_child() {
        let helper = brigadier_core::adapters::get(args.get(1).map_or("", String::as_str));
        let done = helper.map_or(Err("unknown agent".into()), |a| a.helper(&args[2..]));
        if let Err(e) = done {
            complain(e);
            process::exit(1);
        }
        return;
    }
    if args.first().is_some_and(|a| a == "tool-server") {
        if let Err(e) = brigadier::tool_server::run(&args[1..]) {
            complain(e);
            process::exit(1);
        }
        return;
    }
    let args = brigadier::relay::mockup_paths(args);
    if args.first().is_some_and(|a| a == "hook") && hook::run(&args[1..]) {
        return;
    }
    let args = brigadier::sim::resolve_paths(typed(args));
    let mut out = match agent_call(&data, &args) {
        // Only Electron's main process asks this; an agent's call goes to the daemon, which has no such command.
        #[cfg(not(windows))]
        None if args
            .iter()
            .map(String::as_str)
            .eq(["browser", "-", "passkey-device"]) =>
        {
            passkey_device::run()
        }
        None => {
            brigadier::ALONE.store(true, std::sync::atomic::Ordering::Relaxed);
            brigadier::run(&data, &args)
                .unwrap_or_else(|e| json!({"ok": false, "error": e.to_string()}))
        }
        Some(mut reply) => {
            reply.as_object_mut().map(|o| o.remove("re"));
            brigadier::browser::kept_pdf(&mut reply);
            // An agent's thread never shows a full address [D135].
            brigadier::mask_json(&data, &mut reply);
            match reply["text"].as_str() {
                Some(text) => print(text.trim_end()),
                None if reply["ok"] == false => {
                    complain(reply["error"].as_str().unwrap_or("refused"))
                }
                None => print(&reply),
            }
            // `check` exits with its command's code.
            let code = reply["exit"].as_i64().map(|c| c as i32);
            process::exit(code.unwrap_or(if reply["ok"] == true { 0 } else { 1 }));
        }
    };
    if !out.is_null() {
        brigadier::mask_json(&data, &mut out);
        print(&out);
    }
    // Work still finishing after its answer: an added project's trust entries, a probe's child.
    brigadier_core::finish();
    process::exit(if out["ok"] == false { 1 } else { 0 });
}

/// Prints a command's answer; one that can't be written (a full disk) is a failure.
fn print(text: impl Display) {
    if let Err(e) = brigadier::heard(writeln!(std::io::stdout(), "{text}")) {
        complain(format!("The answer couldn't be written: {e}"));
        process::exit(1);
    }
}

/// `eprintln!`, but for its panic where nobody reads what a command says went wrong.
fn complain(text: impl Display) {
    let _ = writeln!(std::io::stderr(), "{text}");
}

/// The data folder this session's in.
fn session_data() -> std::path::PathBuf {
    let session = env::var_os(brigadier_core::agent::SESSION).map(std::path::PathBuf::from);
    (session.as_deref().and_then(|d| d.parent()?.parent()))
        .map_or_else(brigadier_core::data_dir, Path::to_path_buf)
}

/// `computer type` takes its text on stdin, never on the command line, where others could read it [D902].
/// A stdin left open with nothing on it gives up after 5 s [D2026].
fn typed(mut args: Vec<String>) -> Vec<String> {
    use std::io::{IsTerminal, Read};
    // A `run` with a type step takes it the same way.
    let typing = args.first().is_some_and(|a| a == "computer")
        && match args.get(1).map(String::as_str) {
            Some("type") => true,
            // Only a type step that gives no text of its own: `type 4`, not `type 4 "hi"`.
            Some("run") => args[2..].iter().any(|s| {
                let w = brigadier::computer::step_words(s);
                w.first().is_some_and(|v| v == "type")
                    && w.iter().filter(|a| !a.starts_with("--")).count() < 3
            }),
            _ => false,
        };
    if !typing {
        return args;
    }
    // Text named on the command line is dropped: `type` then asks for it on stdin.
    if let Some(i) = args.iter().position(|a| a == "--stdin") {
        args.drain(i..(i + 2).min(args.len()));
    }
    if std::io::stdin().is_terminal() {
        return args;
    }
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut text = String::new();
        let read = std::io::stdin().take(64 << 10).read_to_string(&mut text);
        let _ = tx.send(read.map(|_| text));
    });
    if let Ok(Ok(text)) = rx.recv_timeout(Duration::from_secs(5)) {
        // `echo` ends its text with a newline the agent didn't mean to type, PowerShell's with
        // `\r\n`; --submit presses Return.
        let text = text.strip_suffix('\n').unwrap_or(&text);
        let text = text.strip_suffix('\r').unwrap_or(text).to_string();
        args.extend(["--stdin".into(), text]);
    }
    args
}

fn host_child() -> bool {
    let parent = procs::info(process::id() as i32).map_or(0, |p| p.ppid);
    // Under no host at all it is no agent's: the daemon's message writer and test prompt [D617].
    procs::hosts_above(process::id() as i32)
        .is_some_and(|h| h.first().is_none_or(|h| h.0 == parent))
}

/// None for the app's and drills' own run here; else the daemon's answer for an agent, or a refusal.
fn agent_call(data: &Path, args: &[String]) -> Option<Value> {
    // Runs here, in the caller's shell and at its level: never the daemon's to run [D3023].
    if args.first().is_some_and(|a| a == "preview") {
        return Some(brigadier::preview::run(&args[1..]));
    }
    // So are the rule files: its own folder and its own CLI homes, an added account's included [D58].
    if args.first().is_some_and(|a| a == "instructions") {
        return Some(brigadier::relay::instructions::run(&args[1..]));
    }
    let (mut conn, who) = match reach(data) {
        Ok(asked) => asked,
        Err(refused) => return refused,
    };
    // A sign-in lives in the daemon, past this process [wave4 D2030].
    let signing = matches!(
        args.get(1).map(String::as_str),
        Some("signin" | "wait" | "cancel" | "signout")
    );
    // So does computer use's helper connection [D913].
    // So do computer use's, the browser's, simulators' and mockup offers' cards: answered elsewhere, they'd go
    // without a decision.
    // Computer use's switch too: Off lands under the daemon's start guard and ends its helper.
    // Voice's download and loaded model too [D151], and Settings › Simulators' installs.
    let sim_setup = args.first().is_some_and(|a| a == "sim")
        && match args.get(1).map(String::as_str) {
            Some("status" | "download" | "licence" | "remove" | "codec") => true,
            Some("install") => matches!(
                args.get(2).map(String::as_str),
                Some("android" | "jdk" | "ios" | "openh264")
            ),
            _ => false,
        };
    let held = sim_setup
        || args
            .first()
            .is_some_and(|a| a == "computer" || a == "voice" || a == "mods" || a == "offer")
        || args.first().is_some_and(|a| a == "settings")
            && args
                .get(1)
                .is_some_and(|k| k == brigadier::computer::SETTING)
        || args.first().is_some_and(|a| a == "answer")
            && (args.get(2)).is_some_and(|r| {
                ["computer-", "browser-", "simulator-"]
                    .iter()
                    .any(|p| r.starts_with(p))
            });
    // And remote access's state: offers, devices and the gateway [beat-competitors D62].
    let remote = args.first().is_some_and(|a| a == "remote");
    // The vault's key sits in the Keychain item only the daemon may open (secrets/mac.rs).
    let vault = args.first().is_some_and(|a| a == "browser")
        && args
            .get(2)
            .is_some_and(|a| a == "credentials" || a == "imports");
    if who["app"] == true
        && (held || remote || vault || args.first().is_some_and(|a| a == "plugins") && signing)
    {
        let _ = conn.set_timeout(Some(Duration::from_secs(660)));
        let reply = conn.call(&json!({"id": 2, "op": "run", "args": args}));
        return Some(reply.unwrap_or_else(
            |e| json!({"ok": false, "error": format!("Brigadier stopped answering: {e}")}),
        ));
    }
    if who["app"] == true {
        return None;
    }
    if who["agent"].is_null() {
        return Some(who);
    }
    // A wait's own timeout ends it first; this only bounds a daemon that stopped answering.
    let _ = conn.set_timeout(Some(Duration::from_secs(660)));
    // Runs here, at the caller's level; the daemon holds its snapshot and results [D45].
    if args.first().is_some_and(|a| a == "check") {
        let mut held = Some(conn);
        let mut ask = |args: Vec<String>| {
            // Cut by a restart while its command ran: the next daemon is asked.
            if held.is_none() {
                held = reach(data).ok().map(|(c, _)| c);
            }
            let conn = held.as_mut().ok_or(std::io::ErrorKind::NotConnected)?;
            let _ = conn.set_timeout(Some(Duration::from_secs(660)));
            let reply = conn.call(&json!({"id": 2, "op": "agent", "args": args}));
            held.take_if(|_| reply.is_err());
            reply
        };
        return Some(brigadier::check::run(args, &mut ask));
    }
    let ask = json!({"id": 2, "op": "agent", "args": args});
    let mut reply = conn.call(&ask);
    let word = |i: usize| args.get(i).map(String::as_str);
    // Commands that only read are asked again of the daemon that comes back.
    let reads = match word(0) {
        Some("sessions" | "read" | "wait" | "search" | "context" | "models" | "help") => true,
        Some("notes") => word(1) != Some("add"),
        Some("skill") => word(1) != Some("run"),
        _ => false,
    };
    if reads
        && reply.as_ref().is_err_and(cut)
        && let Ok((mut conn, _)) = reach(data)
    {
        let _ = conn.set_timeout(Some(Duration::from_secs(660)));
        reply = conn.call(&ask);
    }
    Some(reply.unwrap_or_else(|e| match word(0) {
        // Its record may be written: the daemon delivers it once when it's back [D2034].
        Some("send") => {
            let to = word(1).unwrap_or("it");
            json!({"ok": false, "error": format!("Brigadier stopped while sending. Your message may already be on its way. Check with `brigadier read {to}` before sending it again.")})
        }
        _ if !reads && cut(&e) => {
            json!({"ok": false, "error": "Brigadier restarted while this ran, so it may be done already. Look before running it again."})
        }
        _ => json!({"ok": false, "error": format!("Brigadier stopped answering: {e}")}),
    }))
}

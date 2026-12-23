//! `brigadier`: the one way in for every drill. Each command prints one JSON line.
//!
//! The daemon says who is calling [D3030]: the app or a drill runs its command here, as it always
//! has; a session's agent gets only the agent commands, answered by the daemon; anyone it can't
//! tell is refused.

#[cfg(not(windows))]
mod passkey_device;

use brigadier_frames::{procs, wire};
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
    let args = brigadier::relay::mockup_paths(args);
    // Claude's edit hook keeps a folder chat's edits out of the repos' own checkouts [D494].
    let hook = args
        .get(1)
        .filter(|_| args.first().is_some_and(|a| a == "hook"));
    // Every tool call's hook on an agent that can veto it: refused while a summary turn runs [D92].
    if hook.is_some_and(|h| h == "tool") {
        let _ = std::io::copy(&mut std::io::stdin(), &mut std::io::sink());
        let dir = env::var_os(brigadier_core::agent::SESSION).map(std::path::PathBuf::from);
        if let Some(why) = brigadier_core::summary::tool_hook(dir.as_deref()) {
            eprintln!("{why}");
            process::exit(2);
        }
        return;
    }
    // The computer-use guards: every agent's shell hook, and Claude's shell prefix, which sees each
    // command as it runs, a hook's rewrite included [D28, D929]; the hook also refuses an agent CLI
    // and a device's screen driven past `brigadier sim`.
    if hook.is_some_and(|h| h == "drive") {
        let input: serde_json::Value =
            serde_json::from_reader(std::io::stdin()).unwrap_or_default();
        // Claude's and OpenCode's command is a line; Codex's shell call an argv, its exec a `cmd`.
        let given = &input["tool_input"];
        let command = match (&given["command"], &given["cmd"]) {
            // Each word quoted, so `bash -lc <script>` keeps its script whole.
            (serde_json::Value::Array(argv), _) => (argv.iter().filter_map(|a| a.as_str()))
                .map(|a| format!("'{}'", a.replace('\'', r"'\''")))
                .collect::<Vec<_>>()
                .join(" "),
            (c, cmd) => c.as_str().or(cmd.as_str()).unwrap_or_default().to_string(),
        };
        if brigadier_core::adapters::claude::hooks::drives(&command) {
            eprintln!("{}", brigadier_core::adapters::claude::hooks::DRIVE);
            process::exit(2);
        }
        // A page opened in another browser while agents browse in Brigadier's (Settings › Browser).
        if let Some(why) = brigadier_core::adapters::guard::browser::opens(&command) {
            eprintln!("{why}");
            process::exit(2);
        }
        // Another agent's CLI, started by the agent itself [D175].
        if let Some(cli) = brigadier_core::adapters::guard::starts_agent(&command) {
            eprintln!("{}", brigadier_core::adapters::guard::refusal(&cli));
            process::exit(2);
        }
        // A device opened, booted or driven past `brigadier sim`, by the shell unless the user
        // asked, or by an MCP tool.
        let session = env::var_os(brigadier_core::agent::SESSION).map(std::path::PathBuf::from);
        let tool = input["tool_name"].as_str().unwrap_or_default();
        if let Some(why) =
            brigadier_core::adapters::guard::device::refused(&command, session.as_deref())
                .or_else(|| {
                    brigadier_core::adapters::guard::device::mcp(
                        tool,
                        brigadier_core::adapters::guard::device::SHELL,
                    )
                })
                .filter(|_| sims_on())
        {
            eprintln!("{why}");
            process::exit(2);
        }
        // A kill by name is refused; a raw step a `brigadier` command covers runs with a hint
        // (archived-bench D39), which Claude and Codex add to the agent's context.
        // A worker's destructive git, or change to a worktree not its own, in any agent.
        let cwd = (input["cwd"].as_str().map(std::path::PathBuf::from)).or(env::current_dir().ok());
        if let Some(why) = brigadier_core::adapters::guard::steer::kills(&command).or_else(|| {
            brigadier_core::adapters::guard::worker::refused(
                &input,
                &command,
                session.as_deref(),
                cwd.as_deref(),
            )
        }) {
            brigadier_core::adapters::claude::hooks::refuse(&input, &why);
        }
        // A build waits while the worktree's build output copies in [D56].
        // Its folder first: one sharing another session's worktree waits on that one's copy.
        let wait = |d: std::path::PathBuf| {
            brigadier_core::worktree_setup::copied(&d, std::time::Duration::from_secs(540))
        };
        let waited = brigadier_core::adapters::guard::steer::builds(&command)
            && (env::current_dir().is_ok_and(wait)
                || env::var_os(brigadier_core::agent::SESSION).is_some_and(|d| wait(d.into())));
        let copied = waited.then_some(brigadier_core::worktree_setup::COPYING.to_string());
        // A line of agent commands, chained or piped to a filter, runs as one alone does: each
        // agent's own part (archived-bench D68).
        let own = args
            .get(2)
            .and_then(|a| brigadier_core::adapters::drive(a, &input));
        if let Some(hook) = own {
            println!("{}", json!({ "hookSpecificOutput": hook }));
        } else if let Some(hint) = brigadier_core::adapters::guard::steer::hint(&command).or(copied)
        {
            let hint = match brigadier_core::adapters::guard::steer::is_sim(&hint) {
                true => brigadier::sim::external_hint(hint),
                false => hint,
            };
            let hook = json!({"hookEventName": "PreToolUse", "additionalContext": hint});
            println!("{}", json!({ "hookSpecificOutput": hook }));
        }
        return;
    }
    #[cfg(unix)]
    if hook.is_some_and(|h| h == "shell") {
        shell(args.get(2).map_or("", String::as_str));
    }
    // Claude's step ended: what waits in the strip goes in at its next one [D34, D49].
    if hook.is_some_and(|h| h == "step") {
        // A subagent's step names it: nothing goes in at one.
        let input: Value = serde_json::from_reader(std::io::stdin()).unwrap_or_default();
        let dir = env::var_os(brigadier_core::agent::SESSION);
        if let Some(dir) = dir.filter(|_| !input["agent_id"].is_string()) {
            let _ = brigadier::queue::step(std::path::Path::new(&dir));
        }
        return;
    }
    // A compaction ended: the note's parts it may have dropped go back in [session-design-research D101].
    if hook.is_some_and(|h| h == "recall") {
        let _ = std::io::copy(&mut std::io::stdin(), &mut std::io::sink());
        let dir = env::var_os(brigadier_core::agent::SESSION).map(std::path::PathBuf::from);
        let at = dir
            .as_deref()
            .and_then(|d| Some((d.parent()?.parent()?, d.file_name()?.to_str()?)));
        let text = at.and_then(|(data, id)| {
            let spec = brigadier_core::load(data, id).ok()?;
            let f = brigadier_core::fold(&spec.dir, true).ok()?.fold;
            brigadier_core::handoff::recall(&spec, &f).ok()
        });
        if let Some(text) = text {
            let hook = json!({"hookEventName": "SessionStart", "additionalContext": text});
            println!("{}", json!({ "hookSpecificOutput": hook }));
        }
        return;
    }
    if hook.is_some_and(|h| h == "edit") {
        let input = serde_json::from_reader(std::io::stdin()).unwrap_or_default();
        let dir = env::var_os(brigadier_core::agent::SESSION).map(std::path::PathBuf::from);
        if let Some(out) = dir.and_then(|d| brigadier_core::folder::edit_hook(&input, &d)) {
            print(out);
        }
        return;
    }
    let args = brigadier::a2ui_input(brigadier::sim::resolve_paths(typed(args)));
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

/// Whether Simulators is on for this session's data: off, raw simctl and adb stay the agent's.
fn sims_on() -> bool {
    let session = env::var_os(brigadier_core::agent::SESSION).map(std::path::PathBuf::from);
    let data = (session.as_deref().and_then(|d| d.parent()?.parent()))
        .map_or_else(brigadier_core::data_dir, Path::to_path_buf);
    brigadier::mods::simulators_on(&data)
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
    let ask = || -> std::io::Result<(wire::Conn, Value)> {
        let mut conn = wire::connect_daemon(&data.join("daemon.sock"), Duration::from_secs(5))?;
        let who = conn.call(&json!({"id": 1, "op": "who"}))?;
        Ok((conn, who))
    };
    use std::io::ErrorKind::{ConnectionRefused, NotFound, PermissionDenied};
    let (mut conn, who) = match ask() {
        Ok(asked) => asked,
        // Only a daemon that isn't there at all lets this run here: one that refuses or doesn't
        // answer holds the state, and a run here would read and change another.
        Err(e) if matches!(e.kind(), NotFound | ConnectionRefused | PermissionDenied) => {
            return no_daemon(data, e.kind() == PermissionDenied);
        }
        Err(e) => {
            return Some(
                json!({"ok": false, "error": format!("Brigadier is running but this shell can't reach it: {e}")}),
            );
        }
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
            .is_some_and(|a| a == "computer" || a == "voice" || a == "mods")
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
        let mut n = 1;
        let mut ask = |args: Vec<String>| {
            n += 1;
            conn.call(&json!({"id": n, "op": "agent", "args": args}))
        };
        return Some(brigadier::check::run(args, &mut ask));
    }
    let reply = conn.call(&json!({"id": 2, "op": "agent", "args": args}));
    Some(reply.unwrap_or_else(|e| match args.first().map(String::as_str) {
        // Its record may be written: the daemon delivers it once when it's back [D2034].
        Some("send") => {
            let to = args.get(1).map_or("it", String::as_str);
            json!({"ok": false, "error": format!("Brigadier stopped while sending. Your message may already be on its way. Check with `brigadier read {to}` before sending it again.")})
        }
        _ => json!({"ok": false, "error": format!("Brigadier stopped answering: {e}")}),
    }))
}

/// With no daemon to ask, only a caller the kernel shows outside every session of this data
/// folder runs here; a session's agent, or a walk that can't finish, is refused. Paths only: no
/// session file is read. A sandbox that blocks the socket (Codex's) is named, so the agent asks
/// to run it outside, and that one approval covers every `brigadier` call [D2026].
fn no_daemon(data: &Path, blocked: bool) -> Option<Value> {
    if blocked {
        return Some(
            json!({"ok": false, "error": "Your shell's sandbox blocks Brigadier's socket. Run this `brigadier` command outside the sandbox (ask for that if you must); one approval covers every `brigadier` command."}),
        );
    }
    let sessions = data.join("sessions");
    let ours = |dir: &str| Path::new(dir).parent().is_some_and(|p| p == sessions);
    let marked = env::var(brigadier_core::agent::SESSION).is_ok_and(|m| ours(&m));
    match procs::hosts_above(process::id() as i32) {
        Some(hosts) if !marked && !hosts.iter().any(|h| ours(&h.2)) => None,
        _ => Some(
            json!({"ok": false, "error": "Brigadier isn't running, so `brigadier` can't answer now."}),
        ),
    }
}

/// Claude's shell prefix [D28] checks device commands on macOS and Linux, and Mac app commands on
/// macOS. It refuses with exit 1; any other command runs as Claude runs it, a hook under `/bin/sh` and a
/// Bash call under its own shell: `CLAUDE_CODE_SHELL`, else `$SHELL`, as bash or zsh, else the
/// first zsh, then bash (code.claude.com/docs/en/env-vars).
/// shortcut: a hook is told by `CLAUDE_PROJECT_DIR`, which Claude Code 2.1.336 sets for hooks and
/// not Bash calls (their env is Brigadier's own list); recheck if a Bash call runs under /bin/sh.
#[cfg(unix)]
fn shell(command: &str) -> ! {
    use std::os::unix::process::CommandExt;
    if cfg!(target_os = "macos") && brigadier_core::adapters::claude::hooks::drives(command) {
        eprintln!("{}", brigadier_core::adapters::claude::hooks::DRIVE);
        process::exit(1);
    }
    let hook = env::var_os("CLAUDE_PROJECT_DIR").is_some();
    // The Bash tool's command as it runs, a user hook's rewrite included; a hook's own command is the user's [D175].
    if let Some(cli) = (cfg!(target_os = "macos") && !hook)
        .then(|| brigadier_core::adapters::guard::starts_agent(command))
        .flatten()
    {
        eprintln!("{}", brigadier_core::adapters::guard::refusal(&cli));
        process::exit(1);
    }
    let session = env::var_os(brigadier_core::agent::SESSION).map(std::path::PathBuf::from);
    if let Some(why) = (!hook)
        .then(|| brigadier_core::adapters::guard::device::refused(command, session.as_deref()))
        .flatten()
        .filter(|_| sims_on())
        .or_else(|| (!hook).then(|| brigadier_core::adapters::guard::steer::kills(command))?)
        .or_else(|| (!hook).then(|| brigadier_core::adapters::guard::browser::opens(command))?)
        .or_else(|| {
            let (none, cwd) = (serde_json::Value::Null, env::current_dir().ok());
            let refused = brigadier_core::adapters::guard::worker::refused;
            (!hook).then(|| refused(&none, command, session.as_deref(), cwd.as_deref()))?
        })
    {
        eprintln!("{why}");
        process::exit(1);
    }
    let named = |v: &str| {
        let s = env::var(v).ok()?;
        let name = Path::new(&s).file_name()?.to_str()?;
        (name == "bash" || name == "zsh").then_some(s)
    };
    let shells = match hook {
        true => vec!["/bin/sh".to_string()],
        false => named("CLAUDE_CODE_SHELL")
            .or_else(|| named("SHELL"))
            .into_iter()
            .chain(["zsh".into(), "bash".into()])
            .collect(),
    };
    for sh in shells {
        let e = process::Command::new(sh).arg("-c").arg(command).exec();
        if e.kind() != std::io::ErrorKind::NotFound {
            complain(e);
            break;
        }
    }
    process::exit(126)
}

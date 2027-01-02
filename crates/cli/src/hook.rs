//! `brigadier hook <event>`: what each agent's CLI runs around its tool calls, its commands and its
//! turns. One set of guards for all of them; each CLI's own answer format stays in its own part.

use super::{print, session_data};
use brigadier_core::adapters::{self, claude::hooks, guard, guard::steer};
use brigadier_core::{folder, worktree_setup};
use serde_json::{Value, json};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;
use std::{env, io};

/// Runs `args`' hook; false for one it doesn't know.
pub fn run(args: &[String]) -> bool {
    let second = args.get(1).map_or("", String::as_str);
    match args.first().map_or("", String::as_str) {
        // The summary turn's hook, which an agent launched before 0.2.0 may still run: it passes
        // every call, as a hook that fails would refuse it.
        "tool" => drain(),
        "drive" => drive(second),
        #[cfg(unix)]
        "shell" => shell(second),
        "step" => step(),
        // Claude's own on Windows, where no `cat` is sure to be there.
        "echo" => drop(io::copy(&mut io::stdin(), &mut io::stdout())),
        "edit" => edit(),
        "agy" => agy(second),
        _ => return false,
    }
    true
}

fn session() -> Option<PathBuf> {
    env::var_os(brigadier_core::agent::SESSION).map(PathBuf::from)
}

fn input() -> Value {
    serde_json::from_reader(io::stdin()).unwrap_or_default()
}

/// Reads its input to the end: a CLI reports a hook that leaves it unread as failed.
fn drain() {
    let _ = io::copy(&mut io::stdin(), &mut io::sink());
}

/// Why any guard refuses the call in `input` (`tool_name`, `tool_input`), whose shell line, if it
/// runs one, is `command`, in `cwd`; the same in every agent.
fn refused(input: &Value, command: &str, cwd: &Path) -> Option<String> {
    let (data, session) = (session_data(), session());
    let tool = input["tool_name"].as_str().unwrap_or_default();
    let shell = || guard::shell::refused(command, &data, session.as_deref());
    (!command.is_empty())
        .then(shell)
        .flatten()
        // A device opened, booted or driven past `brigadier sim` by an MCP tool.
        .or_else(|| device_tool(tool, &data))
        // A worker's destructive git, or change to a worktree not its own.
        .or_else(|| guard::worker::refused(input, command, session.as_deref(), Some(cwd)))
        // A folder chat's edit in a repo's own checkout [D494].
        .or_else(|| folder::edit_refused(&guard::worker::files(tool, input), cwd, &session?))
}

/// Why an MCP `tool` that runs a device itself is refused; the way through is the shell, where
/// `--asked` goes.
fn device_tool(tool: &str, data: &Path) -> Option<String> {
    let why = guard::device::mcp(tool).filter(|_| brigadier::mods::simulators_on(data))?;
    guard::asked::unless(&why, &[], guard::asked::TOOL, None)
}

/// What the agent hears of a command that runs: that its build waited while the worktree's build
/// output copied in [D56], and the `brigadier` command that covers it (archived-bench D39).
fn notes(command: &str, cwd: &Path) -> Option<String> {
    // Where it runs and its folder first: one sharing another session's worktree waits on that
    // one's copy.
    let at = [Some(cwd.to_path_buf()), env::current_dir().ok(), session()];
    let waited = steer::builds(command)
        && (at.iter().flatten()).any(|d| worktree_setup::copied(d, Duration::from_secs(540)));
    let hint =
        steer::hint(command).filter(|h| !steer::is_sim(h) || brigadier::sim::steers(command));
    let said: Vec<String> = (waited
        .then(|| worktree_setup::COPYING.to_string())
        .into_iter())
    .chain(hint)
    .collect();
    (!said.is_empty()).then(|| said.join("\n"))
}

/// Whether a tool edits files: its `command`, if any, is a patch's text, not a shell line.
fn edits(tool: &str) -> bool {
    let tools = [
        "apply_patch",
        "patch",
        "edit",
        "multiedit",
        "notebookedit",
        "write",
        "edit_file",
        "write_file",
    ];
    tools.contains(&tool.to_lowercase().as_str())
}

/// Why a subagent's own model, where its start names one, is refused: a rule of the user's bars it
/// for `agent` [D376].
fn barred(input: &Value, agent: &str, cwd: &Path) -> Option<String> {
    let tool = input["tool_name"].as_str()?;
    // `spawn_agent` may come with its namespace in front.
    let starts = matches!(tool, "subagent" | "task")
        || (tool.ends_with("spawn_agent") && !tool.starts_with("mcp__"));
    let model = input["tool_input"]["model"].as_str().filter(|_| starts)?;
    // A `#` starts the effort.
    let model = model.split('#').next().filter(|m| !m.is_empty())?;
    brigadier::routing::launch(
        &session_data(),
        &cwd.to_string_lossy(),
        agent,
        Some(model),
        None,
    )
    .err()
}

/// The guards before a tool call, on an agent whose hook refuses by exit 2.
fn drive(agent: &str) {
    let input = input();
    // Claude's and OpenCode's command is a line; Codex's shell call an argv, its exec a `cmd`.
    let given = &input["tool_input"];
    let command = match (&given["command"], &given["cmd"]) {
        _ if edits(input["tool_name"].as_str().unwrap_or_default()) => String::new(),
        // Each word quoted, so `bash -lc <script>` keeps its script whole.
        (Value::Array(argv), _) => (argv.iter().filter_map(|a| a.as_str()))
            .map(|a| format!("'{}'", a.replace('\'', r"'\''")))
            .collect::<Vec<_>>()
            .join(" "),
        (c, cmd) => c.as_str().or(cmd.as_str()).unwrap_or_default().to_string(),
    };
    let cwd = (input["cwd"].as_str().map(PathBuf::from))
        .or(env::current_dir().ok())
        .unwrap_or_default();
    let why = hooks::no_skill(&input, &session_data())
        .or_else(|| hooks::skill_off(&input, &session()?))
        .or_else(|| barred(&input, agent, &cwd))
        .or_else(|| refused(&input, &command, &cwd));
    if let Some(why) = why {
        hooks::refuse(&input, &why);
    }
    let notes = notes(&command, &cwd);
    // A line of agent commands, chained or piped to a filter, runs as one alone does: each
    // agent's own part (archived-bench D68).
    let mut hook = adapters::get(agent).and_then(|a| a.drive(&input));
    if let Some(notes) = notes {
        let hook = hook.get_or_insert_with(|| json!({"hookEventName": "PreToolUse"}));
        let own = hook["additionalContext"].as_str().map(|c| format!("{c}\n"));
        hook["additionalContext"] = (own.unwrap_or_default() + &notes).into();
    }
    if let Some(hook) = hook {
        println!("{}", json!({ "hookSpecificOutput": hook }));
    }
}

/// Claude's step ended: what waits in the strip goes in at its next one [D34, D49].
fn step() {
    // A subagent's step names it: nothing goes in at one.
    let input = input();
    if let Some(dir) = session().filter(|_| !input["agent_id"].is_string()) {
        let _ = brigadier::queue::step(&dir);
    }
}

/// Claude's edit hook keeps a folder chat's edits out of the repos' own checkouts [D494].
fn edit() {
    let input = input();
    if let Some(out) = session().and_then(|d| folder::edit_hook(&input, &d)) {
        print(out);
    }
}

/// Antigravity's `hooks.json` events. It reads strict protojson and lets a call through when a hook
/// fails, so this always exits 0 and prints no key it doesn't know.
fn agy(event: &str) {
    let (given, session) = (input(), session());
    if let Some(out) = adapters::agy::answer(event, given, session.as_deref(), &refused, &notes) {
        let _ = writeln!(io::stdout(), "{out}");
    }
}

/// Claude's shell prefix [D28]: the Bash tool's command as it runs, a user hook's rewrite included. It
/// refuses with exit 1; any other command runs as Claude runs it (`hooks::shells`).
#[cfg(unix)]
fn shell(command: &str) -> ! {
    use std::{os::unix::process::CommandExt, process};
    let (data, session) = (session_data(), session());
    let hook = hooks::is_hook();
    // A hook's own command is the user's [D175]: only driving their apps is refused.
    let why = match hook {
        true => guard::shell::apps(command, &data),
        false => guard::shell::refused(command, &data, session.as_deref()).or_else(|| {
            let cwd = env::current_dir().ok();
            guard::worker::refused(&Value::Null, command, session.as_deref(), cwd.as_deref())
        }),
    };
    if let Some(why) = why {
        eprintln!("{why}");
        process::exit(1);
    }
    for sh in hooks::shells(hook) {
        let e = process::Command::new(sh).arg("-c").arg(command).exec();
        if e.kind() != std::io::ErrorKind::NotFound {
            super::complain(e);
            break;
        }
    }
    process::exit(126)
}

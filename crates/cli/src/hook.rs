//! `brigadier hook <event>`: what each agent's CLI runs around its tool calls, its commands and its
//! turns. One set of guards for all of them; each CLI's own answer format stays in its own part.

use super::{print, session_data};
use brigadier_core::adapters::{self, claude::hooks, guard, guard::steer};
use brigadier_core::{data_of, folder, library, load, worktree_setup};
use serde_json::{Value, json};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;
use std::{env, fs, io, process};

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
        "recall" => recall(),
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
    let shell = || {
        // The user's apps driven in front of them [D28, D929]; a page opened in another browser
        // while agents browse in Brigadier's (Settings › Browser); another agent's CLI [D175].
        (hooks::drives(command).then(|| hooks::refusal(&data)))
            .or_else(|| guard::browser::opens(command))
            .or_else(|| guard::starts_agent(command).map(|cli| guard::refusal(&cli)))
            .or_else(|| {
                guard::device::refused(command, session.as_deref())
                    .filter(|_| brigadier::mods::simulators_on(&data))
            })
            .or_else(|| steer::kills(command))
            .or_else(|| steer::attribution(command))
    };
    (!command.is_empty())
        .then(shell)
        .flatten()
        // A device opened, booted or driven past `brigadier sim` by an MCP tool.
        .or_else(|| {
            guard::device::mcp(tool, guard::device::SHELL)
                .filter(|_| brigadier::mods::simulators_on(&data))
        })
        // A worker's destructive git, or change to a worktree not its own.
        .or_else(|| guard::worker::refused(input, command, session.as_deref(), Some(cwd)))
        // A folder chat's edit in a repo's own checkout [D494].
        .or_else(|| folder::edit_refused(&guard::worker::files(tool, input), cwd, &session?))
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
        .or_else(|| refused(&input, &command, &cwd));
    if let Some(why) = why {
        hooks::refuse(&input, &why);
    }
    // Before the agent's own part, which answers in the notes' place: a build waits either way.
    let notes = notes(&command, &cwd);
    // A line of agent commands, chained or piped to a filter, runs as one alone does: each
    // agent's own part (archived-bench D68).
    let hint = || Some(json!({"hookEventName": "PreToolUse", "additionalContext": notes?}));
    if let Some(hook) = adapters::get(agent)
        .and_then(|a| a.drive(&input))
        .or_else(hint)
    {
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

/// A compaction ended: the note's parts it may have dropped go back in [session-design-research D101].
fn recall() {
    drain();
    let dir = session();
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
}

/// Claude's edit hook keeps a folder chat's edits out of the repos' own checkouts [D494].
fn edit() {
    let input = input();
    if let Some(out) = session().and_then(|d| folder::edit_hook(&input, &d)) {
        print(out);
    }
}

/// What waits for Antigravity's next model call, in the session's folder: one JSON string a line.
const INJECT: &str = "antigravity-inject.jsonl";

/// Antigravity's `hooks.json` events. It reads strict protojson and lets a call through when a hook
/// fails, so this always exits 0 and prints no key it doesn't know.
fn agy(event: &str) {
    let out = match event {
        "PreToolUse" => Some(agy_tool(&input())),
        "PreInvocation" => {
            drain();
            session()
                .and_then(|d| injected(&d))
                .map(|text| json!({"injectSteps": [{"systemMessage": {"systemMessage": text}}]}))
        }
        _ => None,
    };
    if let Some(out) = out {
        let _ = writeln!(io::stdout(), "{out}");
    }
}

fn agy_tool(given: &Value) -> Value {
    let deny = |why: &str| json!({"decision": "deny", "reason": why});
    let dir = session();
    let (name, args) = (
        given["toolCall"]["name"].as_str().unwrap_or_default(),
        &given["toolCall"]["args"],
    );
    let mcp = name == "call_mcp_tool" || name.starts_with("mcp_");
    // The server's own tool, which `call_mcp_tool` names in its arguments.
    let tool = ["ToolName", "toolName", "tool_name", "name"]
        .iter()
        .find_map(|k| args[*k].as_str().filter(|_| name == "call_mcp_tool"))
        .unwrap_or(name);
    let first = |keys: &[&str]| keys.iter().find_map(|k| args[*k].as_str());
    let command = first(&adapters::agy::COMMAND)
        .filter(|_| name == "run_command")
        .unwrap_or_default();
    // A command's own folder, from the agent's.
    let cwd = Path::new(given["cwd"].as_str().unwrap_or("/"))
        .join(first(&adapters::agy::FOLDER).unwrap_or_default());
    // It starts a skill by opening its file.
    let off = session().and_then(|d| {
        let spec = load(d.parent()?.parent()?, d.file_name()?.to_str()?).ok()?;
        let hidden = library::hidden(&data_of(&spec), library::scope(&spec));
        hidden.opened(args)
    });
    if let Some(why) = off {
        return deny(&why);
    }
    let call = json!({"tool_name": tool, "tool_input": args});
    if let Some(why) = refused(&call, command, &cwd) {
        return deny(&why);
    }
    // It's given only the servers `brigadier mcp` can't reach; one the workspace's files or a plugin
    // add is left out.
    if mcp
        && !dir
            .as_deref()
            .is_some_and(|d| adapters::agy::given(d, name, args))
    {
        return deny(
            "Refused: MCP tools run through `brigadier mcp` here: `brigadier mcp list` names the servers, `brigadier mcp call <server> <tool> '<json>'` runs one.",
        );
    }
    if command.is_empty() {
        return json!({});
    }
    if let (Some(dir), Some(text)) = (&dir, notes(command, &cwd)) {
        let _ = inject(dir, &text);
    }
    if !guard::line::calls(command, true) {
        return json!({});
    }
    // Only `brigadier` commands: they reach the daemon outside the sandbox. Whether one asks is the
    // helper's to say, by the level the turn runs on (`antigravity/server/perm.rs`).
    json!({"overwrite": {"BypassSandbox": true}})
}

/// Leaves `text` for the agent's next model call.
fn inject(dir: &Path, text: &str) -> io::Result<()> {
    let line = serde_json::to_string(text)? + "\n";
    (fs::OpenOptions::new().create(true).append(true))
        .open(dir.join(INJECT))?
        .write_all(line.as_bytes())
}

/// What waits in session `dir`, taken whole: moved aside first, so each line goes in once.
fn injected(dir: &Path) -> Option<String> {
    let taken = dir.join(format!(".{INJECT}.{}.tmp", process::id()));
    fs::rename(dir.join(INJECT), &taken).ok()?;
    let text = fs::read_to_string(&taken).unwrap_or_default();
    let _ = fs::remove_file(&taken);
    let said: Vec<String> = (text.lines())
        .filter_map(|l| serde_json::from_str::<String>(l).ok())
        .filter(|l| !l.trim().is_empty())
        .collect();
    (!said.is_empty()).then(|| said.join("\n\n"))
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
    if cfg!(target_os = "macos") && hooks::drives(command) {
        eprintln!("{}", hooks::refusal(&session_data()));
        process::exit(1);
    }
    let hook = env::var_os("CLAUDE_PROJECT_DIR").is_some();
    // The Bash tool's command as it runs, a user hook's rewrite included; a hook's own command is the user's [D175].
    if let Some(cli) = (cfg!(target_os = "macos") && !hook)
        .then(|| guard::starts_agent(command))
        .flatten()
    {
        eprintln!("{}", guard::refusal(&cli));
        process::exit(1);
    }
    let session = session();
    if let Some(why) = (!hook)
        .then(|| guard::device::refused(command, session.as_deref()))
        .flatten()
        .filter(|_| brigadier::mods::simulators_on(&session_data()))
        .or_else(|| (!hook).then(|| steer::kills(command))?)
        .or_else(|| (!hook).then(|| steer::attribution(command))?)
        .or_else(|| (!hook).then(|| guard::browser::opens(command))?)
        .or_else(|| {
            let (none, cwd) = (serde_json::Value::Null, env::current_dir().ok());
            let refused = guard::worker::refused;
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
            super::complain(e);
            break;
        }
    }
    process::exit(126)
}

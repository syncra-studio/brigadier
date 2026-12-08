//! Steering onto `brigadier` [archived-bench D39]: a kill by process name is refused, as osascript
//! is, and a raw command that a `brigadier` command covers runs with a one-line hint naming it.

/// The refusal of a kill by name: `pkill`, `killall`, or a kill fed by `pgrep`.
/// shortcut: a pgrep-fed kill is told by its text (`$(pgrep`, a backtick, `xargs kill`); upgrade if one slips past.
pub fn kills(command: &str) -> Option<String> {
    let named = |f: &str, _| matches!(f, "pkill" | "killall").then(|| f.to_string());
    let fed = ["$(pgrep", "`pgrep"].iter().any(|w| command.contains(w))
        || (command.contains("pgrep") && command.contains("xargs kill"));
    let by = super::started(command, &named, 0, false).or(fed.then(|| "pgrep".into()))?;
    Some(format!(
        "Refused: `{by}` kills by name, which also hits the user's own apps and other sessions' processes. Stop a worker with `brigadier stop <id>`; run a server or test app as `brigadier preview <name> -- '<cmd>'` and end it with `--stop`; else kill the pid you saved as you started it (`<cmd> & echo $!`)."
    ))
}

const PREVIEW: &str = "Brigadier: a dev server or test app runs as `brigadier preview <name> -- '<cmd>'`: one per worktree, reused, its URL and log shown, ended with `--stop`.";
const CHECK: &str = "Brigadier: run final tests and builds as `brigadier check \"<cmd>\"`, so the result is recorded and reused, not run again.";
const SIM: &str = "Brigadier: `brigadier sim` boots, installs and launches on simulators and emulators where the user sees it; `brigadier help sim` says how.";
const READ: &str = "Brigadier: a session's words, results and state come from `brigadier read <id>` and `brigadier sessions`, not from its files.";
const WAIT: &str = "Brigadier: `brigadier wait [<id>]` waits until a session or worker stops working, with no sleep loop.";

/// The hint for a raw command a `brigadier` command covers; the command still runs.
pub fn hint(command: &str) -> Option<String> {
    // Another session's state files, not its worktree, which lives beside them.
    let state = [
        "results",
        "log",
        "fold.json",
        "workers",
        "session.json",
        "queue.json",
    ];
    let plain = command.replace("\\ ", " ");
    let mut at = plain
        .split("Application Support/Brigadier/sessions/")
        .skip(1);
    if at.any(|rest| {
        rest.split(['/', ' ', '"', '\''])
            .nth(1)
            .is_some_and(|s| state.contains(&s))
    }) {
        return Some(READ.into());
    }
    let looped = ["while ", "until "].iter().any(|w| command.contains(w));
    if looped && command.contains("sleep") && command.contains("brigadier ") {
        return Some(WAIT.into());
    }
    super::started(command, &program, 0, false)
}

fn program(file: &str, words: std::vec::IntoIter<String>) -> Option<String> {
    let words: Vec<String> = words.filter(|w| !w.starts_with('-')).collect();
    let w = |i: usize| words.get(i).map_or("", String::as_str);
    // `npm run dev`, `pnpm dev`, `pnpm --filter app build`: the script past `run`.
    let script = if w(0) == "run" { w(1) } else { w(0) };
    let hint = match file {
        // `npx vite`: the program it runs.
        "npx" | "bunx" => return program(w(0), words[1.min(words.len())..].to_vec().into_iter()),
        // A repo's own server script: `./serve.sh`, `scripts/dev.sh`.
        "dev.sh" | "serve.sh" | "server.sh" | "start.sh" => PREVIEW,
        "npm" | "pnpm" | "yarn" | "bun" => match script {
            "dev" | "start" | "preview" | "serve" => PREVIEW,
            "test" | "build" | "typecheck" | "lint" | "tsc" => CHECK,
            _ => return None,
        },
        "vite" if w(0) != "build" => PREVIEW,
        "next" if w(0) == "dev" => PREVIEW,
        "python" | "python3" if words.iter().any(|x| x == "http.server") => PREVIEW,
        "cargo" if matches!(w(0), "test" | "build" | "check" | "clippy" | "nextest") => CHECK,
        "tsc" | "xcodebuild" | "gradlew" => CHECK,
        "xcrun" if w(0) == "simctl" && matches!(w(1), "boot" | "install" | "launch") => SIM,
        "adb" if words.iter().any(|x| x == "install") => SIM,
        _ => return None,
    };
    Some(hint.into())
}

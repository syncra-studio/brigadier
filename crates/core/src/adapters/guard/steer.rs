//! Steering onto `brigadier` [archived-bench D39]: a kill by process name is refused, as osascript
//! is, and a raw command that a `brigadier` command covers runs with a one-line hint naming it.

/// The refusal of a kill by name: `pkill`, `killall`, or a kill fed by `pgrep`.
/// shortcut: a pgrep-fed kill is told by its text (`$(pgrep`, a backtick, `xargs kill`) beside a
/// `kill` program; upgrade if one slips past.
pub fn kills(command: &str) -> Option<String> {
    let named = |f: &str, _| matches!(f, "pkill" | "killall").then(|| f.to_string());
    let kill = |f: &str, _| (f == "kill").then(String::new);
    let fed = (["$(pgrep", "`pgrep"].iter().any(|w| command.contains(w))
        && super::started(command, &kill, 0, false).is_some())
        || (command.contains("pgrep") && command.contains("xargs kill"));
    let by = super::started(command, &named, 0, false).or(fed.then(|| "pgrep".into()))?;
    Some(format!(
        "Refused: `{by}` kills by name, which also hits the user's own apps and other sessions' processes. Stop a worker with `brigadier stop <id>`; run a server or test app as `brigadier preview <name> -- '<cmd>'` and end it with `--stop`; else kill the pid you saved as you started it (`<cmd> & echo $!`)."
    ))
}

const PREVIEW: &str = "Brigadier: a dev server or test app runs as `brigadier preview <name> -- '<cmd>'`: one per worktree, reused, its URL and log shown, ended with `--stop`.";
const CHECK: &str = "Brigadier: run final tests and builds as `brigadier check \"<cmd>\"`, so the result is recorded and reused, not run again.";
const SIM: &str = "Brigadier: prefer `brigadier sim` to boot, install and launch inside Brigadier's Devices panel unless the user asked for an outside simulator or emulator; `brigadier help sim` says how.";
const READ: &str = "Brigadier: a session's words, results and state come from `brigadier read <id>` and `brigadier sessions`, not from its files.";
const WAIT: &str = "Brigadier: `brigadier wait [<id>]` waits until a session or worker stops working, with no sleep loop.";

/// Whether `hint` is the external simulator/emulator steering hint.
pub fn is_sim(hint: &str) -> bool {
    hint == SIM
}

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

/// Whether a command builds, tests or serves the project, so reads its build output [D56].
pub fn builds(command: &str) -> bool {
    hint(command).is_some_and(|h| h == CHECK || h == PREVIEW)
}

fn program(file: &str, args: std::vec::IntoIter<String>) -> Option<String> {
    let raw: Vec<String> = args.collect();
    if file == "open" && opens_simulator(&raw) {
        return Some(SIM.into());
    }
    if matches!(file, "emulator" | "emulator.exe") && boots_emulator(&raw) {
        return Some(SIM.into());
    }
    // Simulator.app's or Device Hub.app's own binary, run by its path.
    if matches!(file, "Simulator" | "Device Hub") || steers_device(file, &raw) {
        return Some(SIM.into());
    }
    let info = |flags: &[&str]| raw.iter().any(|a| flags.contains(&a.as_str()));
    let mut words: Vec<String> = raw
        .iter()
        .filter(|w| !w.starts_with('-'))
        .cloned()
        .collect();
    let w = |i: usize| words.get(i).map_or("", String::as_str);
    // `npm run dev`, `pnpm dev`, `pnpm --filter app build`: the script past `run`, else the first
    // word naming one, past an option's value; never an install's or an exec's words.
    const SCRIPTS: [&str; 9] = [
        "dev",
        "start",
        "preview",
        "serve",
        "test",
        "build",
        "typecheck",
        "lint",
        "tsc",
    ];
    let verb = [
        "add", "install", "i", "remove", "exec", "dlx", "x", "create", "init",
    ];
    let script = match words.iter().position(|x| x == "run") {
        Some(at) => w(at + 1),
        None if verb.contains(&w(0)) => "",
        None => (words.iter().map(String::as_str))
            .find(|x| SCRIPTS.contains(x))
            .unwrap_or(""),
    };
    let hint = match file {
        // `npx vite`: the program it runs.
        "npx" | "bunx" => {
            let next = w(0).to_string();
            return program(&next, words.split_off(1.min(words.len())).into_iter());
        }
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
        "xcodebuild" if info(&["-version", "-showsdks", "-list"]) => return None,
        "gradlew" if info(&["tasks", "--version", "-v"]) => return None,
        "tsc" | "xcodebuild" | "gradlew" => CHECK,
        _ => return None,
    };
    Some(hint.into())
}

/// `open -a Simulator`, `-a "Device Hub"` (Xcode 27's), `-b com.apple.iphonesimulator`, or the app's path.
fn opens_simulator(args: &[String]) -> bool {
    // Its name, `.app` cut when `bare` is false; a bare `open Simulator` opens a file.
    let app = |v: &str, bare: bool| {
        let name = v.trim_end_matches('/').rsplit('/').next().unwrap_or(v);
        let name = name.to_ascii_lowercase();
        let name = match name.strip_suffix(".app") {
            Some(n) => n,
            None if bare => return false,
            None => &name,
        };
        matches!(name, "simulator" | "device hub")
    };
    args.windows(2).any(|p| {
        (p[0] == "-a" && app(&p[1], false))
            || (p[0] == "-b" && p[1].eq_ignore_ascii_case("com.apple.iphonesimulator"))
    }) || args
        .iter()
        .any(|a| a.strip_prefix("-a=").is_some_and(|v| app(v, false)) || app(a, true))
}

/// A raw `simctl` or `adb` step that `brigadier sim` covers: an emulator's or Simulator's, never a
/// phone's (`adb -d`, `-s <serial>`).
fn steers_device(file: &str, raw: &[String]) -> bool {
    let mut words = raw.iter().map(String::as_str);
    // The first word past options, skipping the values of `values`.
    let mut next = |values: &[&str]| {
        while let Some(w) = words.next() {
            if values.contains(&w) {
                words.next();
            } else if !w.starts_with('-') {
                return Some(w);
            }
        }
        None
    };
    match file.strip_suffix(".exe").unwrap_or(file) {
        "xcrun" | "simctl" => {
            // `xcrun -f simctl` only finds it.
            if file == "xcrun"
                && raw
                    .iter()
                    .any(|a| matches!(a.as_str(), "-f" | "--find" | "-find"))
            {
                return false;
            }
            let xcrun = ["--sdk", "-sdk", "--toolchain", "-toolchain"];
            if file == "xcrun" && next(&xcrun) != Some("simctl") {
                return false;
            }
            match next(&["--set", "--profiles"]) {
                Some("bootstatus") => raw.iter().any(|a| a == "-b"),
                Some(c) => matches!(
                    c,
                    "boot"
                        | "shutdown"
                        | "create"
                        | "delete"
                        | "erase"
                        | "install"
                        | "uninstall"
                        | "launch"
                        | "terminate"
                        | "openurl"
                        | "privacy"
                        | "push"
                        | "location"
                        | "status_bar"
                        | "pbcopy"
                        | "pbpaste"
                        | "addmedia"
                ),
                None => false,
            }
        }
        "adb" => {
            let mut iter = raw.iter().map(String::as_str);
            let command = loop {
                match iter.next() {
                    None | Some("-d") => return false,
                    Some("-s") if !iter.next().is_some_and(|s| s.starts_with("emulator-")) => {
                        return false;
                    }
                    Some("-t" | "-H" | "-P" | "-L") => {
                        iter.next();
                    }
                    Some(w) if w.starts_with('-') => {}
                    Some(w) => break w,
                }
            };
            match command {
                "install" | "install-multiple" | "uninstall" => true,
                "emu" => iter.find(|w| !w.starts_with('-')) == Some("kill"),
                _ => false,
            }
        }
        _ => false,
    }
}

fn boots_emulator(args: &[String]) -> bool {
    if args
        .iter()
        .any(|a| matches!(a.as_str(), "-list-avds" | "-help" | "-h" | "-version"))
    {
        return false;
    }
    args.iter()
        .any(|a| a == "-avd" || a.starts_with("-avd=") || a.starts_with('@'))
}

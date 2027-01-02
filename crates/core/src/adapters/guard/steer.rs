//! Steering onto `brigadier` [archived-bench D39]: a raw command that a `brigadier` command covers
//! runs with a one-line hint naming it.

/// The search tools' options that take a value, short and long, then those that give the pattern, so
/// every plain word is a folder. One whose value may be left out is not listed.
type Takes = (&'static str, &'static str, &'static [&'static str]);
const RG: Takes = (
    "efEmjgdtTABCMr",
    "regexp file pre pre-glob dfa-size-limit encoding engine max-count regex-size-limit \
     threads glob iglob ignore-file max-depth maxdepth max-filesize type type-not type-add \
     type-clear after-context before-context color colors context context-separator \
     field-context-separator field-match-separator hostname-bin hyperlink-format max-columns \
     path-separator replace sort sortr generate",
    &["e", "f", "regexp", "file", "files"],
);
const GREP: Takes = (
    "efmABCDd",
    "regexp file max-count after-context before-context binary-files devices directories \
     label exclude exclude-from exclude-dir include include-dir",
    &["e", "f", "regexp", "file"],
);
const FD: Takes = (
    "dteSEocjC",
    "max-depth maxdepth min-depth exact-depth type extension size exclude owner color threads \
     max-results changed-within changed-before ignore-file path-separator base-directory \
     search-path",
    &[],
);
const AG: Takes = ("gGmpW", "ignore ignore-dir depth", &["g"]);
const ACK: Takes = (
    "mABtT",
    "match type ignore-dir ignore-file output",
    &["f", "match"],
);

/// A search's options, each with its value or none, and its plain words.
pub(super) fn options(
    words: &[String],
    (short, long, _): Takes,
) -> (Vec<(String, String)>, Vec<String>) {
    let (mut named, mut plain) = (vec![], vec![]);
    let mut words = words.iter();
    while let Some(word) = words.next() {
        if word == "--" {
            plain.extend(words.by_ref().cloned());
        } else if let Some(name) = word.strip_prefix("--") {
            let (name, value) = match name.split_once('=') {
                Some((name, value)) => (name, value.to_string()),
                None if long.split(' ').any(|l| l == name) => {
                    (name, words.next().cloned().unwrap_or_default())
                }
                None => (name, String::new()),
            };
            named.push((name.to_string(), value));
        } else if let Some(letters) = word.strip_prefix('-').filter(|l| !l.is_empty()) {
            // Letters run together; the first that takes a value has the rest, or the next word.
            for (at, letter) in letters.char_indices() {
                let takes = short.contains(letter);
                let value = match &letters[at + letter.len_utf8()..] {
                    _ if !takes => String::new(),
                    "" => words.next().cloned().unwrap_or_default(),
                    rest => rest.to_string(),
                };
                named.push((letter.to_string(), value));
                if takes {
                    break;
                }
            }
        } else {
            plain.push(word.clone());
        }
    }
    (named, plain)
}

/// The hint for a search through the whole disk or home folder, which reads the user's private
/// folders, so the system asks them about each. Never a refusal: the user may ask for one.
fn root_search(command: &str) -> Option<String> {
    let home = std::env::home_dir().unwrap_or_default();
    let root = |w: &str| {
        let at = w.trim_end_matches('/');
        w.starts_with('/') && at.is_empty()
            || matches!(at, "~" | "$HOME" | "${HOME}")
            || !at.is_empty() && home == std::path::Path::new(at)
    };
    let found = |file: &str, words: std::vec::IntoIter<String>| {
        let words: Vec<String> = words.collect();
        let takes = match file {
            "rg" => RG,
            "grep" | "egrep" | "fgrep" => GREP,
            "fd" => FD,
            "ag" => AG,
            "ack" => ACK,
            "tree" => ("LPIo", "", &[][..]),
            "find" | "du" | "ls" => ("", "", &[][..]),
            _ => return None,
        };
        let (named, plain) = options(&words, takes);
        let has = |names: &[&str]| named.iter().any(|(n, _)| names.contains(&n.as_str()));
        // One level down reads no folder inside another.
        let shallow = match file {
            "find" => {
                (words.windows(2)).any(|w| w[0] == "-maxdepth" && matches!(&*w[1], "0" | "1"))
            }
            _ => named.iter().any(|(n, value)| {
                matches!(n.as_str(), "d" | "max-depth" | "maxdepth" | "L")
                    && matches!(value.as_str(), "0" | "1")
            }),
        };
        let at: Vec<String> = match file {
            // Its folders come before its expression.
            "find" if !shallow => (words.into_iter())
                .skip_while(|w| w.starts_with('-'))
                .take_while(|w| !w.starts_with(['-', '(', '!']))
                .collect(),
            "tree" if !shallow => plain,
            "du" => plain,
            "ls" if has(&["R", "recursive"]) => plain,
            "grep" | "egrep" | "fgrep"
                if !has(&["r", "R", "recursive", "dereference-recursive"]) =>
            {
                return None;
            }
            "rg" | "fd" | "ag" | "ack" | "grep" | "egrep" | "fgrep" if !shallow => {
                let pattern = usize::from(!has(takes.2));
                let folders = named.iter().filter(|(n, _)| n == "search-path");
                (folders.map(|(_, folder)| folder.clone()))
                    .chain(plain.into_iter().skip(pattern))
                    .collect()
            }
            _ => return None,
        };
        at.iter()
            .find(|w| root(w))
            .map(|w| format!("`{file}` through {w}"))
    };
    let what = super::started(&super::said(command), &found, 0, false)?;
    Some(format!(
        "Brigadier: {what} reads the user's private folders, and the system asks them about each. Search the project or a named folder, never from / or ~, unless the user asked for that."
    ))
}

const PREVIEW: &str = "Brigadier: a dev server or test app runs as `brigadier preview <name> -- '<cmd>'`: one per worktree, reused, its URL and log shown, ended with `--stop`.";
const CHECK: &str = "Brigadier: run final tests and builds as `brigadier check \"<cmd>\"`, so the result is recorded and reused, not run again.";
const SIM: &str = "Brigadier: devices are `brigadier sim`'s, shown in Brigadier's Simulators tab: never Apple's Simulator, Device Hub or the emulator's own window unless the user asked for it; `brigadier help sim` says how.";
const SIM_RUN: &str = "Brigadier: give it the device `brigadier sim boot` gave you (its UDID; on Android its `adb devices` serial), so the app lands there; `brigadier help sim` says how for each tool.";
const READ: &str = "Brigadier: a session's words, results and state come from `brigadier read <id>` and `brigadier sessions`, not from its files.";
const WAIT: &str = "Brigadier: `brigadier wait <id>` says if a session stopped working, or messages you when it does, with no sleep loop.";

/// Whether `hint` is the external simulator/emulator steering hint.
pub fn is_sim(hint: &str) -> bool {
    hint == SIM || hint == SIM_RUN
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
    super::started(command, &program, 0, false).or_else(|| root_search(command))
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
    if matches!(file, "Simulator" | "DeviceHub" | "DevicesTrampoline") || steers_device(file, &raw)
    {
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
        // A run on a device it picks itself, unless given one.
        "expo" if w(0).starts_with("run:") => SIM_RUN,
        "react-native" if matches!(w(0), "run-ios" | "run-android") => SIM_RUN,
        "flutter" if w(0) == "run" => SIM_RUN,
        "xcodebuild" if info(&["-version", "-showsdks", "-list"]) => return None,
        "gradlew" if info(&["tasks", "--version", "-v"]) => return None,
        "tsc" | "xcodebuild" | "gradlew" => CHECK,
        _ => return None,
    };
    Some(hint.into())
}

/// `open -a Simulator`, `-a DeviceHub` (Xcode 27's), `-b com.apple.iphonesimulator` or
/// `com.apple.dt.Devices`, or the app's path.
pub(super) fn opens_simulator(args: &[String]) -> bool {
    // A bare `open Simulator` opens a file: only a path ending `.app` is the app.
    let app = |v: &str, bare: bool| {
        (!bare
            || v.trim_end_matches('/')
                .to_ascii_lowercase()
                .ends_with(".app"))
            && super::device::outside_app(v)
    };
    let bundle = ["com.apple.iphonesimulator", "com.apple.dt.devices"];
    args.windows(2).any(|p| {
        (p[0] == "-a" && app(&p[1], false))
            || (p[0] == "-b" && bundle.contains(&p[1].to_ascii_lowercase().as_str()))
    }) || args.iter().any(|a| {
        a.strip_prefix("-a=").is_some_and(|v| app(v, false))
            || app(a, true)
            || a.starts_with("devices://")
    })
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

pub(super) fn boots_emulator(args: &[String]) -> bool {
    if args
        .iter()
        .any(|a| matches!(a.as_str(), "-list-avds" | "-help" | "-h" | "-version"))
    {
        return false;
    }
    args.iter()
        .any(|a| a == "-avd" || a.starts_with("-avd=") || a.starts_with('@'))
}

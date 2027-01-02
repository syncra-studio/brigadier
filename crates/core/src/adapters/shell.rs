//! Reading a shell command as a thread step, after the old app's rules [D48, D65].

use brigadier_frames::commands::{Part, basename, parts, unwrap_shell, words};

/// The shell tools a CLI's calls, permission rules and hooks, and a skill's rules, name: one shape of
/// input, a `command`. On Windows with no Git Bash, PowerShell is the only one.
pub const SHELL_TOOLS: [&str; 2] = ["Bash", "PowerShell"];

/// The step a shell command is and what it acts on, by what its programs do [D48, D65, D116]: its
/// first program that runs something (`cargo build > log`) runs, or that writes a file (`sed -i`,
/// `tee`, `echo x > f`, `mv`, `rm` …) edits it; with neither, one that reads, searches or lists
/// (`cd x && rg …`, `sed -n 1,80p a | head`) is that, by its first. A pipe's later programs only
/// filter; a plain GET of a public page is web. Shell wrappers and leading `cd … &&` go first.
pub fn shell_step(command: &str) -> (&'static str, String) {
    let command = unwrap_shell(command);
    // The thread's own `brigadier start|wait|queue|send|stop` is no row: its start, message or end has its own, as
    // in the old thread [D47, D3044]. One that goes on to work (`… && git merge x`) is that work's.
    let mut call = command.split_whitespace();
    if call
        .next()
        .is_some_and(|w| basename(w).trim_end_matches(".exe") == "brigadier")
        && call
            .next()
            .is_some_and(|sub| matches!(sub, "start" | "wait" | "queue" | "send" | "stop"))
        && !parts(&command).iter().skip(1).any(part_works)
    {
        return ("", String::new());
    }
    // A test or build anywhere in it runs, even after an edit (`sed -i … && cargo test`): its
    // result's Checks line reads run steps only.
    if crate::fold::runs::tests_or_builds(&command)
        && !command.split_whitespace().any(|w| w == "--help")
    {
        return ("run", command);
    }
    // The first program that runs or edits says what the line does; else the first that reads, searches or lists.
    let mut first = None;
    for part in parts(&command) {
        let words = part_words(&part);
        let step = match step_of(program_words(&words), part.piped) {
            Some(("run", _)) => return ("run", command),
            Some(("edit", file)) => Some(("edit", file)),
            _ if !part.writes.is_empty() => Some(("edit", part.writes.into_iter().next())),
            step => step,
        };
        match step {
            Some(("edit", file)) => {
                return (
                    "edit",
                    file.or_else(|| patched(&command)).unwrap_or(command),
                );
            }
            Some(step) => {
                first.get_or_insert(step);
            }
            None => {}
        }
    }
    match first {
        Some((step, what)) => (step, what.unwrap_or(command)),
        None => ("run", command),
    }
}

/// Whether a command does more than look or talk to a session: any of its programs runs or edits
/// something, but for git's own look-ups and the `brigadier` commands that only talk or note.
pub fn shell_works(command: &str) -> bool {
    crate::fold::runs::tests_or_builds(command) || parts(command).iter().any(part_works)
}

fn part_works(part: &Part) -> bool {
    let words = part_words(part);
    let words = program_words(&words);
    let acts = matches!(step_of(words, part.piped), Some(("run" | "edit", _)));
    !part.writes.is_empty() || acts && !looks(words)
}

fn looks(words: &[String]) -> bool {
    let mut rest = words.iter().skip(1).map(String::as_str);
    let sub = loop {
        match rest.next() {
            Some("-C" | "-c") => _ = rest.next(),
            Some(w) if w.starts_with('-') => {}
            sub => break sub.unwrap_or(""),
        }
    };
    match words.first().map(|w| program(w)) {
        Some("git") => matches!(
            sub,
            "status" | "diff" | "log" | "show" | "blame" | "rev-parse" | "rev-list" | "merge-base"
        ),
        // A worker it starts shows the turn by itself.
        Some("brigadier") => matches!(
            sub,
            "start"
                | "wait"
                | "queue"
                | "send"
                | "stop"
                | "instructions"
                | "context"
                | "keep"
                | "suggest"
        ),
        _ => false,
    }
}

/// A program's name, by any path to it.
fn program(word: &str) -> &str {
    basename(word).trim_end_matches(".exe")
}

/// A part's words. The backslashes of a Windows path to its program, unquoted, are no escapes.
fn part_words(part: &Part) -> Vec<String> {
    let text = part.text.trim_start();
    let (program, rest) = text.split_at(text.find(char::is_whitespace).unwrap_or(text.len()));
    match cfg!(windows) {
        true => words(&(program.replace('\\', "/") + rest)),
        false => words(text),
    }
}

/// A program's words without what only wraps it: `FOO=1`, `sudo`, `env`, `time`, `nohup`, `timeout 30`.
fn program_words(words: &[String]) -> &[String] {
    let mut at = 0;
    while let Some(w) = words.get(at) {
        let assigns = w.contains('=') && !w.starts_with(['-', '=']);
        match w.as_str() {
            "sudo" | "env" | "time" | "nohup" | "command" | "exec" | "nice" => at += 1,
            "timeout" => at += 2,
            _ if assigns => at += 1,
            _ => break,
        }
    }
    &words[at.min(words.len())..]
}

/// The file an `apply_patch` heredoc changes, from its first file line.
fn patched(command: &str) -> Option<String> {
    command.lines().find_map(|l| {
        ["*** Update File: ", "*** Add File: ", "*** Delete File: "]
            .iter()
            .find_map(|p| l.trim().strip_prefix(p))
            .map(String::from)
    })
}

/// One program's step and what it acts on (None: the whole command); None when it does nothing to
/// speak of (`cd`, `echo`) or, `piped`, only filters what came before.
fn step_of(words: &[String], piped: bool) -> Option<(&'static str, Option<String>)> {
    let program = program(words.first()?);
    let rest = || words.iter().skip(1).map(String::as_str);
    let args = || rest().filter(|w| !w.starts_with('-'));
    let path = rest()
        .rfind(|w| !w.starts_with('-') && !w.starts_with(|c: char| c.is_ascii_digit()))
        .map(String::from);
    let flagged =
        |f: char| rest().any(|w| w.starts_with('-') && !w.starts_with("--") && w.contains(f));
    if piped {
        return match program {
            "tee" => args().next().map(|f| ("edit", Some(f.to_string()))),
            _ => None,
        };
    }
    let sends = |w: &str| {
        let w = w.split('=').next().unwrap_or("");
        matches!(
            w,
            "-X" | "--request"
                | "-d"
                | "-F"
                | "-T"
                | "--upload-file"
                | "--post-data"
                | "--post-file"
                | "--method"
                | "--body-data"
                | "--body-file"
        ) || w.starts_with("--data")
            || w.starts_with("--form")
    };
    if matches!(program, "curl" | "wget") && !rest().any(sends) {
        let urls: Vec<&str> = rest()
            .filter(|w| w.starts_with("http://") || w.starts_with("https://"))
            .collect();
        if !urls.is_empty() && urls.iter().all(|u| public_host(u)) {
            return Some(("web", Some(urls[0].to_string())));
        }
    }
    let search = |args: &[String]| Some(("search", pattern(args).map(String::from)));
    let sub = words.get(1).map(String::as_str);
    // Asking a program what it is or does only reads: `x --help`, `x --version`, `git help log`, `man x` [D291].
    if program == "man"
        || sub == Some("help")
        || rest().any(|w| w == "--help")
        || rest().eq(["--version"])
    {
        return Some(("read", None));
    }
    Some(match program {
        // The thread's own look-ups only read: `brigadier models`, `brigadier read <id>` [D291].
        "brigadier"
            if matches!(
                sub,
                Some("now" | "models" | "sessions" | "read" | "notes" | "skill")
            ) =>
        {
            ("read", None)
        }
        "brigadier" if sub == Some("search") => return search(&words[2..]),
        "cd" | "pushd" | "popd" | "echo" | "printf" | "true" | "false" | "pwd" | "export"
        | "set" | "unset" | "source" | "." | ":" | "which" | "type" => return None,
        "sed" if flagged('i') || rest().any(|w| w.starts_with("--in-place")) => ("edit", path),
        "perl" if flagged('i') => ("edit", path),
        "tee" => ("edit", args().next().map(String::from)),
        "apply_patch" | "patch" | "mv" | "cp" | "rm" | "rmdir" | "mkdir" | "touch" | "ln"
        | "truncate" => ("edit", path),
        "git" if words.get(1).is_some_and(|w| w == "apply") => ("edit", None),
        "cat" | "head" | "tail" | "nl" | "less" | "more" | "bat" | "wc" | "sed" => match path {
            Some(p) => ("read", Some(p)),
            None => ("run", None),
        },
        "ls" | "tree" | "eza" | "exa" => ("list", path),
        "git" if words.get(1).is_some_and(|w| w == "ls-files") => ("list", None),
        "find" | "fd" => ("search", path),
        "rg" if rest().any(|w| w == "--files") => ("search", None),
        "rg" | "grep" | "egrep" | "fgrep" | "ag" | "ack" => return search(&words[1..]),
        "git" if words.get(1).is_some_and(|w| w == "grep") => return search(&words[2..]),
        _ => ("run", None),
    })
}

/// A search's pattern: its `-e` value, else its first word that is neither an option nor an
/// option's value.
fn pattern(args: &[String]) -> Option<&str> {
    let mut args = args.iter().map(String::as_str);
    while let Some(w) = args.next() {
        match w {
            "-e" | "--regexp" => return args.next(),
            "-g" | "--glob" | "--iglob" | "-t" | "--type" | "-T" | "--type-not" | "-m"
            | "--max-count" | "-A" | "-B" | "-C" | "--after-context" | "--before-context"
            | "--context" | "-d" | "--max-depth" | "-f" | "--file" | "--include" | "--exclude"
            | "-M" | "--max-columns" | "-j" | "--threads" => {
                args.next();
            }
            w if w.starts_with('-') => {}
            w => return Some(w),
        }
    }
    None
}

/// A host on the internet, not this machine or the local network.
fn public_host(url: &str) -> bool {
    let host = url
        .split("://")
        .nth(1)
        .unwrap_or("")
        .split(['/', '?', '#'])
        .next()
        .unwrap_or("");
    let host = host
        .rsplit('@')
        .next()
        .unwrap_or("")
        .split(':')
        .next()
        .unwrap_or("");
    let private = ["127.", "10.", "192.168.", "169.254.", "0."]
        .iter()
        .any(|p| host.starts_with(p))
        || (16..32).any(|n| host.starts_with(&format!("172.{n}.")));
    host.contains('.')
        && !host.ends_with(".local")
        && !host.ends_with(".internal")
        && !private
        && !host.starts_with('[')
}

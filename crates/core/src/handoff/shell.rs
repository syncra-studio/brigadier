//! Classifies shell/tool steps into pure read-only looks, checks/builds, known state changes,
//! and commands whose side effects cannot be determined statically (`Uncertain`).

use brigadier_frames::commands::{basename, checks, parts, words};

/// Static side-effect classification of a logged tool step.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Effect {
    /// Pure read-only look: never listed as already-ran, and a failing look is no unsolved failure.
    Look,
    /// Test, build, or `brigadier check`: tracked separately as the last check result.
    Check,
    /// Known state-changing step (edit, file redirect, git mutation, rm/mv/cp, brigadier action):
    /// listed as "Already ran in this unfinished turn (do not repeat)".
    Changed,
    /// Cannot determine statically whether it only read or also changed state (e.g. `python3`,
    /// `node`, `awk`, arbitrary scripts): listed plainly without forbidding a repeat.
    Uncertain,
}

/// Whether `raw` contains an unquoted (outside `'...'`) command substitution `$(` or `` ` ``.
fn has_subst(raw: &str) -> bool {
    let mut chars = raw.chars().peekable();
    let mut single = false;
    while let Some(c) = chars.next() {
        if single {
            if c == '\'' {
                single = false;
            }
            continue;
        }
        match c {
            '\'' => single = true,
            '\\' => {
                let _ = chars.next();
            }
            '`' => return true,
            '$' if chars.peek() == Some(&'(') => return true,
            _ => {}
        }
    }
    false
}

/// Index of the command word after leading shell keywords (`do`, `then`, `if`, `!`), env
/// assignments (`S=...`), and standard wrappers (`env`, `timeout`, `sudo`, ...).
fn command_start(w: &[String]) -> Option<usize> {
    let mut i = 0;
    let mut takes = false;
    while i < w.len() {
        if std::mem::take(&mut takes) {
            i += 1;
            continue;
        }
        let s = w[i].as_str();
        if matches!(
            s,
            "do" | "then" | "else" | "elif" | "if" | "!" | "while" | "until"
        ) {
            i += 1;
            continue;
        }
        let b = basename(s);
        if matches!(
            b,
            "timeout" | "env" | "nice" | "nohup" | "time" | "exec" | "sudo" | "command"
        ) {
            i += 1;
            continue;
        }
        if matches!(
            s,
            "-u" | "-g" | "-s" | "-k" | "-n" | "--unset" | "--signal" | "-C" | "-P" | "-S"
        ) {
            takes = true;
            i += 1;
            continue;
        }
        if s.starts_with(['-', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9']) || s.contains('=')
        {
            i += 1;
            continue;
        }
        return Some(i);
    }
    None
}

/// Recursively collects `(raw_part, command_words, has_writes)` across pipes, chains, `( ... )`
/// subshells, and `sh|bash|zsh -c|-lc` scripts without losing spaces inside quoted paths.
fn collect_parts(command: &str, out: &mut Vec<(String, Vec<String>, bool)>) {
    for p in parts(command) {
        let text = p.text.trim();
        let writes = !p.writes.is_empty();
        if let Some(group) = text.strip_prefix('(').and_then(|s| s.strip_suffix(')')) {
            if writes {
                out.push((text.into(), vec![], true));
            }
            collect_parts(group, out);
            continue;
        }
        let ws = words(text);
        if let Some(i) = command_start(&ws) {
            let tail = &ws[i..];
            if tail.len() >= 3
                && matches!(basename(&tail[0]), "sh" | "bash" | "zsh")
                && matches!(tail[1].as_str(), "-c" | "-lc")
            {
                if writes {
                    out.push((text.into(), vec![], true));
                }
                collect_parts(&tail[2], out);
                continue;
            }
            out.push((text.into(), tail.to_vec(), writes));
        } else if !text.is_empty() || writes {
            out.push((text.into(), vec![], writes));
        }
    }
}

fn git_effect(args: &[String]) -> Effect {
    let mut i = 0;
    while i < args.len() {
        let w = args[i].as_str();
        if matches!(w, "-C" | "-c" | "--git-dir" | "--work-tree" | "--namespace") {
            i += 2;
            continue;
        }
        if matches!(w, "--help" | "-h" | "--version" | "-v") {
            return Effect::Look;
        }
        if w.starts_with('-') {
            i += 1;
            continue;
        }
        break;
    }
    let Some(sub) = args.get(i).map(String::as_str) else {
        return Effect::Look;
    };
    let rest = &args[i + 1..];
    if rest.iter().any(|w| matches!(w.as_str(), "--help" | "-h")) {
        return Effect::Look;
    }
    match sub {
        "diff" => {
            if rest
                .iter()
                .any(|w| w == "--output" || w.starts_with("--output="))
            {
                Effect::Changed
            } else {
                Effect::Look
            }
        }
        "worktree" => match rest
            .iter()
            .find(|w| !w.starts_with('-'))
            .map(String::as_str)
        {
            Some("list") => Effect::Look,
            _ => Effect::Changed,
        },
        "branch" => {
            let mutates = rest.iter().any(|w| {
                matches!(
                    w.as_str(),
                    "-d" | "-D"
                        | "-m"
                        | "-M"
                        | "-c"
                        | "-C"
                        | "--delete"
                        | "--move"
                        | "--copy"
                        | "--unset-upstream"
                        | "--edit-description"
                ) || w.starts_with("--set-upstream")
                    || !w.starts_with('-')
            });
            if mutates {
                Effect::Changed
            } else {
                Effect::Look
            }
        }
        "tag" => {
            let mutates = rest.iter().any(|w| {
                matches!(w.as_str(), "-d" | "-a" | "-s" | "-f" | "-m" | "--delete")
                    || !w.starts_with('-')
            });
            if mutates {
                Effect::Changed
            } else {
                Effect::Look
            }
        }
        "remote" => match rest.first().map(String::as_str) {
            None | Some("-v" | "--verbose" | "show" | "get-url") => Effect::Look,
            _ => Effect::Changed,
        },
        "config" => {
            let read = rest.iter().any(|w| {
                matches!(w.as_str(), "-l" | "--list" | "--get" | "--get-all")
                    || w.starts_with("--get-")
            });
            let write = rest.iter().any(|w| {
                matches!(
                    w.as_str(),
                    "--unset"
                        | "--unset-all"
                        | "--replace-all"
                        | "--add"
                        | "--remove-section"
                        | "--rename-section"
                )
            });
            if read && !write {
                Effect::Look
            } else {
                Effect::Changed
            }
        }
        "status" | "log" | "show" | "blame" | "rev-parse" | "rev-list" | "ls-files" | "ls-tree"
        | "grep" | "describe" | "merge-base" | "cat-file" | "shortlog" | "show-ref"
        | "for-each-ref" | "name-rev" | "count-objects" | "check-ignore" | "check-attr"
        | "help" => Effect::Look,
        _ => Effect::Changed,
    }
}

fn brigadier_effect(args: &[String]) -> Effect {
    match args.first().map(String::as_str) {
        None
        | Some(
            "read" | "search" | "status" | "models" | "sessions" | "help" | "--help" | "-h"
            | "--version" | "-V" | "list" | "owner" | "accounts",
        ) => Effect::Look,
        Some("notes") => match args.get(1).map(String::as_str) {
            None | Some("list" | "read" | "show" | "help" | "--help") => Effect::Look,
            _ => Effect::Changed,
        },
        Some("skill") => match args.get(1).map(String::as_str) {
            None | Some("list" | "show" | "help" | "--help") => Effect::Look,
            _ => Effect::Changed,
        },
        Some("check") => match args.get(1).map(String::as_str) {
            Some("--list" | "--help") => Effect::Look,
            _ => Effect::Check,
        },
        Some("mcp") => match args.get(1).map(String::as_str) {
            Some("tools" | "list" | "help" | "--help") => Effect::Look,
            _ => Effect::Changed,
        },
        _ => Effect::Changed,
    }
}

fn part_effect(raw: &str, ws: &[String], writes: bool) -> Effect {
    if writes {
        return Effect::Changed;
    }
    let subst = has_subst(raw);
    let Some(first) = ws.first() else {
        return if subst {
            Effect::Uncertain
        } else {
            Effect::Look
        };
    };
    if matches!(
        first.as_str(),
        "done" | "fi" | "esac" | "{" | "}" | ";;" | ";;&" | ";&"
    ) {
        return Effect::Look;
    }
    if first == "for" {
        return if subst {
            Effect::Uncertain
        } else {
            Effect::Look
        };
    }
    let prog = basename(first);
    let args = &ws[1..];
    let base = match prog {
        "git" => git_effect(args),
        "brigadier" => brigadier_effect(args),
        "sed" => {
            let quiet = args.iter().any(|w| {
                w == "--quiet"
                    || w == "--silent"
                    || (w.starts_with('-') && !w.starts_with("--") && w.contains('n'))
            });
            let in_place = args.iter().any(|w| {
                w == "-i"
                    || w.starts_with("--in-place")
                    || (w.starts_with('-') && !w.starts_with("--") && w.contains('i'))
            });
            let script_file = args.iter().any(|w| w == "-f" || w.starts_with("--file"));
            if in_place {
                Effect::Changed
            } else if quiet && !script_file {
                Effect::Look
            } else {
                Effect::Uncertain
            }
        }
        "find" => {
            if args.iter().any(|w| {
                matches!(
                    w.as_str(),
                    "-delete"
                        | "-exec"
                        | "-execdir"
                        | "-ok"
                        | "-okdir"
                        | "-fls"
                        | "-fprint"
                        | "-fprint0"
                        | "-fprintf"
                )
            }) {
                Effect::Changed
            } else {
                Effect::Look
            }
        }
        "fd" => {
            if args.iter().any(|w| {
                w == "--exec"
                    || w == "--exec-batch"
                    || w.starts_with("--exec=")
                    || w.starts_with("--exec-batch=")
                    || (w.starts_with('-')
                        && !w.starts_with("--")
                        && (w.contains('x') || w.contains('X')))
            }) {
                Effect::Changed
            } else {
                Effect::Look
            }
        }
        "sort" => {
            if args.iter().any(|w| {
                w == "--output"
                    || w.starts_with("--output=")
                    || (w.starts_with('-') && !w.starts_with("--") && w.contains('o'))
            }) {
                Effect::Changed
            } else {
                Effect::Look
            }
        }
        "rg" => {
            if args.iter().any(|w| w == "--pre" || w.starts_with("--pre=")) {
                Effect::Changed
            } else {
                Effect::Look
            }
        }
        "cd" | "echo" | "printf" | "true" | "false" | "pwd" | "which" | "type" | "sleep"
        | "cut" | "tr" | "jq" | "diff" | "stat" | "du" | "df" | "ps" | "lsof" | "date" | "test"
        | "[" | "cat" | "head" | "tail" | "nl" | "bat" | "wc" | "ls" | "tree" | "eza" | "exa"
        | "grep" | "egrep" | "fgrep" | "ag" | "ack" | "file" | "realpath" | "readlink"
        | "dirname" | "basename" | "printenv" | "uname" | "whoami" | "id" | "uniq" | "rev"
        | "fold" | "column" | "strings" | "hexdump" | "xxd" | "od" | "shasum" | "sha256sum"
        | "md5" | "md5sum" | "cksum" | "cmp" | "comm" | "" => Effect::Look,
        "rm" | "rmdir" | "mv" | "cp" | "mkdir" | "touch" | "ln" | "chmod" | "chown" | "chgrp"
        | "tee" | "truncate" | "dd" | "install" | "patch" | "mktemp" | "kill" | "pkill"
        | "killall" | "tar" | "unzip" | "zip" | "gzip" | "gunzip" | "rsync" | "scp" | "open"
        | "osascript" | "npm" | "pnpm" | "yarn" | "bun" | "pip" | "pip3" | "brew" | "apt"
        | "apt-get" => Effect::Changed,
        "curl" => {
            let mutates = args.iter().enumerate().any(|(idx, w)| {
                matches!(
                    w.as_str(),
                    "-d" | "-F" | "-T" | "-o" | "-O" | "--form" | "--upload-file" | "--output"
                ) || w.starts_with("--data")
                    || (w == "-X"
                        && args
                            .get(idx + 1)
                            .is_some_and(|m| !matches!(m.as_str(), "GET" | "HEAD")))
            });
            if mutates {
                Effect::Changed
            } else {
                Effect::Uncertain
            }
        }
        _ => Effect::Uncertain,
    };
    if subst && base == Effect::Look {
        Effect::Uncertain
    } else {
        base
    }
}

/// Classifies a logged tool step into `Look`, `Check`, `Changed`, or `Uncertain`.
pub(super) fn effect(item: &serde_json::Value) -> Effect {
    let ran = [&item["command"], &item["input"]];
    let ran = ran.iter().find_map(|v| v.as_str()).unwrap_or("");
    match item["step"].as_str() {
        Some("edit") => Effect::Changed,
        Some("read" | "search" | "list" | "glob" | "grep") => Effect::Look,
        Some("run") => {
            if !checks(ran).is_empty() || crate::fold::runs::tests_or_builds(ran) {
                return Effect::Check;
            }
            command_effect(ran)
        }
        _ => Effect::Look,
    }
}

/// Classifies a raw shell command string across all its parts.
pub(super) fn command_effect(ran: &str) -> Effect {
    let mut list = Vec::new();
    collect_parts(ran, &mut list);
    let mut worst = Effect::Look;
    for (raw, ws, writes) in &list {
        match part_effect(raw, ws, *writes) {
            Effect::Changed => return Effect::Changed,
            Effect::Check => worst = Effect::Check,
            Effect::Uncertain if worst == Effect::Look => worst = Effect::Uncertain,
            _ => {}
        }
    }
    worst
}

//! Classifies shell/tool steps into pure read-only looks, checks/builds, known state changes,
//! and commands whose side effects cannot be determined statically (`Uncertain`).

use brigadier_frames::commands::{basename, checks, parts, words};

/// Static side-effect classification of a logged tool step.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Effect {
    Look,
    Check,
    Changed,
    Uncertain,
}

const SHELL_KEYWORDS: &str = "do then else elif if ! while until";
const WRAPPERS: &str = "timeout env nice nohup time exec sudo command";
const WRAPPER_VALUE_FLAGS: &str = "-u -g -s -k -n --unset --signal -C -P -S";
const GIT_LOOK_SUBS: &str = "status log show blame rev-parse rev-list ls-files ls-tree grep \
    describe merge-base cat-file shortlog show-ref for-each-ref name-rev count-objects \
    check-ignore check-attr help";
const LOOK_PROGS: &str = "cd echo printf true false pwd which type sleep cut tr jq diff stat \
    du df ps lsof date test [ cat head tail nl bat wc ls tree eza exa grep egrep fgrep ag ack \
    file realpath readlink dirname basename printenv uname whoami id uniq rev fold column strings \
    hexdump xxd od shasum sha256sum md5 md5sum cksum cmp comm";
const MUTATE_PROGS: &str = "rm rmdir mv cp mkdir touch ln chmod chown chgrp tee truncate dd \
    install patch mktemp kill pkill killall tar unzip zip gzip gunzip rsync scp open osascript \
    npm pnpm yarn bun pip pip3 brew apt apt-get";
const FIND_MUTATES: &str = "-delete -exec -execdir -ok -okdir -fls -fprint -fprint0 -fprintf";

fn listed(words: &str, needle: &str) -> bool {
    !needle.is_empty() && words.split_whitespace().any(|w| w == needle)
}

fn short_flag(w: &str, ch: char) -> bool {
    w.starts_with('-') && !w.starts_with("--") && w.contains(ch)
}

/// Whether `raw` contains an unquoted (outside `'...'`) command substitution `$(` or `` ` ``.
fn has_subst(raw: &str) -> bool {
    let mut chars = raw.chars().peekable();
    let mut single = false;
    while let Some(c) = chars.next() {
        if single {
            single = c != '\'';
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

/// Index of the command word after leading shell keywords, env assignments, and wrappers.
fn command_start(w: &[String]) -> Option<usize> {
    let mut takes = false;
    for (i, word) in w.iter().enumerate() {
        if std::mem::take(&mut takes) {
            continue;
        }
        let s = word.as_str();
        if listed(WRAPPER_VALUE_FLAGS, s) {
            takes = true;
            continue;
        }
        if listed(SHELL_KEYWORDS, s)
            || listed(WRAPPERS, basename(s))
            || s.starts_with(['-', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'])
            || s.contains('=')
        {
            continue;
        }
        return Some(i);
    }
    None
}

/// Recursively collects `(raw_part, command_words, has_writes)` across pipes, chains, subshells,
/// and `sh|bash|zsh -c|-lc` scripts without losing spaces inside quoted paths.
fn collect_parts(command: &str, out: &mut Vec<(String, Vec<String>, bool)>) {
    for p in parts(command) {
        let (text, writes) = (p.text.trim(), !p.writes.is_empty());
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
    while let Some(w) = args.get(i).map(String::as_str) {
        if matches!(w, "-C" | "-c" | "--git-dir" | "--work-tree" | "--namespace") {
            i += 2;
        } else if matches!(w, "--help" | "-h" | "--version" | "-v") {
            return Effect::Look;
        } else if w.starts_with('-') {
            i += 1;
        } else {
            break;
        }
    }
    let Some(sub) = args.get(i).map(String::as_str) else {
        return Effect::Look;
    };
    let rest = &args[i + 1..];
    if rest.iter().any(|w| matches!(w.as_str(), "--help" | "-h")) {
        return Effect::Look;
    }
    let yes = |look: bool| if look { Effect::Look } else { Effect::Changed };
    match sub {
        "diff" => yes(!rest
            .iter()
            .any(|w| w == "--output" || w.starts_with("--output="))),
        "worktree" => yes(rest
            .iter()
            .find(|w| !w.starts_with('-'))
            .map(String::as_str)
            == Some("list")),
        "branch" => yes(!rest.iter().any(|w| {
            !w.starts_with('-')
                || matches!(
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
                )
                || w.starts_with("--set-upstream")
        })),
        "tag" => yes(!rest.iter().any(|w| {
            !w.starts_with('-')
                || matches!(w.as_str(), "-d" | "-a" | "-s" | "-f" | "-m" | "--delete")
        })),
        "remote" => yes(matches!(
            rest.first().map(String::as_str),
            None | Some("-v" | "--verbose" | "show" | "get-url")
        )),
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
            yes(read && !write)
        }
        s if listed(GIT_LOOK_SUBS, s) => Effect::Look,
        _ => Effect::Changed,
    }
}

fn brigadier_effect(args: &[String]) -> Effect {
    let sub = args.get(1).map(String::as_str);
    match args.first().map(String::as_str) {
        None
        | Some(
            "read" | "search" | "status" | "models" | "sessions" | "help" | "--help" | "-h"
            | "--version" | "-V" | "list" | "owner" | "accounts",
        ) => Effect::Look,
        Some("notes" | "skill")
            if matches!(
                sub,
                None | Some("list" | "read" | "show" | "help" | "--help")
            ) =>
        {
            Effect::Look
        }
        Some("check") => match sub {
            Some("--list" | "--help") => Effect::Look,
            _ => Effect::Check,
        },
        Some("mcp") if matches!(sub, Some("tools" | "list" | "help" | "--help")) => Effect::Look,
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
    let (prog, args) = (basename(first), &ws[1..]);
    let yes = |look: bool| if look { Effect::Look } else { Effect::Changed };
    let base = match prog {
        "git" => git_effect(args),
        "brigadier" => brigadier_effect(args),
        "sed" => {
            let quiet = args
                .iter()
                .any(|w| w == "--quiet" || w == "--silent" || short_flag(w, 'n'));
            let in_place = args
                .iter()
                .any(|w| w == "-i" || w.starts_with("--in-place") || short_flag(w, 'i'));
            let file = args.iter().any(|w| w == "-f" || w.starts_with("--file"));
            if in_place {
                Effect::Changed
            } else if quiet && !file {
                Effect::Look
            } else {
                Effect::Uncertain
            }
        }
        "find" => yes(!args.iter().any(|w| listed(FIND_MUTATES, w))),
        "fd" => yes(!args.iter().any(|w| {
            w == "--exec"
                || w == "--exec-batch"
                || w.starts_with("--exec=")
                || w.starts_with("--exec-batch=")
                || short_flag(w, 'x')
                || short_flag(w, 'X')
        })),
        "sort" => yes(!args
            .iter()
            .any(|w| w == "--output" || w.starts_with("--output=") || short_flag(w, 'o'))),
        "rg" => yes(!args.iter().any(|w| w == "--pre" || w.starts_with("--pre="))),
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
        "" => Effect::Look,
        p if listed(LOOK_PROGS, p) => Effect::Look,
        p if listed(MUTATE_PROGS, p) => Effect::Changed,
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

fn has_errexit(ran: &str) -> bool {
    let mut list = Vec::new();
    collect_parts(ran, &mut list);
    list.iter().any(|(_, ws, _)| {
        ws.first().map(String::as_str) == Some("set")
            && ws[1..].iter().enumerate().any(|(i, w)| {
                short_flag(w, 'e')
                    || (w == "-o" && ws.get(i + 2).map(String::as_str) == Some("errexit"))
            })
    })
}

/// The trailing unconditional statement after the last top-level `;` or newline (not `&&`, `||`,
/// or `|`) outside quotes, parentheses, comments, and heredocs: what sets the shell exit status.
fn last_unconditional(command: &str) -> Option<&str> {
    let (bytes, len) = (command.as_bytes(), command.len());
    let (mut i, mut depth, mut at_start) = (0, 0u32, true);
    let (mut heredoc, mut pending, mut last_stmt): (Option<String>, Option<usize>, Option<usize>) =
        (None, None, None);
    let start_tok = |depth: u32, pending: &mut Option<usize>, last: &mut Option<usize>| {
        if depth == 0
            && let Some(p) = pending.take()
        {
            *last = Some(p);
        }
    };
    while i < len {
        let b = bytes[i];
        if depth == 0 && b == b'\n' && heredoc.is_some() {
            let end = heredoc.take().unwrap_or_default();
            i += 1;
            while i < len {
                let s = i;
                while i < len && bytes[i] != b'\n' {
                    i += 1;
                }
                let line = command[s..i].trim();
                i = (i + 1).min(len);
                if line == end {
                    break;
                }
            }
            (pending, at_start) = (Some(i), true);
            continue;
        }
        match b {
            b' ' | b'\t' | b'\r' => {
                at_start = true;
                i += 1;
            }
            b'#' if depth == 0 && at_start => {
                while i < len && bytes[i] != b'\n' {
                    i += 1;
                }
            }
            b'\'' | b'"' => {
                start_tok(depth, &mut pending, &mut last_stmt);
                at_start = false;
                let q = b;
                i += 1;
                while i < len {
                    if q == b'"' && bytes[i] == b'\\' && i + 1 < len {
                        i += 2;
                    } else if bytes[i] == q {
                        i += 1;
                        break;
                    } else {
                        i += 1;
                    }
                }
            }
            b'\\' if i + 1 < len && bytes[i + 1] == b'\n' => i += 2,
            b'\\' => {
                start_tok(depth, &mut pending, &mut last_stmt);
                at_start = false;
                i = (i + 2).min(len);
            }
            b'(' => {
                start_tok(depth, &mut pending, &mut last_stmt);
                (depth, at_start, i) = (depth + 1, false, i + 1);
            }
            b')' => (depth, at_start, i) = (depth.saturating_sub(1), false, i + 1),
            _ if depth > 0 => i += 1,
            b'<' if i + 1 < len && bytes[i + 1] == b'<' => {
                if i + 2 < len && bytes[i + 2] == b'<' {
                    i += 3;
                } else {
                    i += 2 + usize::from(i + 2 < len && bytes[i + 2] == b'-');
                    while i < len && matches!(bytes[i], b' ' | b'\t') {
                        i += 1;
                    }
                    let s = i;
                    while i < len
                        && !bytes[i].is_ascii_whitespace()
                        && !matches!(bytes[i], b'|' | b'&' | b';' | b'<' | b'>')
                    {
                        i += 1;
                    }
                    heredoc = words(&command[s..i])
                        .into_iter()
                        .next()
                        .filter(|d| !d.is_empty());
                }
                at_start = false;
            }
            b';' | b'\n' => {
                i += 1;
                (pending, at_start) = (Some(i), true);
            }
            b'|' => {
                i += 1 + usize::from(i + 1 < len && bytes[i + 1] == b'|');
                (last_stmt, pending, at_start) = (None, None, true);
            }
            b'&' if i + 1 < len && bytes[i + 1] == b'&' => {
                i += 2;
                (last_stmt, pending, at_start) = (None, None, true);
            }
            _ => {
                start_tok(depth, &mut pending, &mut last_stmt);
                (at_start, i) = (false, i + 1);
            }
        }
    }
    last_stmt
        .map(|s| command[s..].trim())
        .filter(|s| !s.is_empty())
}

/// Whether a failed step's non-zero exit came strictly from a read-only look (never a check,
/// build, edit, or state-changing step): either the whole command is a look, or (with no earlier
/// state change and no `set -e`) the final unconditional statement setting the exit code is a look.
pub(super) fn is_look_failure(item: &serde_json::Value) -> bool {
    let eff = effect(item);
    if eff == Effect::Look {
        return true;
    }
    if eff != Effect::Uncertain || item["step"].as_str() != Some("run") {
        return false;
    }
    let ran = [&item["command"], &item["input"]];
    let ran = ran.iter().find_map(|v| v.as_str()).unwrap_or("");
    !has_errexit(ran)
        && last_unconditional(ran).is_some_and(|tail| command_effect(tail) == Effect::Look)
}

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
    check-ignore check-attr help range-diff merge-tree cherry diff-tree diff-files \
    diff-index ls-remote";
const LOOK_PROGS: &str = "cd echo printf true false pwd which type sleep cut tr jq diff stat \
    du df ps lsof date test [ cat head tail nl bat wc ls tree eza exa grep egrep fgrep ag ack \
    file realpath readlink dirname basename printenv uname whoami id uniq rev fold column strings \
    hexdump xxd od shasum sha256sum md5 md5sum cksum cmp comm setopt shopt";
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
pub(super) fn command_start(w: &[String]) -> Option<usize> {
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

/// Recursively collects `(raw_part, command_words, writes)` across pipes, chains, subshells,
/// and `sh|bash|zsh -c|-lc` scripts without losing spaces inside quoted paths.
fn collect_parts(command: &str, out: &mut Vec<(String, Vec<String>, Vec<String>)>) {
    for p in parts(command) {
        let (text, writes) = (p.text.trim(), p.writes);
        if let Some(group) = text.strip_prefix('(').and_then(|s| s.strip_suffix(')')) {
            if !writes.is_empty() {
                out.push((String::new(), vec![], writes));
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
                if !writes.is_empty() {
                    out.push((String::new(), vec![], writes));
                }
                collect_parts(&tail[2], out);
                continue;
            }
            out.push((text.into(), tail.to_vec(), writes));
        } else if !text.is_empty() || !writes.is_empty() {
            out.push((text.into(), vec![], writes));
        }
    }
}

fn part_label(raw: &str, writes: &[String]) -> String {
    let base = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if writes.is_empty() {
        base
    } else if base.is_empty() {
        format!("> {}", writes.join(" "))
    } else {
        format!("{base} > {}", writes.join(" "))
    }
}

fn git_list_look(rest: &[String], value_flags: &str, mutate_flags: &str, extra_mutate: fn(&str) -> bool) -> Effect {
    let list_mode = rest.iter().any(|w| matches!(w.as_str(), "-l" | "--list"));
    let mut takes = false;
    for w in rest {
        let s = w.as_str();
        if std::mem::take(&mut takes) && !s.starts_with('-') {
            continue;
        }
        if listed(value_flags, s) {
            takes = true;
            continue;
        }
        if (!list_mode && !s.starts_with('-')) || listed(mutate_flags, s) || extra_mutate(s) {
            return Effect::Changed;
        }
    }
    Effect::Look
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
        "branch" => git_list_look(
            rest,
            "--contains --no-contains --merged --no-merged --points-at --format --sort --abbrev --column --color",
            "-d -D -m -M -c -C --delete --move --copy --unset-upstream --edit-description",
            |s| s.starts_with("--set-upstream"),
        ),
        "tag" => git_list_look(
            rest,
            "--contains --no-contains --merged --no-merged --points-at --format --sort --column --color -n",
            "-d -a -s -f -m -u -F --delete --annotate --sign --force --message --local-user --file",
            |_| false,
        ),
        "fetch" => Effect::Uncertain,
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
            | "--version" | "-V" | "list" | "owner" | "accounts" | "instructions",
        ) => Effect::Look,
        Some("notes")
            if matches!(
                sub,
                None | Some("list" | "read" | "show" | "help" | "--help")
            ) =>
        {
            Effect::Look
        }
        Some("skill") => match sub {
            Some("run") => Effect::Changed,
            _ => Effect::Look,
        },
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

/// Joins parts up to `cap` characters, returning `(shown, omitted_part_count)` so no trailing
/// part disappears silently behind a length cut.
fn join_parts(parts: &[String], cap: usize) -> Option<(String, usize)> {
    let first = parts.first()?;
    let mut out = super::text::head(first, cap);
    let mut shown = 1usize;
    for p in &parts[1..] {
        if out.chars().count() + 2 + p.chars().count() > cap {
            break;
        }
        out += "; ";
        out += p;
        shown += 1;
    }
    Some((out, parts.len() - shown))
}

/// Result of classifying a tool step: its overall effect plus separate `(shown, omitted)` labels
/// for changing parts and unknown-effect parts so mixed commands name both with their true words.
pub(super) struct Classified {
    pub effect: Effect,
    pub changed: Option<(String, usize)>,
    pub uncertain: Option<(String, usize)>,
}

/// Extracts every individual check/test/build command from `ran` (across subshells, `sh -c`,
/// newlines, and multi-check lines) in run order, deduplicated within the step.
pub(super) fn extract_checks(ran: &str) -> Vec<String> {
    let mut list = Vec::new();
    collect_parts(ran, &mut list);
    let mut out = Vec::new();
    for (raw, ws, _) in &list {
        let chk = if ws.len() >= 2 && basename(&ws[0]) == "brigadier" && ws[1] == "check" {
            match ws.get(2).map(String::as_str) {
                Some("--list" | "--help") => None,
                Some(_) => Some(ws[2..].join(" ")),
                None => Some("brigadier check".into()),
            }
        } else if crate::fold::runs::tests_or_builds(raw) {
            Some(raw.clone())
        } else {
            None
        };
        if let Some(c) = chk {
            let norm = c.split_whitespace().collect::<Vec<_>>().join(" ");
            if !norm.is_empty() && !out.contains(&norm) {
                out.push(norm);
            }
        }
    }
    out
}

/// Classifies a logged tool step into its overall effect plus bounded labels for its changing
/// and unknown-effect parts.
pub(super) fn classify(item: &serde_json::Value) -> Classified {
    let none = |effect| Classified {
        effect,
        changed: None,
        uncertain: None,
    };
    let cmd = item["command"].as_str().unwrap_or("");
    let inp = item["input"].as_str().unwrap_or("");
    let ran = if !cmd.is_empty() { cmd } else { inp };
    match item["step"].as_str() {
        Some("edit") => {
            if !cmd.is_empty() && cmd != inp {
                let c = command_classify(cmd);
                Classified {
                    effect: Effect::Changed,
                    changed: c.changed,
                    uncertain: c.uncertain,
                }
            } else {
                none(Effect::Changed)
            }
        }
        Some("read" | "search" | "list" | "glob" | "grep") => none(Effect::Look),
        Some("run") => {
            if !checks(ran).is_empty() || crate::fold::runs::tests_or_builds(ran) {
                return none(Effect::Check);
            }
            command_classify(ran)
        }
        _ => none(Effect::Look),
    }
}

/// Classifies a raw shell command string across all its parts, returning its worst effect and
/// separate `(shown, omitted)` summaries for its changing and unknown-effect parts.
fn command_classify(ran: &str) -> Classified {
    let mut list = Vec::new();
    collect_parts(ran, &mut list);
    let mut worst = Effect::Look;
    let mut changed = Vec::new();
    let mut uncertain = Vec::new();
    for (raw, ws, writes) in &list {
        let eff = part_effect(raw, ws, !writes.is_empty());
        match eff {
            Effect::Changed => {
                worst = Effect::Changed;
                let lbl = part_label(raw, writes);
                if !lbl.is_empty() {
                    changed.push(lbl);
                }
            }
            Effect::Check if worst != Effect::Changed => worst = Effect::Check,
            Effect::Uncertain => {
                if worst == Effect::Look {
                    worst = Effect::Uncertain;
                }
                let lbl = part_label(raw, writes);
                if !lbl.is_empty() {
                    uncertain.push(lbl);
                }
            }
            _ => {}
        }
    }
    Classified {
        effect: worst,
        changed: join_parts(&changed, 140),
        uncertain: join_parts(&uncertain, 140),
    }
}

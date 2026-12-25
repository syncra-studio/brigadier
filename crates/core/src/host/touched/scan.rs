//! What each saved row says of a PR: a command's act or look, or the user's link to it.

use super::super::Kind;
use super::super::prs::Key;
use super::Scope;
use serde_json::Value;

/// What a host CLI's `pr`/`mr` command does to one PR/MR that makes it one the session touched
/// [D175, D213]; `create` is told by the link it prints.
const ACTS: [&str; 15] = [
    "checkout",
    "review",
    "comment",
    "note",
    "approve",
    "revoke",
    "merge",
    "edit",
    "ready",
    "close",
    "reopen",
    "create",
    "update-branch",
    "lock",
    "unlock",
];

/// What only looks at one; `list`, `status` and `gh search prs` list many and aren't even that.
const LOOKS: [&str; 3] = ["view", "diff", "checks"];

#[derive(Clone, Copy)]
pub(super) enum How {
    Acted,
    Looked,
    Linked,
}

/// How a row names a PR, its lower-case server host, and its key there.
pub(super) type Find = (How, String, Key);

fn is_env_assign(w: &str) -> bool {
    w.split_once('=').is_some_and(|(k, _)| {
        !k.is_empty() && k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
    })
}

fn command_cli(words: &[&str]) -> Option<Kind> {
    // What a shell puts before a command; `URL=$(gh …` is one, not only a variable set.
    let before = |w: &str| {
        matches!(
            w,
            "env"
                | "command"
                | "exec"
                | "nohup"
                | "time"
                | "if"
                | "then"
                | "elif"
                | "else"
                | "while"
                | "until"
                | "do"
                | "!"
                | "{"
                | "("
        ) || (is_env_assign(w) && !w.contains(['(', '`']))
    };
    let cmd = words.iter().copied().find(|w| !before(w))?;
    let bin = cmd.rsplit(['/', '\\', '(', '`']).next()?;
    match bin.trim_matches(['"', '\'']) {
        "gh" => Some(Kind::GitHub),
        "glab" => Some(Kind::GitLab),
        "bkt" => Some(Kind::Bitbucket),
        _ => None,
    }
}

fn clean_host(h: &str) -> Option<String> {
    let h = h.trim_matches(['"', '\'']);
    let h = h.split_once("://").map_or(h, |(_, r)| r);
    let h = h.trim_end_matches('/');
    (!h.is_empty()).then(|| h.to_ascii_lowercase())
}

fn explicit_host(kind: Kind, input: &str, words: &[&str]) -> Option<String> {
    let flag = (words.iter().zip(words.iter().skip(1)))
        .find_map(|(w, next)| (*w == "--hostname").then_some(*next))
        .or_else(|| words.iter().find_map(|w| w.strip_prefix("--hostname=")));
    if let Some(h) = flag.and_then(clean_host) {
        return Some(h);
    }
    let env = match kind {
        Kind::GitHub => "GH_HOST=",
        Kind::GitLab => "GITLAB_HOST=",
        _ => return None,
    };
    words
        .iter()
        .copied()
        .chain(input.split([' ', '\t', '\n', ';', '&', '|']))
        .find_map(|w| w.strip_prefix(env).and_then(clean_host))
}

/// Whether an `api` call writes: a method other than GET, or fields given without a method.
fn writes(words: &[&str]) -> bool {
    let method = words.iter().enumerate().find_map(|(i, w)| match *w {
        "-X" | "--method" => words.get(i + 1).copied(),
        w => (w.strip_prefix("--method=")).or_else(|| w.strip_prefix("-X")),
    });
    match method {
        Some(m) => !m
            .trim_matches(['"', '\'', '=', ')'])
            .eq_ignore_ascii_case("GET"),
        None => words.iter().any(|w| {
            let flag = w.split_once('=').map_or(*w, |(flag, _)| flag);
            matches!(
                flag,
                "--field" | "--raw-field" | "--input" | "--form" | "--data"
            ) || ["-f", "-F", "-d"].iter().any(|f| w.starts_with(f))
        }),
    }
}

pub(super) fn scan(bytes: &[u8], scope: &Scope<'_>, found: &mut Vec<Find>) {
    let has = |line: &[u8], what: &[u8]| line.windows(what.len()).any(|w| w == what);
    let tag = |how: How| move |(host, key): (String, Key)| (how, host, key);
    for line in bytes.split(|b| *b == b'\n') {
        // Most rows are neither a command's nor the user's words, and most of those name no PR/MR:
        // they aren't parsed.
        let said = has(line, b"\"role\":\"user\"");
        if !(said || has(line, b"\"step\":\"run\""))
            || !(has(line, b"pr ")
                || has(line, b"mr ")
                || has(line, b"/pull/")
                || has(line, b"/pulls/")
                || has(line, b"/pull-requests/")
                || has(line, b"merge_requests/")
                || has(line, b"pullrequests/"))
        {
            continue;
        }
        let Ok(row) = serde_json::from_slice::<Value>(line) else {
            continue;
        };
        // A folder chat's own only: a fork's copy of its source's thread isn't.
        if scope.skip_inherited() && row["inherited"] == true {
            continue;
        }
        if row["role"] == "user" {
            // Their own message: another session's or the app's has its own origin.
            if row["origin"] == "user" {
                let text = row["text"].as_str().unwrap_or("");
                let links = text.split_whitespace().filter_map(|w| scope.add_url(w));
                found.extend(links.map(tag(How::Linked)));
            }
            continue;
        }
        let Some(input) = row["input"].as_str().filter(|_| row["step"] == "run") else {
            continue;
        };
        // One command written over several lines.
        let input = &input.replace("\\\n", " ");
        for part in input.split(['\n', ';', '&', '|']) {
            let words: Vec<&str> = part.split_whitespace().collect();
            let cli = command_cli(&words);
            if words.contains(&"api") {
                let explicit = cli.and_then(|k| explicit_host(k, input, &words));
                let how = match writes(&words) {
                    true => How::Acted,
                    false => How::Looked,
                };
                let calls =
                    (words.iter()).filter_map(|w| scope.api(w, cli, explicit.as_deref(), input));
                found.extend(calls.map(tag(how)));
            }
            let verb = (words.windows(2)).position(|w| {
                matches!(w[0], "pr" | "mr") && (ACTS.contains(&w[1]) || LOOKS.contains(&w[1]))
            });
            let named = verb.and_then(|at| match (cli?, words[at]) {
                (Kind::GitLab, "mr") => Some((at, Kind::GitLab)),
                (kind @ (Kind::GitHub | Kind::Bitbucket), "pr") => Some((at, kind)),
                _ => None,
            });
            let Some((at, kind)) = named else {
                let links = words.iter().filter_map(|w| scope.add_url(w));
                found.extend(links.map(tag(How::Looked)));
                continue;
            };
            if words[at + 1] == "create" {
                let printed = row["output"].as_str().unwrap_or("");
                let links = printed.split_whitespace().filter_map(|w| scope.add_url(w));
                found.extend(links.map(tag(How::Acted)));
                continue;
            }
            let how = match LOOKS.contains(&words[at + 1]) {
                true => How::Looked,
                false => How::Acted,
            };
            let explicit = explicit_host(kind, input, &words);
            let (mut rest, mut first, mut repo_arg) = (words[at + 2..].iter(), None, None);
            while let Some(w) = rest.next() {
                match *w {
                    "-R" | "--repo" => repo_arg = Some(rest.next().copied()),
                    w if w.starts_with("--repo=") => repo_arg = Some(Some(&w["--repo=".len()..])),
                    w if w.starts_with('-') => {}
                    w => first = first.or(Some(w)),
                }
            }
            // A flag's value may come first (`--body ok 5`): then it's the last word, unless that
            // ends one in quotes.
            let last = words.last().filter(|w| !w.ends_with(['"', '\'']));
            let bare = |w: &str| w.trim_matches(['"', '\'', ')', '`']).to_string();
            let named = (first.into_iter().chain(last.copied()).map(bare)).find(|w| {
                w.trim_start_matches('#').parse::<u64>().is_ok() || scope.add_url(w).is_some()
            });
            if let Some(w) = named {
                if let Ok(n) = w.trim_start_matches('#').parse() {
                    let target = match repo_arg {
                        Some(Some(raw)) => {
                            scope.resolve_repo_arg(raw, kind, explicit.as_deref(), input)
                        }
                        Some(None) => None,
                        None => scope.resolve_own(kind, explicit.as_deref(), input),
                    };
                    found.extend(target.map(|(host, r)| (how, host, (r, n))));
                }
                found.extend(scope.add_url(&w).map(tag(how)));
            }
        }
    }
}

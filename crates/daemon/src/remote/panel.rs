//! The allowlist's rows for a session's pull requests and its Mockups board, as the desktop's panel sends
//! them (`app/ui/src/panel/create-pr.tsx`, `card-prs.tsx`, `mockup/live.tsx`; remote design §4.1,
//! B8) [beat-competitors D51, phone D42, D72]. Reads name a PR by its full address, including
//! the inbox's (`@`). Git and host writes are signed over the exact argv and logged in Activity.
//! Create PR keeps its repository, base and head guards, with the phone's words sent as-is.
//! On a Mockups board the phone builds, signed and logged the same way; a comment goes with a message.

use super::allow::{Ctx, Fail, Flags, REFUSED, json_of, words};
use super::fresh::{self, Need};
use serde_json::Value;

/// A PR named whole, as attach and detach take it: `<host>/<slug>#n` (including multi-segment paths).
fn named(t: &str) -> Result<(), Fail> {
    brigadier_core::host::qualified(t)
        .filter(|(_, n)| *n > 0)
        .map(|_| ())
        .ok_or(REFUSED)
}

/// A branch or base: what git allows, never a flag or a way up.
fn branch(b: &str) -> Result<(), Fail> {
    let ok = |c: char| c.is_ascii_alphanumeric() || "._/-".contains(c);
    (!b.is_empty() && !b.starts_with('-') && !b.contains("..") && b.chars().all(ok))
        .then_some(())
        .ok_or(REFUSED)
}

const CREATE: [(&str, bool); 12] = [
    ("--force-remote", true),
    ("--force-branch", true),
    ("--force-lease", true),
    ("--branch", true),
    ("--commit", false),
    ("--title", true),
    ("--message", true),
    ("--as-is", false),
    ("--draft", false),
    ("--base", true),
    ("--head", true),
    ("--repo", true),
];

/// `host @ search <query>… [--as <login>] [--after <cursor>] [--kept]` and `host @ scopes`, as the
/// desktop's `pull-requests/sections.ts` and `inbox.tsx` read the page: gh's own searches, no write.
pub(super) fn review(args: &[String]) -> Result<(), Fail> {
    match (args.get(2).map(String::as_str), args.len()) {
        (Some("scopes"), 3) => Ok(()),
        (Some("search"), n) if n > 3 => {
            let mut at = 3;
            while at < n {
                match args[at].as_str() {
                    "--kept" => {}
                    "--as" | "--after" => {
                        at += 1;
                        words(args.get(at).ok_or(REFUSED)?)?;
                    }
                    query => words(query)?,
                }
                at += 1;
            }
            Ok(())
        }
        _ => Err(REFUSED),
    }
}

/// A design's frame on a board, `f<n>`.
pub(super) fn design(frame: &Value) -> bool {
    let n = frame.as_str().and_then(|f| f.strip_prefix('f'));
    n.is_some_and(|n| matches!(n.len(), 1..=9) && n.bytes().all(|b| b.is_ascii_digit()))
}

/// `mockup <id> <verb> <json>`, the verbs of `BoardAsk` (`app/shared/mockup.ts`) a design's card has:
/// each with its own fields and no other, so no other ask of the board rides along.
fn mockup(verb: &str, json: &str) -> Result<(), Fail> {
    let v = json_of(json)?;
    let fields: &[&str] = match verb {
        "build" | "continue" => &["frame"],
        "failed" => &["frame", "url", "error"],
        "seen" => &["feature"],
        // A design's own, or every design's: never only the one in front on the Mac.
        "stop" if v.get("frame").is_some() => &["frame"],
        "stop" => &["all"],
        _ => return Err(REFUSED),
    };
    let ok = |k: &str, v: &Value| match k {
        "frame" => design(v),
        "feature" => v.is_u64(),
        "all" => *v == Value::Bool(true),
        _ => v.is_string(),
    };
    let given = v.as_object().ok_or(REFUSED)?;
    (given.len() == fields.len()
        && given
            .iter()
            .all(|(k, v)| fields.contains(&k.as_str()) && ok(k, v)))
    .then_some(())
    .ok_or(REFUSED)
}

/// `host <id> …` and `mockup <wid> …`; what its signature must name, if one is needed.
pub(super) fn row(cx: &Ctx, args: &[String]) -> Result<Option<Need>, Fail> {
    let a = |i: usize| args.get(i).map(String::as_str).ok_or(REFUSED);
    let n = args.len();
    let page = a(1)? == "@";
    if !page {
        cx.visible(a(1)?)?;
    }
    if page && matches!(a(2)?, "scopes" | "search") {
        review(args)?;
        return Ok(None);
    }
    // A session named as a project is read as the project's (`host::pr`, `host::dir`): never here.
    if (cx.host.project)(a(1)?).is_some() {
        return Err(REFUSED);
    }
    match (a(0)?, a(2).unwrap_or(""), n) {
        ("mockup", "", 2) => Ok(None),
        ("mockup", verb, 4) if !page => {
            mockup(verb, a(3)?)?;
            Ok((verb != "seen").then(|| fresh::signed(args)).flatten())
        }
        ("host", "base", 3) if !page => Ok(None),
        ("host", "search", _) if !page => review(args).map(|_| None),
        ("host", "compare", 5) if !page => {
            if !a(3)?.is_empty() {
                branch(a(3)?)?;
            }
            branch(a(4)?)?;
            Ok(None)
        }
        ("host", "runs" | "run" | "job-log" | "rerun", _) => actions(args),
        // Its last read (`kept`) or a fresh one, of a PR the session's card lists.
        ("host", "view" | "files", 4 | 5) if n == 4 || a(4)? == "kept" => {
            named(a(3)?)?;
            Ok(None)
        }
        ("host", "sides", 5) => {
            named(a(3)?)?;
            super::rows::inside(a(4)?)?;
            Ok(None)
        }
        ("host", "users", 5) => {
            named(a(3)?)?;
            words(a(4)?)?;
            Ok(None)
        }
        ("host", "attach" | "detach", 4) if !page => named(a(3)?).map(|_| None),
        ("host", "create", _) if !page => {
            let f = Flags::parse(&args[3..], &CREATE)?;
            let title = f.get("--title").ok_or(REFUSED)?;
            words(title)?;
            words(f.get("--message").ok_or(REFUSED)?)?;
            branch(f.get("--base").ok_or(REFUSED)?)?;
            // What it publishes from and to, as the sheet showed them: the CLI refuses either moved.
            named(&format!("{}#1", f.get("--repo").ok_or(REFUSED)?))?;
            // Never a new branch: its own push remote could be another repository than the one shown.
            if f.has("--branch") {
                return Err(REFUSED);
            }
            branch(f.get("--head").ok_or(REFUSED)?)?;
            // A force push the confirm named (D13): Rust takes all three or none, and its lease hex.
            for flag in ["--force-remote", "--force-branch", "--force-lease"] {
                f.get(flag).map(branch).transpose()?;
            }
            if title.trim().is_empty() || !f.has("--as-is") {
                return Err(REFUSED);
            }
            Ok(fresh::signed(args))
        }
        // Whether the session is woken by its PRs: its own setting, nothing on the host.
        ("host", "watch", _) if !page => {
            match args.get(3).map(String::as_str) {
                None | Some("status") if n <= 4 => {}
                Some("on" | "off") => {
                    let f = Flags::parse(&args[4..], &[("--on", true), ("--pr", true)])?;
                    f.get("--pr").map(named).transpose()?;
                    let known = |e: &str| {
                        matches!(
                            e,
                            "conflicts" | "checks_failed" | "behind" | "review_requested"
                        )
                    };
                    (f.get("--on").is_none_or(|on| on.split(',').all(known)))
                        .then_some(())
                        .ok_or(REFUSED)?;
                }
                _ => return Err(REFUSED),
            }
            Ok(None)
        }
        ("host", _, _) if n >= 4 => {
            named(a(3)?)?;
            write(args)?;
            Ok(fresh::signed(args))
        }
        _ => Err(REFUSED),
    }
}

/// Host node ids are opaque, not paths or arguments to a shell.
fn node(value: &str) -> Result<(), Fail> {
    (!value.is_empty()
        && value.len() <= 256
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-=+/".contains(&b)))
    .then_some(())
    .ok_or(REFUSED)
}

fn number(value: &str) -> Result<(), Fail> {
    value
        .parse::<u64>()
        .is_ok_and(|n| n > 0 && n.to_string() == value)
        .then_some(())
        .ok_or(REFUSED)
}

/// Exact desktop argv shapes; text is always explicit, so no write can wait on stdin.
fn write(args: &[String]) -> Result<(), Fail> {
    let a = |i: usize| args.get(i).map(String::as_str).ok_or(REFUSED);
    let text = |from: usize, required: bool| {
        if a(from)? != "--text" || args.len() != from + 2 {
            return Err(REFUSED);
        }
        words(a(from + 1)?)?;
        (!required || !a(from + 1)?.trim().is_empty())
            .then_some(())
            .ok_or(REFUSED)
    };
    match (a(2)?, args.len()) {
        ("ready" | "draft" | "close" | "reopen" | "review-discard", 4) => Ok(()),
        ("merge", 7) if matches!(a(4)?, "squash" | "merge" | "rebase") && a(5)? == "--head" => {
            let sha = a(6)?;
            ((7..=64).contains(&sha.len()) && sha.bytes().all(|b| b.is_ascii_hexdigit()))
                .then_some(())
                .ok_or(REFUSED)
        }
        ("update-branch", 4) => Ok(()),
        ("update-branch", 6) if a(4)? == "--head" => {
            let sha = a(5)?;
            ((40..=64).contains(&sha.len()) && sha.bytes().all(|b| b.is_ascii_hexdigit()))
                .then_some(())
                .ok_or(REFUSED)
        }
        ("automerge", 5) if a(4)? == "off" => Ok(()),
        ("automerge", 6) if a(4)? == "on" && matches!(a(5)?, "squash" | "merge" | "rebase") => {
            Ok(())
        }
        ("comment", _) => text(4, true),
        ("review", _) if matches!(a(4)?, "approve" | "comment" | "changes") => {
            text(5, a(4)? != "approve")
        }
        ("edit", 6) if a(4)? == "--title" => {
            words(a(5)?)?;
            (!a(5)?.trim().is_empty()).then_some(()).ok_or(REFUSED)
        }
        ("edit", _) if a(4)? == "--body" => text(5, false),
        ("comment-edit" | "reply", _) => {
            node(a(4)?)?;
            text(5, true)
        }
        ("comment-delete" | "resolve" | "unresolve", 5) => node(a(4)?),
        ("viewed" | "unviewed", 5) => super::rows::inside(a(4)?),
        ("react", 7)
            if matches!(
                a(5)?,
                "THUMBS_UP"
                    | "THUMBS_DOWN"
                    | "LAUGH"
                    | "HOORAY"
                    | "CONFUSED"
                    | "HEART"
                    | "ROCKET"
                    | "EYES"
            ) && matches!(a(6)?, "on" | "off") =>
        {
            node(a(4)?)
        }
        ("reviewers", n) if n > 5 && matches!(a(4)?, "add" | "remove" | "rerequest") => {
            for who in &args[5..] {
                super::rows::reference(who)?;
            }
            Ok(())
        }
        ("pending", 9 | 10) if matches!(a(6)?, "RIGHT" | "LEFT") => {
            super::rows::inside(a(4)?)?;
            number(a(5)?)?;
            let from = if args.len() == 10 {
                number(a(7)?)?;
                8
            } else {
                7
            };
            text(from, true)
        }
        _ => Err(REFUSED),
    }
}

/// CI is scoped to a session's repository, or the fully named PR from the inbox.
fn actions(args: &[String]) -> Result<Option<Need>, Fail> {
    let mut end = args.len();
    if end >= 5 && args[end - 2] == "--pr" {
        named(&args[end - 1])?;
        end -= 2;
    } else if args[1] == "@" {
        return Err(REFUSED);
    }
    let rest = &args[3..end];
    match (args[2].as_str(), rest) {
        ("runs", queries) if !queries.is_empty() => {
            for query in queries {
                if query == "--kept" {
                    continue;
                }
                words(query)?;
            }
        }
        ("run", [id]) | ("job-log", [id]) => number(id)?,
        ("run", [id, kept]) if kept == "kept" => number(id)?,
        ("rerun", [id, what]) if matches!(what.as_str(), "all" | "failed") => {
            number(id)?;
            return Ok(fresh::signed(args));
        }
        _ => return Err(REFUSED),
    }
    Ok(None)
}

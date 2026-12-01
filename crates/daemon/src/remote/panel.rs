//! The allowlist's rows for a session's pull requests and its mockup, as the desktop's panel sends
//! them (`app/ui/src/panel/create-pr.tsx`, `card-prs.tsx`, `mockup/live.tsx`; remote design §4.1,
//! B8) [beat-competitors D51]. Reading a PR goes only for one the session's own kept list holds,
//! named whole by its address; the base it lands into is read; attaching and detaching one change
//! only Brigadier's records, as the sidebar's marks do, so go unsigned. Creating one publishes to
//! GitHub: signed afresh, its title, base, repository and branch whole in what is signed (the CLI
//! refuses either moved since), and always as given (`--as-is`), so no message writer puts words in
//! it after the signature. A mockup is read only: its notes, Send and Use stay the Mac's. Never the
//! Code Review page (`@`), a project's tabs or the PR page's writes.

use super::allow::{Ctx, Fail, Flags, REFUSED, words};
use super::fresh::{self, Need};
use serde_json::Value;

/// A PR named whole, as attach and detach take it: `host/owner/name#n`, each part a plain name.
fn named(t: &str) -> Result<(), Fail> {
    let (path, n) = t.split_once('#').ok_or(REFUSED)?;
    let part = |p: &str| {
        let ok = |c: char| c.is_ascii_alphanumeric() || "._-".contains(c);
        !p.is_empty() && !p.starts_with(['.', '-']) && p.chars().all(ok)
    };
    let parts: Vec<&str> = path.split('/').collect();
    let number = n.parse::<u64>().is_ok_and(|x| x.to_string() == n);
    (parts.len() == 3 && parts.iter().all(|p| part(p)) && number)
        .then_some(())
        .ok_or(REFUSED)
}

/// A branch or base: what git allows, never a flag or a way up.
fn branch(b: &str) -> Result<(), Fail> {
    let ok = |c: char| c.is_ascii_alphanumeric() || "._/-".contains(c);
    (!b.is_empty() && !b.starts_with('-') && !b.contains("..") && b.chars().all(ok))
        .then_some(())
        .ok_or(REFUSED)
}

/// Whether the session's kept PRs (its row's `prs`) hold PR `t`, named whole (`host/owner/name#n`)
/// by its address there, so a read goes to that repository whatever the checkout's remote is now.
fn kept(row: &Value, t: &str) -> bool {
    let named = |url: &str| {
        let path = url.strip_prefix("https://")?;
        let (repo, n) = path.split_once("/pull/")?;
        Some(format!("{repo}#{n}").to_ascii_lowercase())
    };
    let prs = row["prs"]["prs"].as_array().into_iter().flatten();
    prs.into_iter()
        .any(|pr| pr["url"].as_str().and_then(named) == Some(t.to_ascii_lowercase()))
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

/// `host <id> …` and `mockup <wid>`; what its signature must name, if one is needed.
pub(super) fn row(cx: &Ctx, args: &[String]) -> Result<Option<Need>, Fail> {
    let a = |i: usize| args.get(i).map(String::as_str).ok_or(REFUSED);
    let n = args.len();
    let row = cx.visible(a(1)?)?;
    // A session named as a project is read as the project's (`host::pr`, `host::dir`): never here.
    if (cx.host.project)(a(1)?) {
        return Err(REFUSED);
    }
    match (a(0)?, a(2).unwrap_or(""), n) {
        ("mockup", "", 2) => Ok(None),
        ("host", "base", 3) => Ok(None),
        // Its last read (`kept`) or a fresh one, of a PR the session's card lists.
        ("host", "view", 4 | 5) if n == 4 || a(4)? == "kept" => {
            named(a(3)?)?;
            kept(&row, a(3)?).then_some(None).ok_or(REFUSED)
        }
        ("host", "attach" | "detach", 4) => named(a(3)?).map(|_| None),
        ("host", "create", _) => {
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
        _ => Err(REFUSED),
    }
}

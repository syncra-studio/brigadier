//! What a worker is told after its brief: how its work lands, its lead's brief and the fixed line
//! [D3000, D3023]; and `brigadier brief`, the lead's own [archived-bench D72].

use brigadier_core::{self as core, standing::reply::BRIEF};
use serde_json::{Value, json};
use std::fs;
use std::path::Path;

pub(crate) const HELP: &str = "brigadier brief [\"<brief>\"] [--json]

Before your first `brigadier start` for a task, write its brief: the goal, the user's rules that bind
it, the riskiest part, and how each ask will be checked (a command, a look at the screen, a review),
a line each. Each worker you start gets it after its own task, and your report is held against it.
A new brief replaces the old one; with none given, prints it. At most 1,000 characters.";

/// `brigadier brief ["<brief>"]`: a lead writes or reads its brief; a worker reads its lead's.
pub(crate) fn run(data: &Path, me: &str, args: &[String]) -> Value {
    let refuse = |e: &str| json!({"ok": false, "error": e});
    if args.iter().any(|a| a == "--help") {
        return json!({"ok": true, "text": HELP});
    }
    let Ok(spec) = core::load(data, me) else {
        return refuse("`brigadier brief` runs only inside a session.");
    };
    let link = super::link(data, me);
    let dir = link
        .as_ref()
        .map_or(spec.dir, |l| core::session_dir(data, &l.parent));
    let words: Vec<&str> = (args.iter().skip(1).map(String::as_str))
        .filter(|a| *a != "--json")
        .collect();
    let text = words.join(" ").trim().to_string();
    if text.is_empty() {
        let kept = fs::read_to_string(dir.join(BRIEF)).unwrap_or_default();
        let shown = if kept.is_empty() {
            "No brief yet.\n".into()
        } else {
            kept.clone()
        };
        return json!({"ok": true, "brief": kept, "text": shown});
    }
    if link.is_some() {
        return refuse("Only a lead writes a brief; yours came with your task.");
    }
    let n = text.chars().count();
    if n > 1000 {
        return refuse(&format!(
            "The brief is {n} characters, the limit is 1,000: the goal, rules, riskiest part and how each ask is checked, a line each."
        ));
    }
    match core::write_atomic(&dir.join(BRIEF), format!("{text}\n").as_bytes()) {
        Ok(()) => {
            json!({"ok": true, "text": "Brief kept. Each worker you start from now gets it."})
        }
        Err(e) => refuse(&format!("The brief wasn't kept: {e}")),
    }
}

/// A worker's first message: its task, its lead's brief for the whole (not a reviewer's or a
/// mockup's, which get their own), then the fixed line.
pub(super) fn first(parent: &Path, r: &super::Record, line: &str) -> String {
    let task = r.brief.trim_end();
    let lead = (fs::read_to_string(parent.join(BRIEF)).ok())
        .filter(|b| !b.trim().is_empty() && r.review.is_null() && r.asked["mockup"].is_null());
    match lead {
        Some(b) => format!(
            "{task}\n\nYour lead's brief for the whole task, yours a part of it:\n{}\n\n{line}",
            b.trim()
        ),
        None => format!("{task}\n\n{line}"),
    }
}

/// A lead's start with no brief yet goes, with one line asking for it: never a gate [D72, NH D42].
pub(super) fn hint(
    data: &Path,
    me: &str,
    flags: &dyn Fn(&str) -> Option<String>,
    mut reply: Value,
) -> Value {
    let none = core::load(data, me).is_ok_and(|s| !s.dir.join(BRIEF).exists());
    if let Some(t) = reply["text"]
        .as_str()
        .filter(|_| none && reply["ok"] == true && flags("--reviewing").is_none())
    {
        reply["text"] = format!("{t} No brief yet: before your next start, run `brigadier brief \"<goal; rules; riskiest part; how each ask is checked>\"`.").into();
    }
    reply
}

/// How a worker lands its work: reviewed first [D385], merged into `base` in `to` with plain git
/// [D97], changed in `folder` directly with no project (proposed, C70), or kept on its branch; a
/// commit and merge only if it changed files [D311]. Committed work may ask for its review [D46].
pub(crate) fn land_line(
    merge: Option<(&str, &str, &str)>,
    review: bool,
    folder: Option<(&str, &str)>,
) -> String {
    match (merge, folder) {
        _ if review => super::review::FINDINGS.into(),
        (None, Some((dir, of))) => {
            format!(
                "Your work goes to {}, the folder of {of}; nothing in your own folder reaches it. If your task changes files, change them there directly, and never commit, branch or switch anything there.",
                sh(dir)
            )
        }
        (Some((to, branch, base)), _) => {
            let (dir, b) = (sh(to), sh(branch));
            format!(
                "If you changed files, commit them on your branch when your work is done and right, then merge it into {base}: `git -C {dir} merge --no-edit {b}`. If that conflicts, run `git -C {dir} merge --abort` at once, rebase your branch onto {base}, resolve there, then merge again; never leave {to} mid-merge, and never touch its uncommitted changes. If it can't merge, say why. If you committed nothing, don't merge. {ASK}"
            )
        }
        (None, None) => {
            format!("If you changed files, commit them on your branch and don't merge it. {ASK}")
        }
    }
}

/// The author's ask: it may add a review, never waive one [beat-competitors D46].
const ASK: &str = "If your work needs a review its files may not show, end your last message with the line `Review: wanted — <why>`.";

/// `s` as one shell word: as is when plain, else single-quoted ("Application Support") [D309].
pub(super) fn sh(s: &str) -> String {
    let plain = |c: char| c.is_ascii_alphanumeric() || "_./:@%+=,-".contains(c);
    match !s.is_empty() && s.chars().all(plain) {
        true => s.into(),
        false => format!("'{}'", s.replace('\'', "'\\''")),
    }
}

/// Proposed: the line every worker gets after its brief, its lead and how its work lands; the rest
/// is its standing text [D3000, D3023, D59]; `land`, how its work
/// lands (`land_line`). `root`: the family's first session, where the user's own words are,
/// however deep it is.
pub(super) fn fixed_line(parent: &str, pid: &str, root: &str, land: &str) -> String {
    format!(
        "You're a worker for {parent} ({pid}). {land} `brigadier read {root} --user` has the user's own words. What you leave running ends when you finish."
    )
}

/// A no-project family's folder for edits and its name: its first session's, however deep the
/// worker is, since a worker's project is its parent's (proposed, C70).
pub(crate) fn edits(data: &Path, root: &str) -> Option<(String, String)> {
    core::load(data, root)
        .ok()
        .map(|s| (s.cwd.clone(), core::share::title(&s)))
}

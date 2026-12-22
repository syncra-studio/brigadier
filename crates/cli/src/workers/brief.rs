//! What a worker is told after its brief: how its work lands, its lead's brief and the fixed line
//! [D3000, D3023]; and the lead's own brief, given with `start --brief` [archived-bench D72, D14].

use brigadier_core::{self as core, Spec, standing::BRIEF};
use serde_json::{Value, json};
use std::path::Path;
use std::{fs, io};

/// A lead's start: the worker's task with the lead's brief for the whole after it, as the start
/// reserves it, so a later brief never reaches it (a review's gets none). `--brief` gives a new one,
/// for this start and, once it went, the later ones; with no task it prints the one kept. With no
/// brief yet the start goes, with one line asking for it: never a gate [D72, NH D42, D14].
pub(super) fn lead(
    data: &Path,
    me: &str,
    task: &str,
    flags: &dyn Fn(&str) -> Option<String>,
    start: impl FnOnce(&str) -> Value,
) -> Value {
    let skip = flags("--reviewing").is_some() || flags("--retry").is_some();
    if !skip && let Some(no) = crate::relay::mockup::unpicked_build(data, me, task) {
        return json!({"ok": false, "error": no});
    }
    let Ok(spec) = core::load(data, me) else {
        return start(task);
    };
    let file = spec.dir.join(BRIEF);
    let given = flags("--brief").map(|b| b.trim().to_string());
    if let Some(b) = given.as_deref().filter(|_| task.trim().is_empty()) {
        let kept = fs::read_to_string(&file).unwrap_or_default();
        let shown = if kept.is_empty() {
            "No brief yet.\n"
        } else {
            kept.as_str()
        };
        return match b.is_empty() {
            true => json!({"ok": true, "brief": kept, "text": shown}),
            false => json!({"ok": false, "error": "--brief goes with the first worker's task."}),
        };
    }
    let given = given.filter(|b| !b.is_empty() && !skip);
    if let Some(b) = &given {
        let n = b.chars().count();
        if n > 2500 {
            return json!({"ok": false, "error": format!("The brief is {n} characters, the limit is 2,500: a line each.")});
        }
    }
    let kept = (given.clone())
        .or_else(|| fs::read_to_string(&file).ok())
        .filter(|b| !b.trim().is_empty());
    // Who works beside it now, so it keeps off their files from the start.
    let task = match (!skip).then(|| beside(data, me)).flatten() {
        Some(them) => format!("{}\n\n{them}", task.trim_end()),
        None => task.to_string(),
    };
    let mut reply = match kept.as_deref().filter(|_| !skip) {
        Some(b) => start(&format!(
            "{}\n\nYour lead's brief for the whole task, yours a part of it:\n{}",
            task.trim_end(),
            b.trim()
        )),
        None => start(&task),
    };
    if let Some(t) =
        (reply["text"].as_str()).filter(|_| kept.is_none() && !skip && reply["ok"] == true)
    {
        reply["text"] =
            format!("{t} No brief yet: give it with --brief on your next start.").into();
    }
    // Only a start that went keeps its brief: a refused one changes nothing.
    if let Some(b) = given.filter(|_| reply["ok"] == true)
        && let Err(e) = core::write_atomic(&file, format!("{b}\n").as_bytes())
    {
        let t = reply["text"].as_str().unwrap_or("");
        reply["text"] = format!("{t} The brief wasn't kept for later starts: {e}").into();
    }
    reply
}

/// How a worker lands its work: reviewed first [D385], committed on its branch for Brigadier's
/// merge queue to merge into `base` in `to` (`merge`), changed in `folder` directly with no
/// project (proposed, C70), or kept on its branch; a commit only if it changed files [D311].
/// Committed work may ask for its review [D46].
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
            format!(
                "If you changed files, commit them on your branch {branch}, in your own folder, when your work is done and right. Never run git in your lead's folder {}, and never merge: once your work is reviewed, Brigadier merges your branch into {base} by itself, one worker at a time. If it conflicts, you're asked to rebase onto {base} in your own folder. {ASK}",
                sh(to)
            )
        }
        (None, None) => {
            format!("If you changed files, commit them on your branch and don't merge it. {ASK}")
        }
    }
}

/// The lead `me`'s workers at work now, their branches and the files they touch, at most 8 of
/// each: none when it has none.
fn beside(data: &Path, me: &str) -> Option<String> {
    let busy = super::working(data, me);
    let lines: Vec<String> = (super::records(data, me).into_iter())
        // A reviewer works on no branch of its own.
        .filter(|r| r.review.is_null() && busy.contains(&r.wid))
        .filter(|r| !super::skill::helper_of(data, me, &r.wid))
        .take(8)
        .map(|r| {
            let t = super::overlap::touched(data, &r.wid).unwrap_or_default();
            let mut files: Vec<&str> = t.files.iter().take(8).map(String::as_str).collect();
            if t.files.len() > 8 {
                files.push("…");
            }
            let on = match (t.branch.is_empty(), files.is_empty()) {
                (true, _) => String::new(),
                (false, true) => format!(" on {}, no files changed yet", t.branch),
                (false, false) => format!(" on {}, changing {}", t.branch, files.join(", ")),
            };
            format!("- {} ({}){on}", r.title, r.wid)
        })
        .collect();
    (!lines.is_empty()).then(|| {
        format!(
            "Working beside you now; keep off their files, or tell your lead if you can't:\n{}",
            lines.join("\n")
        )
    })
}

/// The author's ask: it may add a review, never waive one [beat-competitors D46].
const ASK: &str = "If your work needs a review its files may not show, run `brigadier start --reviewing session` once it's committed, or end your last message with the line `Review: wanted — <why>`.";

/// `s` as one shell word: as is when plain, else single-quoted ("Application Support") [D309].
pub(super) fn sh(s: &str) -> String {
    let plain = |c: char| c.is_ascii_alphanumeric() || "_./:@%+=,-".contains(c);
    match !s.is_empty() && s.chars().all(plain) {
        true => s.into(),
        false => format!("'{}'", s.replace('\'', "'\\''")),
    }
}

/// A command's words as one line for its shell: a word with a space in it stays one word, unless
/// it's the command's start and no file's path, as in `'pnpm dev --port $PORT'`.
pub(crate) fn shell_line(words: &[String]) -> String {
    let word = |(i, w): (usize, &String)| {
        let typed = !w.contains(char::is_whitespace) || (i == 0 && !Path::new(w).exists());
        match (typed, cfg!(windows)) {
            (true, _) => w.clone(),
            (false, true) => format!("\"{w}\""),
            (false, false) => sh(w),
        }
    };
    let words: Vec<String> = words.iter().enumerate().map(word).collect();
    words.join(" ")
}

/// Proposed: the line every worker gets after its brief, its lead and how its work lands; the rest
/// is its standing text [D3000, D3023, D59]; `land`, how its work
/// lands (`land_line`). `root`: the family's first session, where the user's own words are,
/// however deep it is.
pub(super) fn fixed_line(parent: &str, pid: &str, root: &str, land: &str, asked: &Value) -> String {
    let words = format!("`brigadier read {root} --user` has the user's own words.");
    // A board agent lands nothing, and the board keeps its server while it's needed.
    match asked["board"].is_null() {
        true => format!(
            "You're a worker for {parent} ({pid}). {land} {words} What you leave running ends when you finish."
        ),
        false => format!("You're a worker for {parent} ({pid}). {words}"),
    }
}

/// A no-project family's folder for edits and its name: its first session's, however deep the
/// worker is, since a worker's project is its parent's (proposed, C70).
pub(crate) fn edits(data: &Path, root: &str) -> Option<(String, String)> {
    core::load(data, root)
        .ok()
        .map(|s| (s.cwd.clone(), core::share::title(&s)))
}

/// Every message text 4.3 sends goes through here, so wave 3's message payload changes it in one
/// place: a worker's brief, as its parent's (`send`), and a result into its parent (`core::send`).
pub(super) fn say(data: &Path, id: &str, text: &str, cid: &str) -> io::Result<Value> {
    crate::run(data, &["send", id, text, "--cid", cid].map(String::from))
}

/// The same for a result into its parent: under its own id, with the parent's idle guard in
/// `call`, and its origin naming the worker and how it ended.
pub(super) fn say_result(
    spec: &Spec,
    f: &core::fold::Fold,
    child: core::Running,
    call: core::Call,
    id: &str,
    origin: &str,
    text: &str,
) -> Value {
    let msg = core::message::Message::plain(text);
    let spec = &crate::routing::told(&core::data_of(spec), spec);
    core::send(spec, f, child, call, id, origin, &msg, None, None)
}

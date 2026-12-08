//! `brigadier instructions`: the user's global rule files and the project's, which a naked agent
//! doesn't load itself, printed whole for it to follow [D58, D64]. It runs in the caller's own
//! shell: its folder, and its CLI's home as its launch set it (an added account's) [D51].

use brigadier_core::adapters::home_path;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// An `@path` a rule file names is part of it, as Claude Code reads it; this many files deep.
const HOPS: usize = 5;

/// Whole, never capped: a rule isn't cut to fit a limit.
pub fn run(args: &[String]) -> Value {
    if args.iter().any(|a| a == "--help") {
        return json!({"ok": true, "text": super::spec("instructions").map_or("", |s| s.0)});
    }
    let cwd = std::env::current_dir().unwrap_or_default();
    let mut seen: Vec<(PathBuf, String)> = vec![];
    let mut text = String::new();
    for (head, list) in [
        ("The user's global rules", global()),
        ("Project rules", project(&cwd)),
    ] {
        for f in list {
            add(&mut text, &mut seen, head, &f, HOPS);
        }
    }
    let session = std::env::var_os(brigadier_core::agent::SESSION).map(PathBuf::from);
    let offer = session.as_deref().and_then(crate::offer::line);
    let check = session.as_deref().and_then(check);
    if args.iter().any(|a| a == "--json") {
        let files: Vec<Value> = (seen.iter())
            .map(|(path, words)| json!({"path": path, "text": words}))
            .collect();
        return json!({"ok": true, "files": files, "offer": offer.map(|o| o.trim().to_string()),
            "check": check.map(|c| c.trim().to_string())});
    }
    if text.is_empty() {
        text = "No rule files: the user has no global rules and this project none.\n".into();
    }
    text.extend(check);
    text.extend(offer);
    json!({"ok": true, "text": text})
}

/// A lead's brief before its workers start [archived-bench D72] and its check before it reports
/// [D55]: here, as lead.txt has no bytes left (O17).
fn check(session: &Path) -> Option<String> {
    let id = session.file_name()?.to_str()?;
    // A worker or a reviewer has its link; only a lead reports to the user.
    (!session.join("worker.json").exists()).then(|| {
        format!(
            "\nBefore you tell the user where something stands (a worker, a review, a card, the work, a decision), check what you report on now: `brigadier read {id} --note`, `brigadier sessions` or git, whichever shows it; memory and old notes go stale.\nBefore your first `brigadier start` for a task, write its brief with `brigadier brief \"…\"`: the goal, the rules that bind it, the riskiest part and how each ask will be checked, a line each. Then hold your report to it: a thing passes or works only where a Checks line, a review line or a run of your own shows it.\n"
        )
    })
}

/// Claude Code's (its account's home first), Codex's and OpenCode's.
fn global() -> Vec<PathBuf> {
    let home =
        |var: &str, dir: &str| std::env::var_os(var).map_or_else(|| home_path(dir), PathBuf::from);
    vec![
        home("CLAUDE_CONFIG_DIR", ".claude").join("CLAUDE.md"),
        home_path(".claude/CLAUDE.md"),
        home("CODEX_HOME", ".codex").join("AGENTS.md"),
        home_path(".config/opencode/AGENTS.md"),
    ]
}

/// The project's, from its repo root down to `cwd`.
fn project(cwd: &Path) -> Vec<PathBuf> {
    let root = (cwd.ancestors())
        .find(|d| d.join(".git").exists())
        .unwrap_or(cwd);
    let mut dirs: Vec<&Path> = cwd
        .ancestors()
        .take_while(|d| d.starts_with(root))
        .collect();
    dirs.reverse();
    (dirs.iter())
        .flat_map(|d| ["CLAUDE.md", "AGENTS.md"].map(|n| d.join(n)))
        .collect()
}

/// One file under its heading, once by path and by words, then each existing `@path` it names.
fn add(text: &mut String, seen: &mut Vec<(PathBuf, String)>, head: &str, f: &Path, hops: usize) {
    let Ok(words) = std::fs::read_to_string(f) else {
        return;
    };
    let real = f.canonicalize().unwrap_or_else(|_| f.into());
    if words.trim().is_empty() || seen.iter().any(|(p, w)| *p == real || *w == words) {
        return;
    }
    *text += &format!("## {head} ({})\n\n{}\n\n", f.display(), words.trim());
    seen.push((real, words.clone()));
    if hops == 0 {
        return;
    }
    let dir = f.parent().unwrap_or(Path::new("/"));
    for named in words.split_whitespace().filter_map(|w| w.strip_prefix('@')) {
        let named = named.trim_end_matches([',', '.', ';', ':', ')']);
        let path = match named.strip_prefix("~/") {
            Some(rest) => home_path(rest),
            None => dir.join(named),
        };
        if path.is_file() {
            add(text, seen, head, &path, hops - 1);
        }
    }
}

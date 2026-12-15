//! `brigadier instructions`: the user's global rule files and the project's, which a naked agent
//! doesn't load itself, printed whole for it to follow [D58, D64]. It runs in the caller's own
//! shell: its folder, and its CLI's home as its launch set it (an added account's) [D51].

use brigadier_core::{self as core, adapters::home_path};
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
    // A project's session in a scratch folder of its own has its project's.
    let apart = std::env::var_os(core::agent::SESSION)
        .and_then(|dir| core::load(&core::data_dir(), Path::new(&dir).file_name()?.to_str()?).ok())
        .map(|spec| core::standing::rules::home(&spec))
        .filter(|(_, native)| !native);
    let cwd = apart.map_or(cwd, |(folder, _)| folder);
    let mut seen: Vec<(PathBuf, String)> = vec![];
    let mut text = String::new();
    // Each as its Configuration switch says, as at launch [D26].
    for (head, key, list) in [
        ("The user's global rules", "global_rules", global()),
        ("Project rules", "project_rules", project(&cwd)),
    ] {
        for f in list.iter().filter(|_| brigadier_core::writer::switch(key)) {
            add(&mut text, &mut seen, head, f, HOPS);
        }
    }
    if args.iter().any(|a| a == "--json") {
        let files: Vec<Value> = (seen.iter())
            .map(|(path, words)| json!({"path": path, "text": words}))
            .collect();
        return json!({"ok": true, "files": files});
    }
    if text.is_empty() {
        text = "No rule files: the user has no global rules and this project none.\n".into();
    }
    json!({"ok": true, "text": text})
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
        home("GEMINI_HOME", ".gemini").join("AGENTS.md"),
        home("GEMINI_HOME", ".gemini").join("GEMINI.md"),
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
        .flat_map(|d| ["CLAUDE.md", "AGENTS.md", "GEMINI.md"].map(|n| d.join(n)))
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
    // A link out of a worktree reads beside the main checkout [D11].
    for named in words.split_whitespace().filter_map(|w| w.strip_prefix('@')) {
        let named = named.trim_end_matches([',', '.', ';', ':', ')']);
        if let Some((path, _)) = brigadier_core::standing::rules::link(f, named) {
            add(text, seen, head, &path, hops - 1);
        }
    }
}

//! `brigadier instructions`: the user's global rule files and the project's, which a naked agent
//! doesn't load itself, printed whole for it to follow [D58, D64]. It runs in the caller's own
//! shell: its folder, and its CLI's home as its launch set it (an added account's) [D51].

use brigadier_core::{
    self as core,
    adapters::Adapter,
    standing::rules::{Rule, gather},
};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// Where the rules the user wrote for every agent are.
const BOX: &str = "Settings › Behavior";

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
    let data = core::data_dir();
    let all = core::adapters::all();
    let on = |a: &&dyn Adapter| crate::settings::enabled(&data, a.name());
    let global = (all.iter().copied().filter(on))
        .flat_map(|a| a.user_rules())
        .collect();
    // The project's, from its repo root down: in each folder, a file of each global one's name.
    let names: Vec<PathBuf> = all.iter().flat_map(|a| a.user_rules()).collect();
    let mut dirs: Vec<&Path> = core::adapters::up_to_repo(&cwd).collect();
    dirs.reverse();
    let project = (dirs.iter())
        .flat_map(|d| names.iter().filter_map(|f| Some(d.join(f.file_name()?))))
        .collect();
    let mut files: Vec<Value> = vec![];
    let mut text = String::new();
    // What the user wrote for every agent in Settings › Behavior comes first.
    let own = core::standing::own_rules();
    if let Some(rules) = &own {
        text += &format!("## The user's global rules ({BOX})\n\n{rules}\n\n");
        files.push(json!({"path": BOX, "text": rules}));
    }
    // Each as its Behavior switch says, as at launch [D26], and each file once.
    let mut seen: Vec<Rule> = vec![];
    for (head, key, picks) in [
        ("The user's global rules", "global_rules", global),
        ("Project rules", "project_rules", project),
    ] {
        if !core::writer::switch(key) {
            continue;
        }
        let picks: Vec<_> = Vec::into_iter(picks).map(|p| (p, false)).collect();
        for r in gather(&picks, &|_| false) {
            let words = r.text.trim();
            if own.as_deref() == Some(words)
                || seen.iter().any(|s| s.path == r.path || s.text == r.text)
            {
                continue;
            }
            text += &format!("## {head} ({})\n\n{words}\n\n", r.path.display());
            files.push(json!({"path": r.path, "text": r.text}));
            seen.push(r);
        }
    }
    if args.iter().any(|a| a == "--json") {
        return json!({"ok": true, "files": files});
    }
    if text.is_empty() {
        text = "No rule files: the user has no global rules and this project none.\n".into();
    }
    json!({"ok": true, "text": text})
}

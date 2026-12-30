//! The user's rule files at launch [D11]: each adapter names the files its CLI picks (global, then
//! the project's from its root down to the agent's folder) and whether it loads each itself;
//! Brigadier adds the rest, with every `@` link they name, each file once and whole, so no agent
//! step or prose line is needed for them and a renewal brings them back by itself.

use std::path::{Path, PathBuf};

/// An `@path` a rule file names is part of it; this many files deep.
const HOPS: usize = 5;

/// One rule file: where it is, its words, and whether the agent's CLI loads it by itself.
pub struct Rule {
    pub path: PathBuf,
    pub text: String,
    pub native: bool,
}

/// The folder a session's project rules and skills are read from, and whether its CLI works there,
/// so loads its own itself: in a scratch folder of its own, the project's folder, which it doesn't.
pub fn home(spec: &crate::Spec) -> (PathBuf, bool) {
    let project = (spec.project.as_deref())
        .filter(|_| crate::share::apart(spec))
        .and_then(|id| crate::projects::get(&crate::data_of(spec), id).ok());
    match project {
        Some(p) => (p.folder.into(), false),
        None => ((&spec.cwd).into(), true),
    }
}

/// Each folder's first file of `names` that is there, from the repo root holding `cwd` down to it;
/// outside a repo, only `cwd`'s own.
pub fn project(cwd: &Path, names: &[&str]) -> Vec<PathBuf> {
    let mut dirs: Vec<&Path> = cwd.ancestors().collect();
    let top = dirs.iter().position(|d| d.join(".git").exists());
    dirs.truncate(top.map_or(1, |t| t + 1));
    let first = |d: &&Path| names.iter().map(|n| d.join(n)).find(|p| p.is_file());
    dirs.iter().rev().filter_map(first).collect()
}

/// The repo root holding `cwd`, as its real path, else `cwd`.
pub fn root(cwd: &Path) -> PathBuf {
    let top = cwd
        .ancestors()
        .find(|d| d.join(".git").exists())
        .unwrap_or(cwd);
    top.canonicalize().unwrap_or_else(|_| top.into())
}

/// `picks` (a file, and whether the CLI loads it itself) and the files they link, each once by
/// path and by words. `follows(link)` says whether the CLI loads a link it can reach where it is
/// written; one reached only through the main checkout never is.
pub fn gather(picks: &[(PathBuf, bool)], follows: &dyn Fn(&Path) -> bool) -> Vec<Rule> {
    let mut out: Vec<Rule> = vec![];
    for (path, native) in picks {
        add(&mut out, path, *native, follows, HOPS);
    }
    out
}

fn add(out: &mut Vec<Rule>, f: &Path, native: bool, follows: &dyn Fn(&Path) -> bool, hops: usize) {
    let Ok(text) = std::fs::read_to_string(f) else {
        return;
    };
    let real = f.canonicalize().unwrap_or_else(|_| f.into());
    if text.trim().is_empty() || out.iter().any(|r| r.path == real || r.text == text) {
        return;
    }
    let named: Vec<String> = (text.split_whitespace())
        .filter_map(|w| w.strip_prefix('@'))
        .map(|n| n.trim_end_matches([',', '.', ';', ':', ')']).to_string())
        .collect();
    out.push(Rule {
        path: real,
        text,
        native,
    });
    if hops == 0 {
        return;
    }
    for n in named {
        if let Some((path, as_written)) = link(f, &n) {
            // A file the CLI skipped isn't read for links either.
            let real = path.canonicalize().unwrap_or_else(|_| path.clone());
            add(
                out,
                &path,
                native && as_written && follows(&real),
                follows,
                hops - 1,
            );
        }
    }
}

/// Where `@named` in rule file `f` points, and whether it is there as written. A link that leaves
/// a worktree (`@../other/RULES.md`) points past the session's folder: it is read from the same
/// place beside the main checkout, where its author meant it.
pub fn link(f: &Path, named: &str) -> Option<(PathBuf, bool)> {
    let dir = f.parent().unwrap_or(Path::new("/"));
    let path = match named.strip_prefix("~/") {
        Some(rest) => brigadier_frames::system::home_path(rest),
        None => dir.join(named),
    };
    if path.is_file() {
        return Some((path, true));
    }
    let top = (dir.ancestors()).find(|d| d.join(".git").exists())?;
    let main = crate::projects::root(top).filter(|m| m.as_path() != top)?;
    let there = main.join(dir.strip_prefix(top).ok()?).join(named);
    there.is_file().then_some((there, false))
}

/// The files its CLI doesn't load itself, each under its path, for the launch text.
pub fn text(rules: &[Rule]) -> String {
    let added: Vec<String> = (rules.iter().filter(|r| !r.native))
        .map(|r| format!("## {}\n\n{}", r.path.display(), r.text.trim()))
        .collect();
    match added.is_empty() {
        true => String::new(),
        false => format!(
            "\n\nThe user's rule files; follow them as if written here:\n\n{}",
            added.join("\n\n")
        ),
    }
}

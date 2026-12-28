//! A worker's guard, the same in every agent: git commands that destroy work (a forced push,
//! `reset --hard`, `clean -f`, a whole-tree checkout or restore, another branch's `-D`) and any
//! change to a worktree not its own (its lead's, a sibling's, the main checkout) are refused. It
//! commits on its own branch; Brigadier lands it.

use super::{BODY, redirection, scan};
use serde_json::Value;
use std::cell::RefCell;
use std::path::{Path, PathBuf};

/// What a worker may change and what it mustn't: its own folders, and the rest of its sessions'
/// folders, its lead's checkout and its project's main one.
struct Bounds {
    dir: PathBuf,
    cwd: PathBuf,
    own: Vec<PathBuf>,
    others: Vec<PathBuf>,
}

/// Git's commands that only read, wherever they run.
const READS: [&str; 26] = [
    "log",
    "show",
    "diff",
    "status",
    "rev-parse",
    "rev-list",
    "ls-files",
    "ls-tree",
    "cat-file",
    "blame",
    "grep",
    "describe",
    "merge-base",
    "shortlog",
    "name-rev",
    "for-each-ref",
    "show-ref",
    "diff-tree",
    "diff-index",
    "diff-files",
    "count-objects",
    "help",
    "version",
    "check-ignore",
    "whatchanged",
    "show-branch",
];
/// Programs that change each path they're given, and those that change only the last; PowerShell's
/// and cmd's too, as Windows reads them (any case).
#[rustfmt::skip]
const CHANGES_ALL: [&str; 24] = [
    "rm", "rmdir", "unlink", "touch", "truncate", "chmod", "chown", "mkdir", "tee", "mv", "shred",
    "set-content", "add-content", "out-file", "remove-item", "move-item", "new-item", "del", "erase",
    "rd", "ri", "mi", "move", "ni",
];
const CHANGES_LAST: [&str; 7] = ["cp", "ln", "rsync", "install", "ditto", "copy-item", "copy"];

/// Why the tool call in `input` (its shell `command`, or a file it writes) is refused to the
/// worker of session `session`, run in `cwd` (else its worktree). None for any other session.
pub fn refused(
    input: &Value,
    command: &str,
    session: Option<&Path>,
    cwd: Option<&Path>,
) -> Option<String> {
    let b = bounds(session?, cwd)?;
    let here = RefCell::new(b.cwd.clone());
    let found = |file: &str, words: std::vec::IntoIter<String>| {
        let words: Vec<String> = words.filter(|w| !w.starts_with(BODY)).collect();
        let at = here.borrow().clone();
        if file == "cd" {
            // Past its options (`-P`, `-L`, `-e`, `-@`) and `--`, its folder.
            let to = match words.iter().position(|w| w == "--") {
                Some(end) => words.get(end + 1),
                None => (words.iter()).find(|w| w.len() < 2 || !w.starts_with('-')),
            };
            *here.borrow_mut() = to.and_then(|w| path(&at, w)).unwrap_or(at);
            return None;
        }
        (file == "git")
            .then(|| b.git(&at, &words))
            .flatten()
            .or_else(|| b.changes(&at, file, &words))
    };
    // Each part's redirections, a nested shell's too, and a lone or leading one.
    let writes = |_: &str, words: std::vec::IntoIter<String>| {
        let words: Vec<String> = words.collect();
        let wrote = redirected(&here.borrow(), &words).find(|p| b.other(p));
        wrote.map(|p| b.outside(&p))
    };
    let shell = (!command.is_empty())
        .then(|| scan(command, &found, Some(&writes), 0, cfg!(windows)))
        .flatten();
    shell.or_else(|| {
        let tool = input["tool_name"].as_str().unwrap_or_default();
        (files(tool, input).into_iter())
            .filter_map(|f| path(&b.cwd, &f))
            .find(|p| b.other(p))
            .map(|p| b.outside(&p))
    })
}

/// The folders the worker of session `session` mustn't change that hold none of its own, for a
/// rule that can't carve its own out (Claude's deny rules).
pub fn fenced(session: &Path) -> Vec<PathBuf> {
    let Some(b) = bounds(session, None) else {
        return vec![];
    };
    let mine = |o: &PathBuf| b.own.iter().any(|w| w.starts_with(o));
    b.others.into_iter().filter(|o| !mine(o)).collect()
}

fn bounds(session: &Path, cwd: Option<&Path>) -> Option<Bounds> {
    let link: Value =
        serde_json::from_slice(&std::fs::read(session.join("worker.json")).ok()?).ok()?;
    let sessions = session.parent()?;
    let data = sessions.parent()?;
    let spec = crate::load(data, &session.file_name()?.to_string_lossy()).ok()?;
    let lead = (link["parent"].as_str()).and_then(|p| crate::load(data, p).ok());
    let repo = (spec.project.as_deref()).and_then(|p| crate::projects::get(data, p).ok());
    let mut own = vec![spec.dir.clone(), PathBuf::from(&spec.cwd)];
    own.extend(
        crate::background::writable(&spec)
            .into_iter()
            .map(PathBuf::from),
    );
    let others = [sessions.to_path_buf()].into_iter();
    let others = others.chain(lead.map(|l| PathBuf::from(l.cwd)));
    let others = others.chain(repo.map(|r| PathBuf::from(r.folder)));
    Some(Bounds {
        cwd: cwd.map_or_else(|| PathBuf::from(&spec.cwd), Path::to_path_buf),
        own: own.iter().map(|p| real(p)).collect(),
        others: others.map(|p| real(&p)).collect(),
        dir: spec.dir,
    })
}

impl Bounds {
    /// Whether `p` is in another's worktree, not in one of its own folders.
    fn other(&self, p: &Path) -> bool {
        let p = real(p);
        !self.own.iter().any(|o| p.starts_with(o)) && self.others.iter().any(|o| p.starts_with(o))
    }

    fn outside(&self, p: &Path) -> String {
        format!(
            "Refused: {} is in a worktree not yours (your lead's, a sibling's or the main checkout). A worker changes only its own, {}; commit there and Brigadier lands it.",
            p.display(),
            self.cwd.display()
        )
    }

    /// A git command that destroys work, or changes a worktree not its own.
    fn git(&self, here: &Path, words: &[String]) -> Option<String> {
        let (mut at, mut i) = (here.to_path_buf(), 0);
        while let Some(w) = words.get(i).filter(|w| w.starts_with('-')) {
            let value = |v: Option<&String>| v.and_then(|v| path(&at, v));
            match w.as_str() {
                "-C" | "--git-dir" | "--work-tree" => at = value(words.get(i + 1)).unwrap_or(at),
                "-c" | "--namespace" | "--config-env" | "--exec-path" => {}
                w => {
                    let set = (w.strip_prefix("--git-dir=")).or(w.strip_prefix("--work-tree="));
                    let set = set.or(w.strip_prefix("-C").filter(|v| !v.is_empty()));
                    at = set.and_then(|v| path(&at, v)).unwrap_or(at);
                    i += 1;
                    continue;
                }
            }
            i += 2;
        }
        let sub = words.get(i)?.as_str();
        let args = &words[i + 1..];
        let short = |c: char| {
            (args.iter()).any(|a| a.starts_with('-') && !a.starts_with("--") && a.contains(c))
        };
        let long = |l: &str| (args.iter()).any(|a| a == l || a.starts_with(&format!("{l}=")));
        let named = || args.iter().filter(|a| !a.starts_with('-'));
        let whole = || {
            named().any(|a| matches!(a.as_str(), "." | "./" | "*" | ":" | ":/" | ":/*" | ":(top)"))
        };
        let wrecks = match sub {
            "push" => {
                short('f')
                    || long("--force")
                    || long("--mirror")
                    || named().any(|a| a.starts_with('+'))
            }
            "reset" => long("--hard"),
            "clean" => short('f') || long("--force"),
            "checkout" => short('f') || long("--force") || whole(),
            "switch" => short('f') || long("--force") || long("--discard-changes"),
            "restore" => {
                let tree = long("--worktree") || short('W') || !(long("--staged") || short('S'));
                whole() && tree
            }
            "stash" => args.first().is_some_and(|a| a == "clear"),
            "branch" => {
                let force = args.iter().any(|a| a == "-D")
                    || (short('d') || long("--delete")) && (short('f') || long("--force"));
                let mine = crate::worktrees::branch(&self.dir).ok().flatten();
                force && named().any(|n| Some(n) != mine.as_ref())
            }
            _ => false,
        };
        if wrecks {
            return Some(format!(
                "Refused: `git {sub}` this way destroys work nobody can get back (a forced push, `reset --hard`, `clean -f`, a whole-tree checkout or restore, `stash clear`, another branch's `-D`). Commit what you have on your own branch; Brigadier lands it."
            ));
        }
        let reads = READS.contains(&sub)
            || match sub {
                "branch" | "tag" => args.iter().all(|a| {
                    matches!(
                        a.as_str(),
                        "-a" | "-r" | "-v" | "-vv" | "-l" | "--list" | "--all" | "--show-current"
                    ) || a.starts_with("--contains")
                        || a.starts_with("--merged")
                        || a.starts_with("--format")
                }),
                "config" => args
                    .iter()
                    .any(|a| a.starts_with("--get") || a == "--list" || a == "-l"),
                "worktree" | "reflog" => args
                    .first()
                    .is_none_or(|a| matches!(a.as_str(), "list" | "show")),
                // A bare `git stash` is `git stash push`.
                "stash" => args
                    .first()
                    .is_some_and(|a| matches!(a.as_str(), "list" | "show")),
                "remote" => args
                    .first()
                    .is_none_or(|a| matches!(a.as_str(), "-v" | "show" | "get-url")),
                _ => false,
            };
        if !reads && self.other(&at) {
            return Some(format!(
                "Refused: `git {sub}` in {} changes a worktree not yours (your lead's, a sibling's or the main checkout). Don't run git in your lead's folder: commit on your own branch, in {}, and Brigadier merges it into your lead's automatically once you finish.",
                at.display(),
                self.cwd.display()
            ));
        }
        // What it names to remove, move or restore: a worktree, or files in one.
        let names = !reads && matches!(sub, "worktree" | "restore" | "checkout" | "rm" | "mv");
        (names.then(|| named().filter_map(|a| path(&at, a)).find(|p| self.other(p))))
            .flatten()
            .map(|p| self.outside(&p))
    }

    /// A program that changes a path it names in another's worktree.
    fn changes(&self, at: &Path, file: &str, words: &[String]) -> Option<String> {
        // The word after a lone redirection (`> f`, `< f`) is its file, not one it names.
        let mut after = false;
        let named: Vec<&String> = (words.iter())
            .filter(|w| {
                let target = std::mem::replace(&mut after, redirection(w) == Some(true));
                let switch = w.starts_with('-') || file == "copy" && w.starts_with('/'); // cmd's `/Y`
                !target && !switch && redirection(w).is_none()
            })
            .collect();
        let inplace = matches!(file, "sed" | "perl")
            && (words.iter())
                .any(|w| w == "--in-place" || w.starts_with("-i") || w.starts_with("-pi"));
        let changed: Vec<&String> = match file {
            f if CHANGES_ALL.contains(&f) || inplace => named,
            // PowerShell's copy names its target `-Destination` (or a prefix), wherever it stands.
            f if CHANGES_LAST.contains(&f) => (words.windows(2))
                .filter(|w| w[0].len() > 3 && "-destination".starts_with(&w[0].to_lowercase()))
                .map(|w| &w[1])
                .chain(named.last().copied())
                .collect(),
            _ => vec![],
        };
        (changed.into_iter())
            .filter_map(|w| path(at, w))
            .find(|p| self.other(p))
            .map(|p| self.outside(&p))
    }
}

/// The files a shell's words write by redirection (`> f`, `2>>f`, `&>f`).
fn redirected<'a>(at: &'a Path, words: &'a [String]) -> impl Iterator<Item = PathBuf> + 'a {
    (0..words.len()).filter_map(move |i| {
        let w = &words[i];
        let op = w.trim_start_matches(|c: char| c.is_ascii_digit() || c == '&');
        let target = match redirection(w)? {
            true if op.starts_with('>') && !op.contains('&') => words.get(i + 1)?.as_str(),
            false if op.starts_with('>') => op.trim_start_matches(['>', '|']),
            _ => return None,
        };
        if target.starts_with('&') {
            return None;
        }
        path(at, target)
    })
}

/// The files a write tool names: Claude's, OpenCode's and Antigravity's file (and the `locations`
/// ACP gives it), an MCP move's two, and those a patch (Codex's `apply_patch`, OpenCode's) adds, updates, moves or
/// deletes.
pub fn files(tool: &str, call: &Value) -> Vec<String> {
    let input = &call["tool_input"];
    let t = tool.to_lowercase();
    if ![
        "edit", "write", "patch", "replace", "create", "delete", "move",
    ]
    .iter()
    .any(|w| t.contains(w))
    {
        return vec![];
    }
    let keys = [
        "file_path",
        "filePath",
        "notebook_path",
        "path",
        "source",
        "destination",
        "TargetFile",
        "Path",
        "AbsolutePath",
    ];
    let mut all: Vec<String> = (keys.iter())
        .filter_map(|k| input[*k].as_str().map(String::from))
        .collect();
    let located = call["locations"].as_array().into_iter().flatten();
    all.extend(located.filter_map(|l| l["path"].as_str().map(String::from)));
    let patch = ["patchText", "patch", "input", "command"]
        .iter()
        .find_map(|k| input[*k].as_str());
    let marks = [
        "*** Add File: ",
        "*** Update File: ",
        "*** Delete File: ",
        "*** Move to: ",
    ];
    for line in patch.into_iter().flat_map(str::lines) {
        all.extend(
            marks
                .iter()
                .find_map(|m| line.strip_prefix(m))
                .map(|p| p.trim().to_string()),
        );
    }
    all
}

/// A word as a path from `at`: `~` the home folder, a glob its folder; none with an expansion.
fn path(at: &Path, word: &str) -> Option<PathBuf> {
    let word = &word[..word.find(['*', '?', '[']).unwrap_or(word.len())];
    if word.is_empty() || word.contains(['$', '`']) {
        return None;
    }
    let home = || std::env::home_dir().unwrap_or_default();
    Some(match word.strip_prefix("~/") {
        Some(rest) => home().join(rest),
        None if word == "~" => home(),
        None => at.join(word),
    })
}

/// `p` through its links, as far as it exists, then the rest as named.
pub fn real(p: &Path) -> PathBuf {
    let Some(near) = p.ancestors().find(|a| a.exists()) else {
        return p.to_path_buf();
    };
    let rest = p.strip_prefix(near).unwrap_or(Path::new(""));
    brigadier_frames::canonical(near)
        .unwrap_or_else(|_| near.into())
        .join(rest)
}

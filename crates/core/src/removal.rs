//! Whether a shell line only deletes inside the chat's own folders, so Brigadier can say yes for the
//! user on Full access. It reads the little shell it is certain of, the same in bash and zsh, and
//! anything else is a no: the user is asked, as before.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};

mod parse;

use parse::{Command, List, Piece, Word};

/// A word's text, each character with whether the shell reads it as its own syntax there.
type Text = Vec<(char, bool)>;

/// Whether every path `line` deletes is proven inside the session's temp folder or worktree, and
/// all else it runs is plainly harmless. `dir`: the session's folder; `cwd`: where the line runs.
/// Its log and records, beside those two, are never the agent's to delete.
pub fn inside(dir: &Path, line: &str, cwd: Option<&str>) -> bool {
    // shortcut: a Windows agent's shell names paths its own way, so there it always asks.
    if cfg!(windows) {
        return false;
    }
    let real = |p: PathBuf| p.canonicalize().ok();
    let tmp = real(crate::background::tmp(dir));
    // Only a worktree Brigadier keeps among its sessions, never the user's own checkout.
    let sessions = dir.parent().and_then(|p| p.canonicalize().ok());
    let tree = (crate::worktrees::folder(dir).and_then(real))
        .filter(|t| sessions.is_some_and(|s| t.starts_with(s)));
    let temp = crate::background::temp(dir).display().to_string();
    let mut look = Look {
        tmp,
        tree,
        deletes: false,
    };
    let scope = Scope {
        vars: HashMap::from([("TMPDIR".to_string(), temp)]),
        cwds: cwd
            .map(PathBuf::from)
            .filter(|c| c.is_absolute())
            .into_iter()
            .collect(),
    };
    let proven = parse::parse(line).and_then(|list| look.list(&list, &mut scope.clone()));
    proven.is_some() && look.deletes
}

/// Whether `line` has no word that deletes, or that runs text it doesn't show. A CLI's check for wide
/// deletes also asks about a line it only finds hard to read. What a script or program it runs does
/// isn't judged: on Full access they run unasked on their own.
pub fn unnamed(line: &str) -> bool {
    const NOT: &str = "rm rmdir rmtree rmsync unlink unlinksync rimraf shred trash del erase rd ri \
                       eval base64 clean";
    // As the shell joins a word: `r\m` and `r''m` are `rm`.
    let joined = line.replace("\\\n", "").replace(['\\', '\'', '"'], "");
    let joined = joined.to_lowercase();
    let names = |w: &str| NOT.split(' ').any(|n| n == w) || w.contains("delete");
    !line.contains("$'\\")
        && !joined.contains("remove-item")
        && !joined.split(|c: char| !c.is_alphanumeric()).any(names)
}

/// What a command runs with: the variables known for certain, and each folder it may be in.
#[derive(Clone, PartialEq)]
struct Scope {
    vars: HashMap<String, String>,
    cwds: Vec<PathBuf>,
}

struct Look {
    tmp: Option<PathBuf>,
    tree: Option<PathBuf>,
    /// A delete was seen.
    deletes: bool,
}

/// Names a shell gives its own meaning, so setting one may not do what it reads as.
const SPECIAL: [&str; 21] = [
    "ifs",
    "home",
    "pwd",
    "oldpwd",
    "env",
    "argv",
    "status",
    "options",
    "aliases",
    "commands",
    "functions",
    "builtins",
    "parameters",
    "random",
    "seconds",
    "lineno",
    "uid",
    "euid",
    "ppid",
    "shell",
    "_",
];

/// Every step gives `None` for what isn't proven.
impl Look {
    fn list(&mut self, list: &List, scope: &mut Scope) -> Option<()> {
        for chain in list {
            let mut own = scope.clone();
            // One sent to the background runs in a shell of its own.
            let scope = if chain.background {
                &mut own
            } else {
                &mut *scope
            };
            for (n, stages) in chain.pipelines.iter().enumerate() {
                for stage in stages {
                    // Only a chain's first command surely runs.
                    let mut own = scope.clone();
                    if stages.len() == 1 {
                        self.command(stage, scope, n == 0)?;
                        continue;
                    }
                    self.command(stage, &mut own, n == 0)?;
                    // zsh runs the last one in the shell itself, bash doesn't.
                    if own != *scope {
                        return None;
                    }
                }
            }
        }
        Some(())
    }

    fn command(&mut self, command: &Command, scope: &mut Scope, sure: bool) -> Option<()> {
        let words = match command {
            Command::Group(list) => return self.list(list, &mut scope.clone()),
            Command::Words(words) => words,
        };
        if assigned(&words[0]).is_some() {
            for word in words {
                let (name, value) = assigned(word)?;
                let known = name.to_lowercase();
                if !sure || known.contains("path") || SPECIAL.contains(&known.as_str()) {
                    return None;
                }
                let value = plain(value, scope)?;
                scope.vars.insert(name, value);
            }
            return Some(());
        }
        let (program, args) = (plain(&words[0], scope)?, &words[1..]);
        match program.as_str() {
            "rm" | "/bin/rm" | "rmdir" | "unlink" => {
                self.delete(args, scope, program.ends_with("rm"))
            }
            "cd" => self.cd(args, scope, sure),
            _ => harmless(&program, args, scope).then_some(()),
        }
    }

    /// shortcut: a relative folder is taken as one in the current folder, though an exported CDPATH
    /// could lead elsewhere; ask for those too if an agent's shell ever has one.
    fn cd(&self, args: &[Word], scope: &mut Scope, sure: bool) -> Option<()> {
        let [to] = args else { return None };
        let to = plain(to, scope)?;
        let up = (Path::new(&to).components()).any(|c| c == Component::ParentDir);
        if to.is_empty()
            || to.starts_with('-')
            || up
            || scope.cwds.is_empty() && !to.starts_with('/')
        {
            return None;
        }
        let mut into: Vec<PathBuf> = scope.cwds.iter().map(|c| c.join(&to)).collect();
        if to.starts_with('/') {
            into = vec![to.into()];
        }
        // One that may fail or not run leaves the later commands where they were, known or not.
        if !sure || self.deletes || !into.iter().all(|p| p.is_dir()) {
            if scope.cwds.is_empty() {
                return Some(());
            }
            into.append(&mut scope.cwds);
        }
        scope.cwds = into;
        Some(())
    }

    fn delete(&mut self, args: &[Word], scope: &Scope, flags: bool) -> Option<()> {
        let mut paths = vec![];
        for word in args {
            paths.extend(expand(word, scope)?);
        }
        let mut options = true;
        let mut named = false;
        for path in paths {
            let dashed = path.first().is_some_and(|(c, _)| *c == '-');
            if options && dashed {
                let flag: String = path.iter().map(|(c, _)| c).collect();
                options = flag != "--";
                let long = ["--", "--force", "--recursive", "--verbose"].contains(&flag.as_str());
                let short = flag.len() > 1 && flag[1..].chars().all(|c| "rRfdv".contains(c));
                if !(long || flags && short) {
                    return None;
                }
                continue;
            }
            // After a path, one rm reads a dash as a flag and another as a name.
            if dashed {
                return None;
            }
            (options, named) = (false, true);
            if path.starts_with(&[('/', false)]) {
                self.owns(Path::new("/"), &path)?;
            } else if scope.cwds.is_empty() {
                return None;
            }
            for cwd in scope.cwds.iter() {
                self.owns(cwd, &path)?;
            }
        }
        self.deletes = true;
        named.then_some(())
    }

    /// Whether `path`, from `cwd`, is something inside the temp folder or the worktree once every
    /// link and `..` on its way is followed: never either folder itself, nor a repository's records.
    fn owns(&self, cwd: &Path, path: &Text) -> Option<()> {
        let text: String = path.iter().map(|(c, _)| c).collect();
        let cut = text.rfind('/').map_or(0, |i| i + 1);
        let (over, last) = text.split_at(cut);
        // A pattern only in the last name, and never one that could match `..`.
        let at = over.chars().count();
        let pattern = path[at..].iter().any(|(_, active)| *active);
        let known = path[at..]
            .iter()
            .all(|(c, active)| !active || "*?[".contains(*c));
        if text.is_empty()
            || path[..at].iter().any(|(_, active)| *active)
            || pattern && (!known || last.starts_with('.'))
        {
            return None;
        }
        // Ending in a slash or a dot, it is the folder a link leads to, not the link.
        let whole = matches!(last, "" | "." | "..");
        let real = match whole {
            true => resolve(&cwd.join(&text))?,
            false => resolve(&cwd.join(over))?.join(last),
        };
        let within = |root: &Option<PathBuf>| {
            let rest = real.strip_prefix(root.as_ref()?).ok()?;
            let git = |c: Component| c.as_os_str().eq_ignore_ascii_case(".git");
            (rest.components().next().is_some() && !rest.components().any(git)).then_some(())
        };
        // A pattern over a repository's top folder takes the whole of it, as naming it would.
        if pattern && real.parent()?.join(".git").symlink_metadata().is_ok() {
            return None;
        }
        within(&self.tmp).or_else(|| {
            within(&self.tree).filter(|()| real.join(".git").symlink_metadata().is_err())
        })
    }
}

/// `path` with its links followed as the system does; names not there yet are kept as they are.
fn resolve(path: &Path) -> Option<PathBuf> {
    // Without a slash at its end, which would look past the link for what it leads to.
    let path: PathBuf = path.components().collect();
    if path.symlink_metadata().is_ok() {
        // A link to nothing fails here: what it leads to can't be known.
        return path.canonicalize().ok();
    }
    let name = match path.components().next_back()? {
        Component::Normal(name) => name,
        _ => return None,
    };
    Some(resolve(path.parent()?)?.join(name))
}

/// A `NAME=value` word's two halves.
fn assigned(word: &Word) -> Option<(String, &[Piece])> {
    let at = (word.iter()).position(
        |p| !matches!(p, Piece::Char(c, _, false) if c.is_ascii_alphanumeric() || *c == '_'),
    )?;
    let name: String = (word[..at].iter())
        .filter_map(|p| match p {
            Piece::Char(c, ..) => Some(*c),
            _ => None,
        })
        .collect();
    let named = name.starts_with(|c: char| !c.is_ascii_digit());
    (named && matches!(word[at], Piece::Char('=', _, false))).then(|| (name, &word[at + 1..]))
}

/// A word that is one plain text whatever shell reads it.
fn plain(word: &[Piece], scope: &Scope) -> Option<String> {
    let [one] = &expand(word, scope)?[..] else {
        return None;
    };
    (one.iter())
        .map(|(c, active)| (!active).then_some(*c))
        .collect()
}

/// The texts a word's variables and `{a,b}` make of it; `None` with a variable nothing here set.
fn expand(word: &[Piece], scope: &Scope) -> Option<Vec<Text>> {
    let mut all: Vec<Text> = vec![vec![]];
    for piece in word {
        let next: Vec<Text> = match piece {
            Piece::Char(c, active, _) => vec![vec![(*c, *active)]],
            Piece::Var { name, bare, quoted } => {
                let mut value = scope.vars.get(name)?.as_str();
                if *bare {
                    value = value.strip_suffix('/').unwrap_or(value);
                }
                // Outside quotes a space or a pattern in it would make other words of it.
                let safe = |c: char| c.is_alphanumeric() || "/._-+@%,:".contains(c);
                if value.is_empty() || !quoted && !value.chars().all(safe) {
                    return None;
                }
                vec![value.chars().map(|c| (c, false)).collect()]
            }
            Piece::Either(words) => {
                let mut each = vec![];
                for w in words {
                    each.extend(expand(w, scope)?);
                }
                each
            }
        };
        if all.len() * next.len() > 1000 {
            return None;
        }
        all = (all.iter())
            .flat_map(|a| next.iter().map(move |n| [a.as_slice(), n].concat()))
            .collect();
    }
    Some(all)
}

/// Whether a command beside the delete is one that plainly deletes nothing and changes nothing the
/// delete's paths depend on.
fn harmless(program: &str, args: &[Word], scope: &Scope) -> bool {
    // Each argument's text, or none for one with a variable not known here.
    let mut texts: Vec<Option<String>> = vec![];
    for word in args {
        match expand(word, scope) {
            Some(all) => texts.extend(
                (all.iter()).map(|text| Some(text.iter().map(|(c, _)| c).collect::<String>())),
            ),
            None => texts.push(None),
        }
    }
    let known: Option<Vec<&str>> = texts.iter().map(Option::as_deref).collect();
    match program {
        ":" | "true" | "echo" | "ls" | "pwd" | "cat" | "head" | "tail" | "wc" | "grep" | "cut"
        | "sleep" | "test" | "mkdir" => true,
        // Its `-v` sets a variable, as `wait -p` does.
        "printf" => {
            (texts.first()).is_some_and(|t| t.as_ref().is_some_and(|t| !t.starts_with('-')))
        }
        "wait" => args.is_empty(),
        "git" => known.is_some_and(|k| {
            let ours = [
                "status",
                "log",
                "show",
                "diff",
                "add",
                "commit",
                "rev-parse",
            ];
            (k.first().is_some_and(|sub| ours.contains(sub)))
                && !k
                    .iter()
                    .any(|a| a.starts_with("--ou") || a.starts_with("--am"))
        }),
        "cargo" => known.is_some_and(|k| match k.first() {
            Some(&"check") => true,
            Some(&"fmt") => k.contains(&"--check"),
            _ => false,
        }),
        "tsc" => known.is_some_and(|k| k == ["--noEmit"]),
        "npx" => known.is_some_and(|k| k == ["--no-install", "tsc", "--noEmit"]),
        "brigadier" => match texts.first() {
            Some(Some(sub)) if sub == "check" => {
                known.is_some_and(|k| k.len() == 2 && checks(k[1]))
            }
            Some(Some(sub)) => [
                "sessions",
                "read",
                "wait",
                "models",
                "help",
                "search",
                "show",
                "context",
                "browser",
                "instructions",
            ]
            .contains(&sub.as_str()),
            _ => false,
        },
        _ => false,
    }
}

/// Whether `brigadier check` is given one plain command, with no word that deletes or runs another.
/// What the project's own scripts do isn't judged: on Full access they run unasked on their own.
fn checks(command: &str) -> bool {
    const NOT: [&str; 20] = [
        "rm", "rmdir", "unlink", "rimraf", "shred", "find", "xargs", "eval", "exec", "sudo", "env",
        "sh", "bash", "zsh", "dd", "git", "trash", "del", "clean", "prune",
    ];
    let plain = |c: char| c.is_ascii_alphanumeric() || " /._-=:,@".contains(c);
    command.chars().all(plain)
        && !command
            .split([' ', '/', ':', '='])
            .any(|w| NOT.contains(&w) || w.contains("delete"))
}

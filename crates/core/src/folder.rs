//! A folder of repositories added as one project, as it is [D490, D494]: the agent gets a map, one
//! line per repository, and claims a repository with `brigadier repo <name>` before its first
//! change there, which makes that repository's branch and worktree for this session only.

use crate::git::{self, diff};
use crate::session::Chosen;
use crate::{Spec, data_of, projects, worktrees};
use serde_json::{Value, json};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

pub const KIND: &str = "folder";
/// Above this many repositories the map goes to `REPOS.md`, out of every turn [D494].
const INLINE: usize = 80;
/// A description's most characters.
const LINE: usize = 100;
/// The trigger, its bytes held by `scripts/limits` [D529, D544].
pub const RULE: &str = include_str!("standing/repos.txt");

fn err<T>(message: impl Into<String>) -> io::Result<T> {
    Err(io::Error::other(message.into()))
}

/// A new session's checkout: a folder chat's own empty folder, where the repos it claims go
/// [D494], else its worktree (`worktrees::ensure`).
pub fn ensure(
    spec: &Spec,
    project: &projects::Project,
    base: Option<&str>,
    title: &str,
    carry: bool,
) -> io::Result<()> {
    match project.kind == KIND {
        // In its session's folder, under its lock, as `worktrees::create`: never made again once a
        // delete (Remove project's) took it.
        true => {
            let _one = worktrees::lock(&spec.dir)?;
            match spec.dir.join("session.json").exists() {
                true => fs::create_dir_all(&spec.cwd),
                false => err("This chat is gone."),
            }
        }
        false => worktrees::ensure(spec, project, base, title, carry),
    }
}

/// A project folder's kind: `KIND` for one that is no repository itself, else none.
pub fn kind(folder: &Path) -> String {
    match projects::root(folder) {
        None => KIND.into(),
        Some(_) => String::new(),
    }
}

/// The folder project a session is in, if it is in one.
pub fn of(spec: &Spec) -> Option<projects::Project> {
    let p = projects::get(&data_of(spec), spec.project.as_deref()?).ok()?;
    (p.kind == KIND).then_some(p)
}

/// The repositories in `home`, each named by its path from there: a folder holding `.git`, up to
/// two levels down, past dot folders and `node_modules`, never inside another repository.
pub fn repos(home: &Path) -> Vec<String> {
    fn walk(dir: &Path, prefix: &str, depth: u8, out: &mut Vec<String>) {
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if name.starts_with('.')
                || name == "node_modules"
                || !e.file_type().is_ok_and(|t| t.is_dir())
            {
                continue;
            }
            let rel = match prefix {
                "" => name,
                p => format!("{p}/{name}"),
            };
            if e.path().join(".git").exists() {
                out.push(rel);
            } else if depth > 1 {
                walk(&e.path(), &rel, depth - 1, out);
            }
        }
    }
    let mut out = vec![];
    walk(home, "", 2, &mut out);
    out.sort();
    out
}

/// What a repository is, in one line: its package's description, else its README's first sentence.
fn described(repo: &Path) -> String {
    let read = |f: &str| fs::read_to_string(repo.join(f)).unwrap_or_default();
    let package = serde_json::from_str::<Value>(&read("package.json")).unwrap_or_default();
    let toml = ["Cargo.toml", "pyproject.toml"].iter().find_map(|f| {
        read(f).lines().find_map(|l| {
            let (k, v) = l.split_once('=')?;
            (k.trim() == "description").then(|| v.trim().trim_matches(['"', '\'']).to_string())
        })
    });
    let readme = || {
        let text = ["README.md", "readme.md", "README"].map(read).concat();
        let line = text.lines().map(str::trim).find(|l| {
            !l.is_empty() && !l.starts_with(['#', '!', '[', '<', '=', '-', '|', '`', '>'])
        });
        let line = line.unwrap_or_default();
        line.split_once(". ").map_or(line, |(s, _)| s).to_string()
    };
    let words = (package["description"].as_str().map(String::from))
        .filter(|d| !d.trim().is_empty())
        .or(toml.filter(|d| !d.is_empty()))
        .unwrap_or_else(readme);
    let words = words.split_whitespace().collect::<Vec<_>>().join(" ");
    match words.chars().count() > LINE {
        true => format!("{}…", words.chars().take(LINE - 1).collect::<String>()),
        false => words,
    }
}

/// A folder chat's part of the standing text: the trigger, then the map inline, or past `INLINE`
/// repositories a pointer to `REPOS.md` in its session folder. None outside a folder project.
pub fn standing(spec: &Spec) -> Option<String> {
    let home = PathBuf::from(of(spec)?.folder);
    let names = repos(&home);
    let lines: Vec<String> = (names.iter())
        .map(|n| match described(&home.join(n)) {
            d if d.is_empty() => format!("- {n}"),
            d => format!("- {n}: {d}"),
        })
        .collect();
    let list = format!("The repos in {}:\n{}", home.display(), lines.join("\n"));
    if names.len() <= INLINE {
        return Some(format!("{}\n{list}", RULE.trim()));
    }
    let file = spec.dir.join("REPOS.md");
    crate::write_atomic(&file, format!("{list}\n").as_bytes()).ok()?;
    let n = names.len();
    Some(format!(
        "{}\nIts {n} repos are listed in {}: read it first.",
        RULE.trim(),
        file.display()
    ))
}

/// The turn a claim was made in, kept apart from its snapshots [D3105].
const CLAIMED: &str = "claimed.json";

/// When a claim was made: the turn that made it, none outside a turn; None for a claim from
/// before this was kept, whose history is unknown.
pub fn claimed_in(rec: &Path) -> Option<Option<String>> {
    let v: Value = serde_json::from_slice(&fs::read(rec.join(CLAIMED)).ok()?).ok()?;
    Some(v["turn"].as_str().map(String::from))
}

/// Keeps the turn a claim was made in, none outside a turn.
pub fn mark(rec: &Path, turn: Option<&str>) -> io::Result<()> {
    crate::write_atomic(
        &rec.join(CLAIMED),
        &serde_json::to_vec(&json!({"turn": turn}))?,
    )
}

/// Where a session's claim of `name` keeps its record.
pub(crate) fn record(dir: &Path, name: &str) -> PathBuf {
    dir.join("repos").join(name)
}

/// The record folder of a repository session `id` claimed, refused for one it never claimed.
pub fn record_of(data: &Path, id: &str, name: &str) -> io::Result<PathBuf> {
    crate::check_id(id)?;
    let dir = crate::session_dir(data, id);
    (claims(&dir).into_iter())
        .find_map(|(n, rec)| (n == name).then_some(rec))
        .ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::NotFound,
                format!("This chat never claimed {name:?}."),
            )
        })
}

/// The worker's parent session folder, from its link.
pub(crate) fn parent(spec: &Spec) -> Option<PathBuf> {
    let link: Value = serde_json::from_slice(&fs::read(spec.dir.join("worker.json")).ok()?).ok()?;
    Some(spec.dir.parent()?.join(link["parent"].as_str()?))
}

/// `brigadier repo <name>`: the session's own worktree of that repository, made on its first call
/// on a branch of its own, from the parent's branch there for a worker whose parent has one
/// [D3000], else from the repository's current branch. Its folder, and a line when the parent's
/// uncommitted edits there aren't in it.
pub fn claim(spec: &Spec, name: &str) -> io::Result<String> {
    let Some(project) = of(spec) else {
        return err("This chat's project isn't a folder of repos, so it has no repos to claim.");
    };
    let home = PathBuf::from(&project.folder);
    if !repos(&home).iter().any(|n| n == name) {
        return err(format!(
            "No repo {name:?} in {}. Name it as your map does, by its path in that folder.",
            home.display()
        ));
    }
    // Held through the claim, as delete holds it: a claim never outlives its session.
    let _session = worktrees::lock(&spec.dir)?;
    let own = worktrees::path(&data_of(spec), &spec.id);
    if !spec.dir.join("session.json").exists() || crate::session::lifecycle(&spec.dir).0.is_some() {
        return err("This chat is archived or being deleted.");
    }
    if Path::new(&spec.cwd) != own {
        return err("This chat works in the folder itself, so it has no copies of its own.");
    }
    let rec = record(&spec.dir, name);
    if worktrees::made(&rec) {
        return Ok(worktrees::folder(&rec)
            .unwrap_or_default()
            .display()
            .to_string());
    }
    fs::create_dir_all(&rec)?;
    let from = parent(spec)
        .map(|p| record(&p, name))
        .filter(|p| worktrees::made(p));
    let base = from
        .as_deref()
        .and_then(|p| worktrees::branch(p).ok().flatten());
    let title = fs::read_to_string(spec.dir.join("title")).unwrap_or_default();
    let title = match title.trim() {
        "" => name.rsplit('/').next().unwrap_or(name),
        t => t,
    };
    let path = own.join(name);
    // A link the agent made in its folder must never send a copy elsewhere.
    fs::create_dir_all(path.parent().unwrap_or(&own))?;
    let parent = brigadier_frames::canonical(path.parent().unwrap_or(&own))?;
    if !parent.starts_with(brigadier_frames::canonical(&own)?) || path.is_symlink() {
        return err(format!(
            "{} isn't inside this chat's folder.",
            path.display()
        ));
    }
    let repo = projects::Project {
        folder: home.join(name).display().to_string(),
        ..project
    };
    let claimer = Spec {
        dir: rec.clone(),
        ..spec.clone()
    };
    // Two calls at once: the one that lost the record's lock gets the other's folder.
    let made = worktrees::create(&claimer, &repo, base.as_deref(), None, title, Some(&path));
    made.or_else(|e| worktrees::made(&rec).then_some(()).ok_or(e))?;
    mark(&rec, crate::rewind::claimed(spec, &rec).as_deref())?;
    let mut out = worktrees::folder(&rec)
        .unwrap_or(path)
        .display()
        .to_string();
    let dirty = (from.as_deref().and_then(worktrees::folder)).is_some_and(|f| {
        // No lock on an index its parent's own git may be using.
        let mut cmd = git::command(&f);
        cmd.env("GIT_OPTIONAL_LOCKS", "0")
            .args(["status", "--porcelain"]);
        brigadier_frames::system::run(&mut cmd, 30).is_ok_and(|o| !o.stdout.is_empty())
    });
    if dirty {
        out += "\nYour parent's uncommitted edits in this repo aren't in your copy.";
    }
    Ok(out)
}

/// The record folders of every repository the session claimed, by name.
pub fn claims(dir: &Path) -> Vec<(String, PathBuf)> {
    let root = dir.join("repos");
    let mut out = vec![];
    let mut walk = vec![root.clone()];
    while let Some(d) = walk.pop() {
        for e in fs::read_dir(&d).into_iter().flatten().flatten() {
            let p = e.path();
            if !e.file_type().is_ok_and(|t| t.is_dir()) {
                continue;
            }
            match p.join("worktree.json").is_file() {
                true => out.push((p.strip_prefix(&root).unwrap_or(&p).display().to_string(), p)),
                false => walk.push(p),
            }
        }
    }
    out.sort();
    out
}

/// Takes every claim's worktree away for delete, as `worktrees::delete` does a session's; the
/// branches with work that never landed, kept, as `repo branch`.
pub fn delete(dir: &Path, chosen: &Chosen) -> io::Result<Vec<String>> {
    let mut kept = vec![];
    for (name, rec) in claims(dir) {
        let drop = chosen.takes(&name);
        match worktrees::lock(&rec).and_then(|_one| worktrees::delete(&rec, drop)) {
            Ok(b) => kept.extend(b.map(|b| format!("{name} {b}"))),
            // One whose all goes never keeps the rest: what it left goes with the folder.
            Err(e) if drop => eprintln!("{}: {e}", rec.display()),
            Err(e) => return Err(e),
        }
    }
    Ok(kept)
}

/// Every repo of session `id`'s folder, for its card [D544, D341]: those it claimed first, each with
/// its target (`<id>@<repo>`), branch and line counts since it started; then
/// the folder's others on the branch checked out there. A claim whose copy can't be read is left out.
pub fn touched(data: &Path, id: &str) -> io::Result<Vec<Value>> {
    crate::check_id(id)?;
    let stop = AtomicBool::new(false);
    let spec = crate::load(data, id)?;
    let claimed = claims(&spec.dir);
    let mut out = vec![];
    for (name, rec) in &claimed {
        let Ok(checkout) = git::checkout(data, &git::Target::Repo(id, name)) else {
            continue;
        };
        let review = (worktrees::base(rec).and_then(|b| diff::since(&checkout, &b, &stop).ok()))
            .and_then(|since| diff::list(&checkout, diff::Scope::Branch(&since), &stop).ok())
            .unwrap_or_default();
        out.push(json!({"name": name, "target": format!("{id}@{name}"), "claimed": true,
            "changed": review["files"].as_array().is_some_and(|f| !f.is_empty()),
            "branch": worktrees::branch(rec).ok().flatten(), "added": review["insertions"].as_u64().unwrap_or(0),
            "removed": review["deletions"].as_u64().unwrap_or(0)}));
    }
    let home = PathBuf::from(of(&spec).map(|p| p.folder).unwrap_or_default());
    for name in repos(&home)
        .into_iter()
        .filter(|n| !claimed.iter().any(|(c, _)| c == n))
    {
        let head = git::read(
            &home.join(&name),
            &["symbolic-ref", "--quiet", "--short", "HEAD"],
            &stop,
        );
        let branch = head
            .ok()
            .map(|b| String::from_utf8_lossy(&b).trim().to_string());
        out.push(
            json!({"name": name, "claimed": false, "changed": false, "branch": branch,
            "added": 0, "removed": 0}),
        );
    }
    Ok(out)
}

/// A repo in folder project `id`, for the branch moves on it from a folder chat's card [D341].
pub fn repo_in(data: &Path, id: &str, repo: &str) -> io::Result<PathBuf> {
    let home = PathBuf::from(projects::get(data, id)?.folder);
    match repos(&home).iter().any(|n| n == repo) {
        true => Ok(home.join(repo)),
        false => err(format!("No repo {repo:?} in this folder.")),
    }
}

/// Whether the session is a folder chat [D494].
pub fn chat(spec: &Spec) -> bool {
    of(spec).is_some()
}

/// Whether `path` is in `home`, through links: the nearest folder of it that exists decides.
fn inside(home: &Path, path: &Path) -> bool {
    let home = brigadier_frames::canonical(home).unwrap_or_else(|_| home.into());
    let near = path.ancestors().find(|a| a.exists());
    near.and_then(|a| brigadier_frames::canonical(a).ok())
        .is_some_and(|a| a.starts_with(home))
}

/// Why a write to `paths`, from `cwd`, is refused to session `dir` in a folder chat [D494]: one is
/// in the folder itself, a repo's own checkout; its copies are in the session's folder.
pub fn edit_refused(paths: &[String], cwd: &Path, dir: &Path) -> Option<String> {
    let id = paths.first().and(dir.file_name())?.to_string_lossy();
    let spec = crate::load(dir.parent()?.parent()?, &id).ok()?;
    let home = of(&spec)?.folder;
    (paths.iter().any(|p| inside(Path::new(&home), &cwd.join(p)))).then(|| {
        format!("{home} holds the repos' own checkouts: never edit them there. Run `brigadier repo <name>` and edit your copy in the folder it prints.")
    })
}

/// Claude's edit hook: `edit_refused` at every level, for any tool that names a `file_path` too.
pub fn edit_hook(input: &Value, dir: &Path) -> Option<Value> {
    let tool = input["tool_name"].as_str().unwrap_or_default();
    let mut paths = crate::adapters::guard::worker::files(tool, input);
    let named = ["file_path", "notebook_path"].map(|k| input["tool_input"][k].as_str());
    paths.extend(named.into_iter().flatten().map(String::from));
    let why = edit_refused(&paths, Path::new(input["cwd"].as_str().unwrap_or("/")), dir)?;
    Some(json!({"hookSpecificOutput": {"hookEventName": "PreToolUse",
        "permissionDecision": "deny", "permissionDecisionReason": why}}))
}

/// The git folders of the repos the session claimed, which its copies' commits write to: Codex's
/// sandbox lets them be written [D494].
pub fn git_dirs(spec: &Spec) -> Vec<String> {
    let Some(p) = of(spec) else { return vec![] };
    (claims(&spec.dir).into_iter())
        .map(|(name, _)| {
            Path::new(&p.folder)
                .join(name)
                .join(".git")
                .display()
                .to_string()
        })
        .collect()
}

/// A folder chat's repos as its Files lists them [D776]: those it claimed first, then the folder's
/// others.
pub fn seen(data: &Path, id: &str) -> io::Result<Vec<String>> {
    let spec = crate::load(data, id)?;
    let project =
        of(&spec).ok_or_else(|| io::Error::other("This chat isn't on a folder of repos."))?;
    let claimed: Vec<String> = claims(&spec.dir).into_iter().map(|(n, _)| n).collect();
    let rest = repos(Path::new(&project.folder))
        .into_iter()
        .filter(|n| !claimed.contains(n));
    Ok(claimed.iter().cloned().chain(rest).collect())
}

/// The checkout Files reads `repo` in: the chat's claimed copy, else the repo itself in the folder,
/// only ever read [D776].
pub fn checkout_of(data: &Path, id: &str, repo: &str) -> io::Result<git::Checkout> {
    if record_of(data, id, repo).is_ok() {
        return git::checkout(data, &git::Target::Repo(id, repo));
    }
    let home = PathBuf::from(
        of(&crate::load(data, id)?)
            .map(|p| p.folder)
            .unwrap_or_default(),
    );
    match repos(&home).iter().any(|n| n == repo) {
        true => git::at(data, &home.join(repo)),
        false => err(format!("No repo {repo:?} in this chat's folder.")),
    }
}

/// `path` as `<repo>/<rest>`, the way the chat's own folder lays its copies out: the repo it's in,
/// the longest name that fits, and the rest ("" for the repo itself).
pub fn split<'a>(names: &'a [String], path: &'a str) -> io::Result<(&'a str, &'a str)> {
    (names.iter())
        .filter_map(|n| match path.strip_prefix(n.as_str())? {
            "" => Some((n.as_str(), "")),
            rest => Some((n.as_str(), rest.strip_prefix('/')?)),
        })
        .max_by_key(|(n, _)| n.len())
        .ok_or_else(|| io::Error::other(format!("{path} isn't in one of this chat's repos.")))
}

/// A folder chat's Files tree [D776]: its repos, as `repos`, and the files of those in `open` as
/// `files::list` gives them, each path under its repo's name.
pub fn files(data: &Path, id: &str, open: &[String], stop: &AtomicBool) -> io::Result<Value> {
    let names = seen(data, id)?;
    let (mut files, mut ignored, mut truncated) = (vec![], vec![], false);
    let (mut marks, mut folders) = (serde_json::Map::new(), serde_json::Map::new());
    let open: Vec<&String> = open.iter().filter(|n| names.contains(n)).collect();
    // Each repo at once: the listing takes its slowest repo's time, not their sum [D881].
    let lists: Vec<io::Result<Value>> = std::thread::scope(|s| {
        let each: Vec<_> = (open.iter())
            .map(|name| {
                s.spawn(|| checkout_of(data, id, name).and_then(|c| git::files::list(&c, stop)))
            })
            .collect();
        (each.into_iter())
            .map(|h| h.join().unwrap_or_else(|_| err("listing failed")))
            .collect()
    });
    for (name, one) in open.into_iter().zip(lists) {
        // One that can't be read (its copy gone) opens empty: the others still list.
        let Ok(one) = one else {
            continue;
        };
        let under = |v: &Value| format!("{name}/{}", v.as_str().unwrap_or_default());
        files.extend(one["files"].as_array().into_iter().flatten().map(under));
        ignored.extend(one["ignored"].as_array().into_iter().flatten().map(under));
        truncated |= one["truncated"] == true;
        for (into, from) in [(&mut marks, "files"), (&mut folders, "folders")] {
            for (path, mark) in one["marks"][from].as_object().into_iter().flatten() {
                into.insert(format!("{name}/{path}"), mark.clone());
            }
        }
    }
    Ok(
        json!({"repos": names, "files": files, "ignored": ignored, "truncated": truncated,
              "marks": {"files": marks, "folders": folders}}),
    )
}

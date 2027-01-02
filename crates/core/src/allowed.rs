//! What the user allowed in a whole project, by a card's "Allow in this project": one list on the
//! project's record, outside its folder, so nothing in a repository adds to it. Every agent asks it
//! the same way, with the card it would show, so a yes covers what its card said and no more. And the
//! tools of a skill being followed, which run unasked until the chat's next message.

use crate::adapters::{Event, SHELL_TOOLS, guard::worker::real};
use crate::agent::{mcp_prefix, plain_words, web_host};
use crate::projects::{self, Project};
use crate::{Spec, load};
use brigadier_frames::commands::typed_line;
use brigadier_frames::system::home_path;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::{Component, Path, PathBuf};
use std::{fs, io};

/// One yes. Folders are the main checkout's, so it holds in each worktree of the project.
#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
#[serde(default)]
pub struct Allowed {
    pub id: String,
    /// `command` | `edits` | `network` | `tool`.
    pub scope: String,
    /// The whole command, the folder edited in, the host or the tool.
    pub pattern: String,
    /// The one folder a command runs in; empty for the rest.
    pub folder: String,
    pub at: u64,
}

/// What a project's yes to this card would cover, `{scope, pattern}`; None: it asks every time.
pub fn offer(a: &Value) -> Option<Value> {
    let asks = ["always", "safety", "removal"]
        .iter()
        .any(|k| a[*k] == true);
    if asks || !a["grant"].is_object() {
        return None;
    }
    let (scope, pattern) = match a["action"].as_str()? {
        "command" => {
            let line = line(a["whole"].as_str()?);
            // What Brigadier asks about itself, whatever the user said before.
            let own = ["browser", "computer", "sim"];
            if line.contains("--asked")
                || own.iter().any(|w| line.contains(&format!("brigadier {w}")))
            {
                return None;
            }
            match mcp_prefix(&line) {
                Some(tool) => ("tool", tool),
                None => ("command", line),
            }
        }
        "edit" => ("edits", folder(&files(a)?)?.display().to_string()),
        "network" => ("network", host(a["host"].as_str()?)?),
        // Its adapter names what the card says, as a chat's own grant may be wider.
        _ => ("tool", a["exact"].as_str()?.into()),
    };
    (!pattern.is_empty()).then(|| json!({"scope": scope, "pattern": pattern}))
}

/// Whether this process's session may do what this card asks, by a skill it follows or its project,
/// read anew each time, so a yes the user took back asks from the next command on. Or whether the user's
/// own rules answer it later.
pub fn given(card: Event) -> bool {
    let Event::Approval(a) = card else {
        return false;
    };
    let found = || {
        let dir = PathBuf::from(std::env::var_os(crate::agent::SESSION)?);
        let data = dir.parent()?.parent()?;
        let spec = load(data, dir.file_name()?.to_str()?).ok()?;
        if ruled(data, &spec, &a) || skilled(&skills(&dir).now, &a, &spec.cwd) {
            return Some(true);
        }
        let p = project(data, &spec)?;
        Some(covers(&p.allowed, &a, &spec.cwd, Path::new(&p.folder)))
    };
    found().unwrap_or(false)
}

/// Whether the user's own rules name the server's tool this card's line calls: the call itself then
/// follows them (`tool_rules`), refused, asked or run, so no card comes before it.
fn ruled(data: &Path, spec: &Spec, a: &Value) -> bool {
    // Only one plain call is a tool: with anything chained on it's a command, asked as any is.
    let Some(said) = offer(a).filter(|o| o["scope"] == "tool") else {
        return false;
    };
    let words: Vec<&str> = (said["pattern"].as_str().unwrap_or("").split(' ')).collect();
    let ["brigadier", "mcp", "call", server, tool] = words[..] else {
        return false;
    };
    let at = crate::library::Place {
        agent: None,
        ..crate::library::scope(spec)
    };
    let mut known = crate::library::on_for(data, at);
    known.retain(|i| i["kind"] == "server");
    crate::tool_rules::Caller::of(data, spec, server, &known)
        .is_ok_and(|c| c.rule(tool, &Value::Null).is_some())
}

/// The project a yes to this card is for, by its id, and the yes: nothing is saved yet.
pub fn yes(data: &Path, spec: &Spec, a: &Value) -> io::Result<(String, Allowed)> {
    let p = project(data, spec).ok_or_else(|| io::Error::other("This chat has no project."))?;
    let new = entry(a, &spec.cwd, Path::new(&p.folder))
        .ok_or_else(|| io::Error::other("This is asked every time."))?;
    Ok((p.id, new))
}

/// Saves a `yes`, once its card's answer went in.
pub fn allow(data: &Path, (project, mut new): (String, Allowed)) -> io::Result<()> {
    projects::change(data, |list| {
        let Some(p) = list.iter_mut().find(|x| x.id == project) else {
            return Err(io::Error::other("The project was removed."));
        };
        let same = |g: &Allowed| {
            (&g.scope, &g.pattern, &g.folder) == (&new.scope, &new.pattern, &new.folder)
        };
        if !p.allowed.iter().any(same) {
            new.id = brigadier_frames::system::uuid();
            new.at = brigadier_frames::log::now_ms();
            p.allowed.push(new);
        }
        Ok(())
    })
    .map(|_| ())
}

/// The rules of the skills a session follows (`library::skill::tools`).
#[derive(Serialize, Deserialize, Default)]
struct Skills {
    now: Vec<String>,
    /// Those of each message into a running turn, by its id, till its agent takes it in.
    next: Vec<(String, Vec<String>)>,
}
const SKILLS: &str = "skill-tools.json";

/// Session `dir`'s, as the last message its agent took in has them.
fn skills(dir: &Path) -> Skills {
    let said = fs::read(dir.join(SKILLS)).unwrap_or_default();
    let mut all: Skills = serde_json::from_slice(&said).unwrap_or_default();
    if !all.next.is_empty()
        && let Ok(f) = crate::fold(dir, true).map(|f| f.fold)
    {
        let took = |cid: &String| {
            f.cids.contains_key(cid)
                && !f.acking.contains_key(cid)
                && !(f.replies.get(cid)).is_some_and(|r| r["error"].is_string())
        };
        if let Some(at) = all.next.iter().rposition(|(cid, _)| took(cid)) {
            all.now = all.next.drain(..=at).next_back().unwrap_or_default().1;
        }
    }
    all
}

fn follow(dir: &Path, all: &Skills) {
    let file = dir.join(SKILLS);
    let _ = match all.now.is_empty() && all.next.iter().all(|(_, rules)| rules.is_empty()) {
        true => fs::remove_file(file),
        false => crate::write_atomic(&file, json!(all).to_string().as_bytes()),
    };
}

/// A message to `spec`'s agent, as it goes: what the skills before it allowed ends, and what its own
/// allow starts; for one into a running turn, by its id `steer`, once the agent takes it in. A
/// result or a notice is no message.
pub fn message(spec: &Spec, msg: &crate::message::Message, origin: &str, steer: Option<&str>) {
    if origin != "user" && !origin.starts_with("peer:") {
        return;
    }
    // Another agent's message, or a skill run it started, isn't the user's pick.
    let theirs = origin == "user" && !spec.opts.contains_key("skill");
    let rules = (crate::message::chips::followed(spec, msg).iter())
        .flat_map(|path| tools(spec, path, theirs))
        .collect();
    let mut all = Skills::default();
    match steer {
        Some(cid) => {
            all = skills(&spec.dir);
            all.next.retain(|(c, _)| c != cid);
            all.next.push((cid.into(), rules));
        }
        None => all.now = rules,
    }
    follow(&spec.dir, &all);
}

/// Lets the tools of the skill in the file `path`, which the agent opened itself, run unasked until
/// the chat's next message.
pub fn skill(spec: &Spec, path: &Path) {
    let rules = tools(spec, path, false);
    if !rules.is_empty() {
        let mut all = skills(&spec.dir);
        all.now.extend(rules);
        follow(&spec.dir, &all);
    }
}

/// The rules of the skill in the file `path`. One in the project's own folder has them only where
/// the user picked it, as anyone may have written it, and one only the user starts where they did.
fn tools(spec: &Spec, path: &Path, picked: bool) -> Vec<String> {
    // A skill's own run started only as the user may (`workers/skill.rs`).
    let own = (spec.opts.get("skill")).is_some_and(|s| Path::new(s) == path);
    let text = || fs::read_to_string(path).unwrap_or_default();
    if !picked && !own && crate::library::only_asked(path, &text()) {
        return vec![];
    }
    let data = crate::data_of(spec);
    let home = crate::standing::rules::home(spec).0;
    let main = project(&data, spec).map(|p| PathBuf::from(p.folder));
    let mut inside = [home].into_iter().chain(main);
    let ours = inside.any(|d| real(path).starts_with(real(&crate::standing::rules::root(&d))));
    if (ours && !picked) || crate::projects::held(&data, spec) {
        return vec![];
    }
    let Ok(f) = crate::fold(&spec.dir, true) else {
        return vec![];
    };
    let run = crate::as_run(spec, &f.fold, crate::rebirth::next(spec, &f.fold), None);
    crate::library::skill::tools(&run, path)
}

/// Whether a skill's `rules` let this card's step run: a command by its pattern, one with more
/// chained on only where every command may run; edits in the session's folder, a host, or a server's
/// tool. A rule of any other form allows nothing.
fn skilled(rules: &[String], a: &Value, cwd: &str) -> bool {
    let Some(said) = offer(a).filter(|_| !rules.is_empty()) else {
        return false;
    };
    let pattern = said["pattern"].as_str().unwrap_or("");
    rules.iter().any(|r| {
        let (tool, of) = match r.strip_suffix(')').and_then(|r| r.split_once('(')) {
            Some((tool, of)) => (tool, of.trim()),
            None => (r.as_str(), "*"),
        };
        match (said["scope"].as_str(), tool) {
            (Some("command" | "tool"), t)
                if SHELL_TOOLS.contains(&t) && a["action"] == "command" =>
            {
                fits(of, pattern)
            }
            (Some("edits"), "Edit" | "Write" | "MultiEdit" | "NotebookEdit") => {
                let files = files(a).unwrap_or_default();
                of == "*" && files.iter().all(|f| open(&real(f), &real(Path::new(cwd))))
            }
            (Some("network"), "WebFetch") => {
                of == "*" || of.strip_prefix("domain:") == Some(pattern)
            }
            (Some("tool"), _) => {
                let words: Vec<&str> = pattern.split(' ').collect();
                let name = match words[..] {
                    ["brigadier", "mcp", "call", server, tool] => format!("mcp__{server}__{tool}"),
                    _ => pattern.to_string(),
                };
                let server = tool.strip_suffix("__*").unwrap_or(tool);
                name == tool
                    || (server.starts_with("mcp__") && name.starts_with(&format!("{server}__")))
            }
            _ => false,
        }
    })
}

/// Whether a command is one a skill's pattern names, `*` for any words: `git add *` or `git add:*`.
fn fits(pattern: &str, line: &str) -> bool {
    let pattern = pattern.replace(":*", " *");
    let Some(words) = plain_words(line).filter(|_| pattern != "*") else {
        return pattern == "*";
    };
    let (start, more) = match pattern.strip_suffix(" *") {
        Some(start) => (start, "( .*)?"),
        None => (pattern.as_str(), ""),
    };
    let start = regex::escape(start).replace(r"\*", ".*");
    regex::Regex::new(&format!("(?s)^{start}{more}$"))
        .is_ok_and(|r| r.is_match(line) || r.is_match(&words.join(" ")))
}

fn project(data: &Path, spec: &Spec) -> Option<Project> {
    let list = projects::list(data).ok()?;
    let id = projects::of(spec, &list, &mut Default::default())?;
    list.into_iter().find(|p| p.id == id)
}

/// Whether one of `list` covers this card: a command by its exact words in the same folder, edits
/// by every file being in the folder, a host or a tool by its name.
fn covers(list: &[Allowed], a: &Value, cwd: &str, project: &Path) -> bool {
    if list.is_empty() {
        return false;
    }
    let Some(new) = entry(a, cwd, project) else {
        return false;
    };
    let files: Vec<PathBuf> = (files(a).unwrap_or_default().iter())
        .map(|f| place(project, f))
        .collect();
    list.iter().any(|g| {
        g.scope == new.scope
            && match g.scope.as_str() {
                "edits" => files.iter().all(|f| open(f, Path::new(&g.pattern))),
                _ => g.pattern == new.pattern && g.folder == new.folder,
            }
    })
}

/// A card's yes as the list keeps it. `cwd`: the session's folder, for a card that names none.
fn entry(a: &Value, cwd: &str, project: &Path) -> Option<Allowed> {
    let said = offer(a)?;
    let mut new = Allowed {
        scope: said["scope"].as_str()?.into(),
        pattern: said["pattern"].as_str()?.into(),
        ..Default::default()
    };
    match new.scope.as_str() {
        "command" => {
            let at = a["cli"]["cwd"].as_str().or(a["cwd"].as_str());
            let mut at = PathBuf::from(at.unwrap_or(cwd));
            // `cd X && …` is the rest run in X, as an agent that names the folder apart asks it.
            while let Some((to, rest)) = moved(&new.pattern) {
                at.push(to);
                new.pattern = rest;
            }
            new.folder = place(project, &at).display().to_string();
        }
        "edits" => {
            let folder = place(project, Path::new(&new.pattern));
            new.pattern = folder.display().to_string();
        }
        _ => {}
    }
    Some(new)
}

/// The folder and the rest of a line that starts with a plain `cd X &&`.
fn moved(line: &str) -> Option<(String, String)> {
    let (head, rest) = line.split_once("&&")?;
    let words = plain_words(head).filter(|w| w.len() == 2 && w[0] == "cd")?;
    (!words[1].starts_with('-')).then(|| (words[1].clone(), rest.trim().to_string()))
}

/// The line as typed, out of the shell an agent wraps it in; one in a shell that isn't the
/// system's own stays whole, as that is another program.
pub(crate) fn line(whole: &str) -> String {
    let whole = whole.trim();
    let shell = match whole.strip_prefix('"') {
        Some(quoted) => quoted.split('"').next(),
        None => whole.split_whitespace().next(),
    };
    let system = [
        "/bin/",
        "/usr/bin/",
        "/usr/local/bin/",
        "/opt/homebrew/bin/",
    ];
    // Windows writes its folder in any case, and an agent may double each backslash.
    let windows = ["c:\\windows\\", "c:\\program files\\"];
    let known = shell.is_some_and(|s| {
        let plain = s.replace("\\\\", "\\").to_ascii_lowercase();
        !s.contains("..")
            && (!s.contains(['/', '\\'])
                || system.iter().any(|d| s.starts_with(d))
                || windows.iter().any(|d| plain.starts_with(d)))
    });
    match known {
        true => typed_line(whole).trim().into(),
        false => whole.into(),
    }
}

/// The files an edit names, each absolute and with no `..`; None when one isn't.
fn files(a: &Value) -> Option<Vec<PathBuf>> {
    let at = Path::new(a["cli"]["cwd"].as_str().unwrap_or(""));
    let all = (a["paths"].as_array()?.iter()).map(|p| {
        let p = at.join(p.as_str().filter(|p| !p.is_empty())?);
        let plain = !p.components().any(|c| c == Component::ParentDir);
        (p.is_absolute() && plain).then_some(p)
    });
    all.collect::<Option<Vec<_>>>().filter(|l| !l.is_empty())
}

/// The folder that holds every file; None for one too wide to allow (the home folder, or one at or
/// just under the root), for git's own, and where a file of it asks each time (`open`).
fn folder(files: &[PathBuf]) -> Option<PathBuf> {
    let mut top = files.first()?.parent()?;
    while !files.iter().all(|f| f.starts_with(top)) {
        top = top.parent()?;
    }
    let git = top.components().any(|c| c.as_os_str() == ".git");
    let wide = top.components().count() < 3 || home_path("").starts_with(top);
    (!git && !wide && files.iter().all(|f| open(f, top))).then(|| top.into())
}

/// Whether a yes for edits in `folder` covers `file`: never one that is, or is in, a hidden file or
/// folder below it, as those hold the settings and hooks that run things.
fn open(file: &Path, folder: &Path) -> bool {
    file.strip_prefix(folder).is_ok_and(|rest| {
        let mut parts = rest.components().peekable();
        parts.peek().is_some() && parts.all(|c| !c.as_os_str().to_string_lossy().starts_with('.'))
    })
}

/// A plain host, from a host or an address.
fn host(said: &str) -> Option<String> {
    let host = match said.contains("://") {
        true => web_host(said)?,
        false => said.to_string(),
    };
    let plain = |c: char| c.is_ascii_alphanumeric() || ".-:[]".contains(c);
    (!host.is_empty() && host.chars().all(plain)).then_some(host)
}

/// A path through its links, a worktree's as its place in the main checkout, when that is in the
/// project.
fn place(project: &Path, path: &Path) -> PathBuf {
    let path = real(path);
    let main = || {
        let near = path.ancestors().find(|d| d.is_dir())?;
        let top = near.ancestors().find(|d| d.join(".git").exists())?;
        let main = projects::root(near).filter(|m| m.starts_with(real(project)))?;
        Some(main.join(path.strip_prefix(top).ok()?))
    };
    // Through its parts, so a folder itself never ends in a `/`.
    main().unwrap_or(path.clone()).components().collect()
}

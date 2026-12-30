//! Projects [D165, D171]: Brigadier's own record of each repository sessions run in, `projects.json`.

use crate::{Spec, check_id, ids, load, write_atomic};
use brigadier_frames::{log::now_ms, system::home_path};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
pub mod icon;
pub mod logo;
mod paths;
mod picks;
mod settings;
pub use paths::{check, plain, root, root_checked};
use paths::{checked, repo, taken};
pub use picks::{From, Profiles, account, browser_profile, drop_profile, follows, split};
pub use settings::{Change, found_account, set};

/// Proposed: a name is at most this many characters.
const NAME_CHARS: usize = 80;
/// Proposed: a git that hangs (a stalled network folder) never holds up an add.
const GIT_SECS: u64 = 5;

#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
#[serde(default)]
pub struct Project {
    pub id: String,
    pub name: String,
    /// The top folder of the repository's main checkout, canonical.
    pub folder: String,
    /// Adding a project trusts it; false: marked untrusted in its settings. A record from before
    /// that (None) reads as trusted [D85].
    pub trusted: Option<bool>,
    /// Runs before the first turn in a new worktree, only while trusted [D202, D211].
    pub setup: String,
    /// Runs in each new worktree once its setup has ended, beside the agent, never delaying it;
    /// the same rules as `setup` but no time limit, so it may be a dev server (proposed).
    #[serde(skip_serializing_if = "String::is_empty")]
    pub background: String,
    /// Minutes `setup` may run before its process group is ended; None: `SETUP_MINUTES`.
    pub setup_minutes: Option<u64>,
    /// Ignored files copied into each new worktree, beside the repo's own `.worktreeinclude`:
    /// paths from the repository's top [D178, D211].
    pub include: Vec<String>,
    pub added: u64,
    /// Set while Remove project runs: its sessions take no new work [D172, D179].
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub removing: bool,
    /// Prefix for new session branches; absent uses brigadier/ [D1214].
    pub branch_prefix: Option<String>,
    /// The GitHub account the user picked for its PRs and sessions; None: it follows its space's,
    /// else `github_found` (`picks::account`).
    pub github_account: Option<String>,
    /// The first login found that can see it, by itself; None: not found yet [D631].
    pub github_found: Option<String>,
    /// The provider a new chat here opens on, and its login ("" the computer's); None: the last used.
    pub default_agent: Option<String>,
    pub default_account: Option<String>,
    /// That agent's model and effort a new chat here starts on; None: its last or first, as before.
    pub default_model: Option<String>,
    pub default_effort: Option<String>,
    /// Where a new chat here works: "local" (its own checkout) or "existing" (another worktree,
    /// `work_in_worktree`, the one last picked); None: a new worktree.
    pub work_in: Option<String>,
    pub work_in_worktree: Option<String>,
    /// The browser profile the user picked for its sessions' tabs; None, or one that's gone: it
    /// follows its space's, else the default one (`picks::browser_profile`) [D769].
    pub browser_profile: Option<String>,
    /// "folder": a folder of repositories, added as is [D494]; empty: one repository.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub kind: String,
    /// When it was pinned (ms), shown in the sidebar's Pinned by projects [D808]; None: not pinned.
    pub pinned: Option<u64>,
    /// Taken out of the sidebar: no space of its own, its sessions still in All sessions; false (every project till taken out): one of the sidebar's spaces (proposed).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub out_of_sidebar: bool,
    /// Its own icon and colour, each picked in its settings on its own; None: as icon.rs says.
    pub icon: Option<String>,
    pub colour: Option<u8>,
    /// Its folder's own logo as last found, its path from there (logo.rs) [D505].
    pub logo: Option<String>,
    /// What the user allowed here from an agent's card, on every agent (allowed.rs).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub allowed: Vec<crate::allowed::Allowed>,
    /// What a newer build keeps here, written back as it was.
    #[serde(flatten)]
    pub rest: serde_json::Map<String, Value>,
}

/// Proposed: long enough for a slow install, short enough that a hung one lets the agent start.
pub const SETUP_MINUTES: u64 = 15;

impl Project {
    pub fn account_for(&self, agent: &str) -> Option<&str> {
        let ours = self.default_agent.as_deref() == Some(agent);
        self.default_account.as_deref().filter(|_| ours)
    }

    pub fn setup_minutes(&self) -> u64 {
        self.setup_minutes.unwrap_or(SETUP_MINUTES)
    }
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Records {
    projects: Vec<Project>,
}

fn err<T>(message: String) -> io::Result<T> {
    Err(io::Error::other(message))
}

fn read(data: &Path) -> io::Result<Option<Vec<Project>>> {
    match fs::read(data.join("projects.json")) {
        Ok(bytes) => {
            let mut list = serde_json::from_slice::<Records>(&bytes)?.projects;
            // Windows folders added before `canonical` dropped their `\\?\` match again.
            for p in &mut list {
                p.folder = brigadier_frames::plain(&p.folder);
                p.trusted.get_or_insert(true);
                icon::untag(p);
            }
            Ok(Some(list))
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

/// Every project, oldest first. The first read moves `profile.json`'s plain paths over, once.
pub fn list(data: &Path) -> io::Result<Vec<Project>> {
    match read(data)? {
        Some(list) => Ok(list),
        None => locked(data).map(|(_, list)| list),
    }
}

/// Holds `projects.lock` with the current records, migrating once if needed. A session start
/// holds it through project validation and writing its record, never through making its worktree
/// or starting the host.
pub fn locked(data: &Path) -> io::Result<(fs::File, Vec<Project>)> {
    let lock = lock(data, "projects.lock")?;
    let list = match read(data)? {
        Some(list) => list,
        None => {
            let list = migrated(data);
            write(data, &list)?;
            list
        }
    };
    Ok((lock, list))
}

fn write(data: &Path, list: &[Project]) -> io::Result<()> {
    let path = data.join("projects.json");
    let mut records = saved_records(&path)?;
    records["projects"] = serde_json::to_value(list)?;
    write_atomic(&path, &serde_json::to_vec_pretty(&records)?)
}

fn saved_records(path: &Path) -> io::Result<Value> {
    match fs::read(path) {
        Ok(bytes) => Ok(Value::Object(serde_json::from_slice(&bytes)?)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Value::Object(Default::default())),
        Err(e) => Err(e),
    }
}

/// Changes the records under `projects.lock`, so the CLI and the daemon never lose each other's
/// writes, and writes them; returns the list and what `f` gave.
pub fn change<T>(
    data: &Path,
    f: impl FnOnce(&mut Vec<Project>) -> io::Result<T>,
) -> io::Result<(Vec<Project>, T)> {
    let (_lock, mut list) = locked(data)?;
    let out = f(&mut list)?;
    write(data, &list)?;
    Ok((list, out))
}

/// Waits for and takes the data folder's lock `name`, held until the file is dropped.
pub fn lock(data: &Path, name: &str) -> io::Result<fs::File> {
    fs::create_dir_all(data)?;
    brigadier_frames::wait_lock(&data.join(name))
}

/// `profile.json`'s plain paths as records (proposed): each resolved to its main checkout, or
/// kept as it was when git can't, so no project silently goes.
fn migrated(data: &Path) -> Vec<Project> {
    let profile: Value = fs::read(data.join("profile.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let now = now_ms();
    let mut list: Vec<Project> = vec![];
    for path in profile["projects"].as_array().into_iter().flatten() {
        let Some(path) = path.as_str().map(Path::new) else {
            continue;
        };
        let folder = root(path).unwrap_or_else(|| path.to_path_buf());
        let folder = folder.display().to_string();
        if !list.iter().any(|p| p.folder == folder) {
            let id = format!("p-{now:x}-{}", list.len());
            list.push(record(id, &folder, None, now));
        }
    }
    list
}

fn record(id: String, folder: &str, name: Option<&str>, added: u64) -> Project {
    let base = Path::new(folder).file_name().map(|n| n.to_string_lossy());
    let name = name.map_or_else(|| base.unwrap_or_default().into_owned(), String::from);
    Project {
        id,
        name,
        folder: folder.into(),
        trusted: Some(true),
        added,
        ..Default::default()
    }
}

fn clean(name: &str) -> io::Result<String> {
    let name: String = name.trim().chars().take(NAME_CHARS).collect();
    if name.is_empty() {
        return err("A project needs a name.".into());
    }
    Ok(name)
}

/// Adds the repository `path` is in, under `id` when the app made one to show it at once [D30].
pub fn add(data: &Path, path: &str, id: Option<&str>, name: Option<&str>) -> io::Result<Project> {
    let (folder, kind) = checked(data, path)?;
    let name = name.map(clean).transpose()?;
    let added = now_ms();
    if let Some(id) = id {
        check_id(id).or_else(|_| err(format!("invalid project id {id:?}")))?;
    }
    let (_, project) = change(data, |list| {
        // Checked again under the lock: another add may have landed since.
        taken(list, &folder)?;
        let used = |id: &str| list.iter().any(|p| p.id == id);
        let id = match id {
            Some(id) if used(id) => return err(format!("project id {id} is taken")),
            Some(id) => id.into(),
            // Another add may have landed in the same millisecond: the next one free.
            None => (added..)
                .map(|n| format!("p-{n:x}"))
                .find(|id| !used(id))
                .unwrap_or_default(),
        };
        let folder = folder.display().to_string();
        list.push(Project {
            kind,
            ..record(id, &folder, name.as_deref(), added)
        });
        Ok(list.last().unwrap().clone())
    })?;
    // Trusted as added [D85]; a file its CLI holds locked is left to each turn's `trust::ensure`.
    crate::trust::sync_now(data, &project.id);
    Ok(project)
}

fn find<'a>(list: &'a mut [Project], id: &str) -> io::Result<&'a mut Project> {
    match list.iter_mut().find(|p| p.id == id) {
        Some(p) => Ok(p),
        None => err(format!("no project {id}")),
    }
}

pub fn get(data: &Path, id: &str) -> io::Result<Project> {
    find(&mut list(data)?, id).cloned()
}

/// The project's sessions, archived ones too, with one in a worktree of theirs an archive took away.
pub fn sessions(data: &Path, id: &str) -> io::Result<Vec<String>> {
    let (projects, mut roots) = (list(data)?, Roots::default());
    let specs = ids(data).into_iter().filter_map(|s| load(data, &s).ok());
    let (mine, rest): (Vec<Spec>, Vec<Spec>) =
        specs.partition(|s| of(s, &projects, &mut roots).as_deref() == Some(id));
    let within = |s: &&Spec| mine.iter().any(|m| Path::new(&s.cwd).starts_with(&m.dir));
    let more: Vec<&Spec> = rest.iter().filter(within).collect();
    Ok(mine.iter().chain(more).map(|s| s.id.clone()).collect())
}

/// Marks the project as being removed, or clears it; a second Remove while one runs is refused.
pub fn set_removing(data: &Path, id: &str, on: bool) -> io::Result<()> {
    change(data, |list| {
        let p = find(list, id)?;
        if on && p.removing {
            return err(format!("\"{}\" is already being removed.", p.name));
        }
        p.removing = on;
        Ok(())
    })?;
    Ok(())
}

/// Removes the record once the project has no sessions left, checked under `projects.lock`, so
/// one started meanwhile keeps it [D172, D179]. Sessions go first, through Remove project (1w);
/// stream decision D1's refusal is lifted there.
pub fn remove(data: &Path, id: &str) -> io::Result<()> {
    change(data, |list| {
        let name = find(list, id)?.name.clone();
        let mut roots = Roots::default();
        let left = ids(data)
            .iter()
            .filter_map(|s| load(data, s).ok())
            .filter(|spec| of(spec, list, &mut roots).as_deref() == Some(id))
            .count();
        if left > 0 {
            return err(format!("\"{name}\" still has {left} chat(s)."));
        }
        list.retain(|p| p.id != id);
        Ok(())
    })?;
    // Its folder goes with it: what its tabs read before a session there started [D279]. Its pick too.
    let _ = crate::picks::drop_project(data, id);
    match crate::os::remove_tree(&dir(data, id)) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// A project's own folder, at this exact path, removed with the project [D35, D279].
pub fn dir(data: &Path, id: &str) -> PathBuf {
    data.join("projects").join(id)
}

/// At the daemon's start: the CLIs' trust entries a removed project left while their file was
/// busy are put back. A Remove project cut short keeps its mark, so the daemon finishes it.
pub fn sweep(data: &Path) {
    crate::trust::settle_later(data);
}

/// Each session folder's repository, by its cwd, so a list asks git once per folder.
pub type Roots = std::collections::HashMap<String, Option<String>>;

/// The project a session is in: the one it was started in, or, for one started without
/// (before 1a, or from the CLI with only a folder), the project whose main checkout its folder
/// belongs to (proposed). Reads only; `session.json` is never written.
pub fn of(spec: &Spec, projects: &[Project], roots: &mut Roots) -> Option<String> {
    if spec.project.is_some() {
        return spec.project.clone();
    }
    let found = roots
        .entry(spec.cwd.clone())
        .or_insert_with(|| root(Path::new(&spec.cwd)).map(|r| r.display().to_string()));
    let found = found.as_deref()?;
    projects
        .iter()
        .find(|p| p.folder == found)
        .map(|p| p.id.clone())
}

/// Whether a session's turns are held to Ask: its project is marked untrusted [D166, D85]. A
/// session in no project isn't (proposed); records that can't be read hold it.
pub fn held(data: &Path, spec: &Spec) -> bool {
    // shortcut: git only with an untrusted project; reuse the index's Roots if it shows (proposed)
    let projects = match list(data) {
        Ok(list) if list.iter().all(|p| p.trusted == Some(true)) => return false,
        Ok(list) => list,
        Err(_) => return true,
    };
    let id = of(spec, &projects, &mut Roots::default());
    projects
        .iter()
        .any(|p| Some(&p.id) == id.as_ref() && p.trusted != Some(true))
}

/// Whether a session's project is trusted on record; one marked untrusted, unmatched or
/// unreadable isn't, unlike `held`'s session in no project [D166, D211].
pub fn trusted(data: &Path, spec: &Spec) -> bool {
    let Ok(projects) = list(data) else {
        return false;
    };
    let id = of(spec, &projects, &mut Roots::default());
    (projects.iter()).any(|p| Some(&p.id) == id.as_ref() && p.trusted == Some(true))
}

/// Where a chat of `project` reads each agent's servers. A project's own files (`.mcp.json`,
/// `.codex/config.toml`) name programs: read only once it's trusted, as Settings › Plugins reads
/// them; else each agent's home alone.
pub fn config_folder(data: &Path, project: Option<&str>) -> PathBuf {
    (project.and_then(|p| get(data, p).ok()))
        .filter(|p| p.trusted == Some(true))
        .map_or_else(|| home_path(""), |p| PathBuf::from(p.folder))
}

/// Whether the session's project is being removed: no new work starts in it then [D172]. A note's
/// side chat is in it by its notes folder, which no project's root holds [D913 D922].
pub fn removing(data: &Path, spec: &Spec) -> bool {
    let Ok(projects) = list(data) else {
        return false;
    };
    let id = of(spec, &projects, &mut Roots::default());
    let notes = |p: &Project| Path::new(&spec.cwd) == dir(data, &p.id).join("notes");
    (projects.iter()).any(|p| p.removing && (Some(&p.id) == id.as_ref() || notes(p)))
}

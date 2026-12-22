//! Projects [D165, D171]: Brigadier's own record of each repository sessions run in, `projects.json`.

use crate::adapters::{home_path, setup};
use crate::{Spec, check_id, ids, load, write_atomic};
use brigadier_frames::log::now_ms;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::{self, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};
pub mod icon;
pub mod logo;
mod settings;
use settings::default_profile;
pub use settings::{Change, found_account, set, to_default_profile};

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
    /// The GitHub login its PRs and sessions use, the first found that can see it, else the user's
    /// pick; None: not found yet [D631].
    pub github_account: Option<String>,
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
    /// The browser profile its sessions' tabs open on, the default one when it was added; None, or
    /// one that's gone: the default one now [D769].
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

/// Change just the selected field, with the caller holding `projects.lock`.
fn save_picks(data: &Path, ids: &[&str], field: &str, to: &str) -> io::Result<()> {
    let path = data.join("projects.json");
    let mut records = saved_records(&path)?;
    let Some(projects) = records["projects"].as_array_mut() else {
        return err("Missing project records".into());
    };
    for project in projects
        .iter_mut()
        .filter(|p| p["id"].as_str().is_some_and(|id| ids.contains(&id)))
    {
        project[field] = to.into();
    }
    write_atomic(&path, &serde_json::to_vec_pretty(&records)?)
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
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(data.join(name))?;
    lock.lock()?;
    Ok(lock)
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

/// The top folder of the main checkout of the repository `dir` is in, canonical: a linked
/// worktree gives its main checkout's, so every worktree of one repository is one project.
pub fn root(dir: &Path) -> Option<PathBuf> {
    root_checked(dir).ok().flatten()
}

/// Like `root`, distinguishing Git not being installed (`NotFound`) from `dir` not being in a repo.
pub fn root_checked(dir: &Path) -> io::Result<Option<PathBuf>> {
    let git = |args: &[&str]| -> io::Result<Option<Vec<u8>>> {
        let mut command = crate::worktrees::command(dir);
        command.args(args);
        match setup::run(&mut command, GIT_SECS) {
            Ok(out) => Ok(out.status.success().then_some(out.stdout)),
            Err(e) if e == brigadier_frames::spawn::NO_GIT => {
                Err(io::Error::new(io::ErrorKind::NotFound, e))
            }
            Err(_) => Ok(None),
        }
    };
    let Some(top) = git(&["rev-parse", "--show-toplevel"])? else {
        return Ok(None);
    };
    let top = String::from_utf8_lossy(&top)
        .trim_end_matches(['\r', '\n'])
        .to_string();
    // The first entry is the main checkout, unless the repository is bare.
    let worktrees = git(&["worktree", "list", "--porcelain", "-z"])?.unwrap_or_default();
    let worktrees = String::from_utf8_lossy(&worktrees);
    let first: Vec<&str> = worktrees
        .split('\0')
        .take_while(|f| !f.is_empty())
        .collect();
    let main = first
        .first()
        .and_then(|f| f.strip_prefix("worktree "))
        .filter(|_| !first.contains(&"bare"));
    Ok(brigadier_frames::canonical(main.unwrap_or(&top)).ok())
}

/// Refuses a folder no project may be in: Brigadier's own data folder or one inside it.
fn own(data: &Path, dir: &Path) -> io::Result<()> {
    if brigadier_frames::canonical(data).is_ok_and(|d| dir.starts_with(d)) {
        return err("That folder belongs to Brigadier itself.".into());
    }
    Ok(())
}

/// The guards for a folder that isn't a repository yet, as the old app had them: Brigadier's own
/// folder, and the home folder or one above it. For making or cloning one there (1g).
pub fn plain(data: &Path, dir: &Path) -> io::Result<()> {
    let dir = brigadier_frames::canonical(dir).unwrap_or_else(|_| dir.to_path_buf());
    own(data, &dir)?;
    let home = brigadier_frames::canonical(home_path("")).unwrap_or_else(|_| home_path(""));
    if home.starts_with(&dir) {
        return err("Brigadier won't make a repository of your home folder or a folder above it. Choose a folder inside it.".into());
    }
    Ok(())
}

/// What adding `path` would add: its repository's main checkout, after every guard. Writes
/// nothing, so a step can ask before it touches the disk.
pub fn check(data: &Path, path: &str) -> io::Result<PathBuf> {
    checked(data, path).map(|(folder, _)| folder)
}

/// `check`'s folder, with its kind (`folder::kind`) from the same git reads.
fn checked(data: &Path, path: &str) -> io::Result<(PathBuf, String)> {
    let (folder, kind) = repo(data, path)?;
    taken(&list(data)?, &folder)?;
    Ok((folder, kind))
}

/// The main checkout `path` is in, after every guard but "already a project", with its kind.
fn repo(data: &Path, path: &str) -> io::Result<(PathBuf, String)> {
    match fs::metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            return err(format!("{path} does not exist"));
        }
        Err(e) => return err(format!("{path}: {e}")),
        Ok(m) if !m.is_dir() => return err("That's a file. Choose a folder.".into()),
        Ok(_) => {}
    }
    let Some(folder) = root_checked(Path::new(path))? else {
        plain(data, Path::new(path))?;
        // A folder holding repositories is added as it is, one project [D494].
        let folder = brigadier_frames::canonical(path)?;
        if crate::folder::repos(&folder).is_empty() {
            return err(format!("{path} is not in a git repository"));
        }
        own(data, &folder)?;
        return Ok((folder, crate::folder::KIND.into()));
    };
    own(data, &folder)?;
    Ok((folder, String::new()))
}

fn taken(list: &[Project], folder: &Path) -> io::Result<()> {
    match list.iter().find(|p| Path::new(&p.folder) == folder) {
        Some(p) => err(format!(
            "{} is already the project \"{}\"",
            p.folder, p.name
        )),
        None => Ok(()),
    }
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
            browser_profile: default_profile(data),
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

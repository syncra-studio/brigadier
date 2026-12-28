//! What's kept so a screen shows it at once: each agent's last check, per folder [D30]; the
//! Projects step's slow reads, in the daemon's memory [D627].

use brigadier_core::adapters;
use brigadier_core::host::{self, accounts};
use brigadier_core::{self as core, projects, repos};
use brigadier_frames::system;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::{fs, io, thread};

/// `agents/<name>.json`, `{cwd: check}`.
fn checks_path(data: &Path, name: &str) -> PathBuf {
    data.join("agents").join(format!("{name}.json"))
}

/// This folder's own check: under its canonical key, else as it was kept before keys were [C27].
pub(super) fn last_check(data: &Path, name: &str, cwd: &Path) -> Option<Value> {
    core::checked::saved(data, name, cwd)
}

/// Keeps the check before releasing the lock, so a waiting caller gets the same result. One that
/// couldn't be made leaves the same account's last good one kept.
pub(super) fn keep_check(data: &Path, name: &str, cwd: &Path, out: &Value) -> io::Result<()> {
    let good =
        |v: Value| v["signed_in"] == true && v["error"].is_null() && v["account"] == out["account"];
    if !out["error"].is_null() && last_check(data, name, cwd).is_some_and(good) {
        return Ok(());
    }
    let path = checks_path(data, name);
    let mut all: Value = fs::read(&path)
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .filter(|v| v.is_object())
        .unwrap_or_else(|| json!({}));
    if let (Some(map), Some(raw)) = (all.as_object_mut(), cwd.to_str()) {
        let cwd = core::checked::key(cwd);
        // Keys an older build's canonicalize left `\\?\` on (port.md).
        *map = std::mem::take(map)
            .into_iter()
            .map(|(k, v)| (brigadier_frames::plain(&k), v))
            .collect();
        // A deleted session's folder goes with it, under either form of the sessions root.
        let own = data.join("sessions");
        let real = PathBuf::from(core::checked::key(data)).join("sessions");
        let mine = |f: &Path| f.starts_with(&own) || f.starts_with(&real);
        map.retain(|f, _| !mine(Path::new(f)) || Path::new(f).is_dir());
        // The one entry for this folder, under its canonical key.
        map.remove(raw);
        map.insert(cwd, out.clone());
        fs::create_dir_all(path.parent().unwrap())?;
        core::write_atomic(&path, all.to_string().as_bytes())?;
    }
    Ok(())
}

/// A read kept in the daemon's memory, so a screen shows it at once [D627]: answered from what's
/// kept and read again behind it, so the next asker has it fresh (a list already open gets it
/// when opened again); asked under another key (other GitHub accounts signed in), it waits for
/// its own read. Asked while a read runs, it waits for that one, never starting a second.
struct Kept {
    value: Mutex<Option<(String, Value)>>,
    reading: Mutex<()>,
}

static HISTORY: Kept = Kept::new();
static GITHUB: Kept = Kept::new();

impl Kept {
    const fn new() -> Self {
        Kept {
            value: Mutex::new(None),
            reading: Mutex::new(()),
        }
    }

    fn kept(&self, key: &str) -> Option<Value> {
        let value = self.value.lock().unwrap();
        value
            .as_ref()
            .filter(|(k, _)| k == key)
            .map(|(_, v)| v.clone())
    }

    fn read(&self, key: String, read: impl Fn() -> io::Result<Value>) -> io::Result<Value> {
        let value = read()?;
        *self.value.lock().unwrap() = Some((key, value.clone()));
        Ok(value)
    }

    fn get(
        &'static self,
        key: String,
        read: impl Fn() -> io::Result<Value> + Send + 'static,
    ) -> io::Result<Value> {
        if let Some(value) = self.kept(&key) {
            self.again(key, read);
            return Ok(value);
        }
        let _reading = self.reading.lock().unwrap();
        match self.kept(&key) {
            Some(value) => Ok(value),
            None => self.read(key, read),
        }
    }

    /// Read in the background, unless a read runs already.
    fn again(&'static self, key: String, read: impl Fn() -> io::Result<Value> + Send + 'static) {
        thread::spawn(move || {
            if let Ok(_reading) = self.reading.try_lock() {
                let _ = self.read(key, read);
            }
        });
    }

    /// Read now in the background, unless it's kept under `key` already.
    fn warm(&'static self, key: String, read: impl Fn() -> io::Result<Value> + Send + 'static) {
        if self.kept(&key).is_none() {
            thread::spawn(move || {
                let _reading = self.reading.lock().unwrap();
                if self.kept(&key).is_none() {
                    let _ = self.read(key, read);
                }
            });
        }
    }
}

/// Keyed by the accounts gh has signed in, read from its own file [D625].
fn github_key() -> String {
    accounts::logins(&accounts::GH, "github.com").join(" ")
}

pub(super) fn github(data: &Path) -> io::Result<Value> {
    let avatars = data.join("avatars");
    GITHUB.get(github_key(), move || host::github_repos(&avatars))
}

/// The main checkouts the agents' own history ran in, as last read; none till a first read ends.
/// Read again behind it: the logs take far longer than the disk, which no list waits for.
fn history() -> Vec<PathBuf> {
    let kept = HISTORY.kept("").unwrap_or_default();
    HISTORY.again(String::new(), read_history);
    (kept.as_array().into_iter().flatten())
        .filter_map(|p| p.as_str().map(PathBuf::from))
        .collect()
}

pub(super) fn warm(data: &Path) {
    let avatars = data.join("avatars");
    GITHUB.warm(github_key(), move || host::github_repos(&avatars));
    HISTORY.warm(String::new(), read_history);
}

fn read_history() -> io::Result<Value> {
    let found = thread::scope(|s| {
        let all = adapters::all().map(|a| s.spawn(move || a.projects()));
        all.into_iter()
            .flat_map(|t| t.join().unwrap_or_default())
            .collect::<Vec<_>>()
    });
    // Each folder checked once (the history repeats them), and none macOS asks about.
    let home = system::home_path("");
    let home = brigadier_frames::canonical(&home).unwrap_or(home);
    let mut checked = BTreeSet::new();
    let roots: BTreeSet<String> = found
        .iter()
        .filter(|p| !repos::protected(&home, p) && checked.insert(p.as_path()))
        .filter_map(|p| projects::root(p))
        .map(|p| p.display().to_string())
        .collect();
    Ok(json!(roots))
}

/// Every repository on this computer, read from the disk now, each with its project's id once added.
pub(super) fn repos(data: &Path) -> io::Result<Vec<Value>> {
    repos::find(data, &history())
}

/// `found`: the repositories not yet projects, most recent first [D45]; `parent`: the folder most
/// projects are in, else most of those found, where a clone or a new one goes (`~/Development/`
/// when none) [D627].
pub(super) fn local(data: &Path) -> io::Result<Value> {
    let found: Vec<String> = (repos(data)?.iter())
        .filter(|r| r["project_id"].is_null())
        .filter_map(|r| r["path"].as_str().map(String::from))
        .collect();
    let added: Vec<String> = (projects::list(data)?.into_iter())
        .map(|p| p.folder)
        .collect();
    let mut count = BTreeMap::<&Path, usize>::new();
    for root in if added.is_empty() { &found } else { &added } {
        if let Some(up) = Path::new(root).parent() {
            *count.entry(up).or_default() += 1;
        }
    }
    let home = system::home_path("");
    let home = brigadier_frames::canonical(&home).unwrap_or(home);
    let parent = (count
        .into_iter()
        .max_by_key(|(_, n)| *n)
        .map(|(p, _)| p.to_path_buf()))
    .unwrap_or_else(|| home.join("Development"));
    let parent = match parent.strip_prefix(&home) {
        Ok(rest) => format!("~/{}/", rest.display()),
        Err(_) => format!("{}/", parent.display()),
    };
    Ok(json!({"found": found, "parent": parent.replace("~//", "~/")}))
}

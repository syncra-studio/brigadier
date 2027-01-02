//! The agents' CLI versions, cached.

use crate::{Spec, adapters, write_atomic};
use brigadier_frames::system;
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// The most an agent's `--version` may take: a send or switch asks it before a renewal.
const VERSION_SECS: u64 = 10;
const OK_TTL: Duration = Duration::from_secs(15 * 60);
const MISS_TTL: Duration = Duration::from_secs(60);

type Stamp = (PathBuf, u64, std::time::SystemTime);
type PublishedCache = HashMap<(String, String), (Instant, Option<String>)>;
type CliCache = HashMap<(String, String), String>;
static MEMORY: OnceLock<Mutex<HashMap<Stamp, String>>> = OnceLock::new();
static PUBLISHED: OnceLock<Mutex<PublishedCache>> = OnceLock::new();
static CLI_VER: OnceLock<Mutex<CliCache>> = OnceLock::new();

/// The version npm's `tag` of `package` names.
pub fn npm_latest(package: &str, tag: &str) -> Option<String> {
    let url = format!("https://registry.npmjs.org/-/package/{package}/dist-tags");
    published(&url, tag)
}

/// The newest version the JSON at `url` names under `key`, cached: an agent check is no reason to
/// spawn `curl` again.
pub fn published(url: &str, key: &str) -> Option<String> {
    let asked = (url.to_string(), key.to_string());
    let cache = PUBLISHED.get_or_init(Default::default);
    if let Some((at, ver)) = cache.lock().unwrap().get(&asked) {
        let ttl = if ver.is_some() { OK_TTL } else { MISS_TTL };
        if at.elapsed() < ttl {
            return ver.clone();
        }
    }
    let found = adapters::setup::find("curl", &[]).and_then(|curl| {
        let mut command = std::process::Command::new(curl);
        command.args(["-sSfL", "--max-time", "5", url]);
        let out = system::run(&mut command, 8)
            .ok()
            .filter(|o| o.status.success())?;
        let json: serde_json::Value = serde_json::from_slice(&out.stdout).ok()?;
        json[key].as_str().map(String::from)
    });
    cache
        .lock()
        .unwrap()
        .insert(asked, (Instant::now(), found.clone()));
    found
}

fn stamp(exe: &Path) -> Option<Stamp> {
    let real = fs::canonicalize(exe).unwrap_or_else(|_| exe.to_path_buf());
    let meta = fs::metadata(&real).ok()?;
    Some((real, meta.len(), meta.modified().ok()?))
}

/// First line of `exe --version`, cached in memory by canonical path, size and mtime so repeated
/// checks in the same daemon never spawn `--version` twice for an unchanged binary.
pub fn cached(exe: &Path, cwd: &Path) -> Result<String, String> {
    let key = stamp(exe);
    if let Some(k) = &key
        && let Some(ver) = MEMORY.get_or_init(Default::default).lock().unwrap().get(k)
    {
        return Ok(ver.clone());
    }
    let out = adapters::probe(exe, cwd, &[], &["--version"], VERSION_SECS)?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() {
            format!("{} exited {}", exe.display(), out.status)
        } else {
            err
        });
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let ver = text.lines().next().unwrap_or("").trim().to_string();
    if let Some(k) = key {
        MEMORY
            .get_or_init(Default::default)
            .lock()
            .unwrap()
            .insert(k, ver.clone());
    }
    Ok(ver)
}

/// Whether `exe` runs `--version` cleanly, reusing the in-memory version cache. Timeouts still
/// count as runnable so the adapter's own check reports why.
pub fn runs(exe: &Path, cwd: &Path) -> bool {
    match cached(exe, cwd) {
        Ok(_) => true,
        Err(e) => e.starts_with("timed out"),
    }
}

/// The backend's CLI version, cached by executable path and modification time; empty, and not
/// kept, when it didn't answer in its time.
pub fn cli_version(spec: &Spec, a: &dyn adapters::Adapter) -> String {
    cli_version_in(Some(&crate::data_of(spec)), a)
}

/// `cli_version` with the cache in data folder `data`, for when there is no session yet.
pub fn cli_version_in(data: Option<&Path>, a: &dyn adapters::Adapter) -> String {
    let Some(exe) = a.exe() else {
        return String::new();
    };
    let mtime = fs::metadata(&exe)
        .and_then(|m| m.modified())
        .map(|t| format!("{t:?}"))
        .unwrap_or_default();
    let key = exe.display().to_string();
    let mem_key = (key.clone(), mtime.clone());
    if let Some(v) = CLI_VER
        .get_or_init(Default::default)
        .lock()
        .unwrap()
        .get(&mem_key)
    {
        return v.clone();
    }
    let cache = data.map(|d| d.join("versions.json")).unwrap_or_default();
    let mut map: BTreeMap<String, (String, String)> = fs::read(&cache)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    if let Some((m, v)) = map.get(&key)
        && *m == mtime
    {
        CLI_VER
            .get_or_init(Default::default)
            .lock()
            .unwrap()
            .insert(mem_key, v.clone());
        return v.clone();
    }
    let mut command = std::process::Command::new(&exe);
    command
        .arg("--version")
        .env_clear()
        .envs(system::system_env())
        .env("HOME", system::home_path(""));
    let Ok(out) = system::run(&mut command, VERSION_SECS) else {
        return String::new();
    };
    let stdout = String::from_utf8_lossy(&out.stdout);
    let version = stdout.lines().next().unwrap_or("").trim().to_string();
    map.insert(key, (mtime, version.clone()));
    let _ = write_atomic(&cache, &serde_json::to_vec(&map).unwrap_or_default());
    CLI_VER
        .get_or_init(Default::default)
        .lock()
        .unwrap()
        .insert(mem_key, version.clone());
    version
}

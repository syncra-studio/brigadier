//! Brigadier Computer Use isn't in the package: it downloads on first use, pinned by the sha256 in
//! the build's computer-use.json (scripts/package). That sits beside this daemon in its build
//! folder, so it's trusted as the daemon is. One download at a time, which only appears whole; no
//! other copy is ever used in its place: the json pins the helper's cdhash too, checked at every
//! launch, since that folder is the user's to write. On macOS each build's helper takes the place
//! of the last at one path, `<data>/computer/Brigadier Computer Use.app`, with `installed` naming
//! its zip: macOS keeps its direct-capture consent by the app's path (replayd's log: "identifier
//! from executablePath"), so a folder per build had it ask again after every update. On Windows
//! each is in `<data>/computer/<sha256>/`, pinned by each file's sha256 (fetch_windows.rs).

#[cfg(windows)]
use super::fetch_windows::{APP, OFFLINE, Pin, pin, unpack, verify};
use super::start::{launch, open_helper, start_guard};
use super::{lock, on};
use crate::download::sweep;
use serde_json::Value;
use std::path::{Path, PathBuf};
#[cfg(not(windows))]
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use std::{fs, process, thread};

#[cfg(not(windows))]
const APP: &str = "Brigadier Computer Use.app";
#[cfg(not(windows))]
const ID: &str = "sh.brigadier.computer-use";
#[cfg(not(windows))]
const OFFLINE: &str =
    "Couldn't download Brigadier Computer Use. Check that this Mac is online, then try again.";
pub(super) const MISMATCH: &str = "The download of Brigadier Computer Use didn't match the one this Brigadier expects, so it wasn't used. Try again.";

/// How long after a failed download an agent's call may start another; the user's Try again
/// starts one at once.
pub(super) const AGAIN: Duration = Duration::from_secs(60);
/// How long an agent's first call waits on the download; it's ~12 MB.
const FIRST: Duration = Duration::from_secs(90);

/// What a launch checks the unpacked helper against: its cdhash on macOS.
#[cfg(not(windows))]
type Pin = String;

struct Manifest {
    url: String,
    sha256: String,
    pin: Pin,
    size: u64,
}

/// This build's helper as computer-use.json says, read from the daemon's real build folder, not
/// through `bin/current`, which a newer build may move. Read each time: a reinstall of the same
/// build from another package pins another zip (install.rs). None in a build without one.
fn manifest() -> Option<Manifest> {
    let me = fs::canonicalize(std::env::current_exe().ok()?).ok()?;
    let m: Value =
        serde_json::from_slice(&fs::read(me.with_file_name("computer-use.json")).ok()?).ok()?;
    let sha256 = m["sha256"].as_str()?.to_ascii_lowercase();
    // It names a folder.
    if sha256.len() != 64 || !sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    // It goes into a code requirement.
    #[cfg(not(windows))]
    let cdhash = m["cdhash"].as_str()?.to_ascii_lowercase();
    #[cfg(not(windows))]
    if cdhash.len() != 40 || !cdhash.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    #[cfg(windows)]
    let files = pin(&m)?;
    let size = m["size"].as_u64().filter(|s| *s > 0)?;
    Some(Manifest {
        url: m["url"].as_str()?.into(),
        sha256,
        #[cfg(not(windows))]
        pin: cdhash,
        #[cfg(windows)]
        pin: files,
        size,
    })
}

enum State {
    Idle,
    /// Bytes so far of the zip it pinned at its start, and what to ask macOS for once it's done.
    Running {
        done: u64,
        size: u64,
        ask: Option<String>,
    },
    Failed(String, Instant),
}

static FETCH: Mutex<State> = Mutex::new(State::Idle);

pub(super) enum Helper {
    /// This build has none: Linux, `pnpm start`.
    Absent,
    Ready(PathBuf),
    Downloading {
        done: u64,
        size: u64,
    },
    Failed(String),
}

/// The helper as it is now. Missing, it starts downloading, carrying `ask` to its launch; after a
/// failure only once it failed `retry` ago: at once for the switch turned on, `AGAIN` for an
/// agent's call or a launch, never for a status read.
pub(super) fn helper(data: &Path, retry: Option<Duration>, ask: Option<&str>) -> Helper {
    let Some(m) = manifest() else {
        return Helper::Absent;
    };
    #[cfg(windows)]
    if let Err(why) = super::fetch_windows::cache_root(&data.join("computer")) {
        return Helper::Failed(why);
    }
    let mut state = lock(&FETCH);
    // A download is the helper until it has launched the one it pinned, so nothing starts another.
    if let State::Running {
        done,
        size,
        ask: carried,
    } = &mut *state
    {
        if ask.is_some() {
            *carried = ask.map(String::from);
        }
        return Helper::Downloading {
            done: *done,
            size: *size,
        };
    }
    let app = installed(data, &m.sha256);
    if current(data, &m.sha256, &app) {
        return Helper::Ready(app);
    }
    if let State::Failed(why, at) = &*state
        && retry.is_none_or(|r| at.elapsed() < r)
    {
        return Helper::Failed(why.clone());
    }
    *state = State::Running {
        done: 0,
        size: m.size,
        ask: ask.map(String::from),
    };
    drop(state);
    let (data, size) = (data.to_path_buf(), m.size);
    thread::spawn(move || {
        // Its final signature check under no lock, so status and Off never wait on it.
        let done = download(&data, &m).and_then(|()| verify(&app, &m.pin));
        #[cfg(windows)]
        let done = super::fetch_windows::after_changed(done);
        // One that fails it goes, so it reads as failed and not as a helper to launch.
        if done.is_err() {
            remove(&app);
        }
        // Running until it has launched the one it pinned, but FETCH held only for moments: an
        // ask that lands meanwhile is carried, and one after it took its own is launched after.
        let start = start_guard();
        let ask = match &mut *lock(&FETCH) {
            State::Running { ask, .. } => ask.take(),
            _ => None,
        };
        if done.is_ok() {
            let _ = open_helper(&start, &data, &app, ask.as_deref());
        }
        drop(start);
        let after = match &done {
            Err(why) => {
                eprintln!("brigadierd: computer use's download: {why}");
                State::Failed(why.clone(), Instant::now())
            }
            Ok(()) => State::Idle,
        };
        let late = match std::mem::replace(&mut *lock(&FETCH), after) {
            State::Running { ask, .. } => ask.filter(|_| done.is_ok()),
            _ => None,
        };
        if let Some(ask) = late {
            let _ = launch(&data, &ask);
        }
    });
    Helper::Downloading { done: 0, size }
}

/// The helper to launch, or the words for a call that finds none yet. An agent's call waits on a
/// download under way, and its launch, up to FIRST while `here` says it still waits.
pub(super) fn need(data: &Path, here: &dyn Fn() -> bool) -> Result<PathBuf, String> {
    let until = Instant::now() + FIRST;
    loop {
        return match helper(data, Some(AGAIN), None) {
            Helper::Ready(app) => Ok(app),
            Helper::Absent => Err("This build of Brigadier has no Brigadier Computer Use.".into()),
            Helper::Downloading { .. } if Instant::now() < until && here() && on(data) => {
                thread::sleep(Duration::from_millis(250));
                continue;
            }
            Helper::Downloading { done, size } => Err(format!(
                "Brigadier Computer Use is still downloading ({}%). Try again in a moment.",
                done * 100 / size
            )),
            Helper::Failed(why) => Err(why),
        };
    }
}

/// At the daemon's start: what a cut-off download left and builds' helpers nothing runs go, and
/// one already on gets this build's helper now.
pub fn started(data: &Path) {
    let Some(m) = manifest() else { return };
    #[cfg(windows)]
    if super::fetch_windows::cache_root(&data.join("computer")).is_err() {
        return;
    }
    sweep(&data.join("computer"), &m.sha256);
    if on(data) {
        helper(data, Some(Duration::ZERO), None);
    }
}

fn download(data: &Path, m: &Manifest) -> Result<(), String> {
    let dir = data.join("computer");
    #[cfg(windows)]
    super::fetch_windows::cache_root(&dir)?;
    let part = dir.join(format!(".part-{}", process::id()));
    let stage = dir.join(format!(".stage-{}", process::id()));
    let done = unpacked(&dir, &part, &stage, m);
    let _ = fs::remove_file(&part);
    let _ = fs::remove_dir_all(&stage);
    if done.is_ok() {
        sweep(&dir, &m.sha256);
    }
    done
}

fn unpacked(dir: &Path, part: &Path, stage: &Path, m: &Manifest) -> Result<(), String> {
    // shortcut: room for the zip and its app at 3× the zip, unmeasured; measure if it ever falls short.
    let need = m.size * 4;
    let no_space = format!(
        "Not enough disk space to download Brigadier Computer Use: it needs {} MB free.",
        need.div_ceil(1_000_000)
    );
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    if brigadier_core::os::free_bytes(dir).is_some_and(|free| free < need) {
        return Err(no_space);
    }
    let z = crate::download::Zip {
        name: "Brigadier Computer Use",
        url: &m.url,
        size: m.size,
        sha256: &m.sha256,
        offline: OFFLINE,
        mismatch: MISMATCH,
        no_space: &no_space,
    };
    crate::download::zip(&z, part, &|got| {
        if let State::Running { done, .. } = &mut *lock(&FETCH) {
            *done = got;
        }
    })?;
    #[cfg(windows)]
    unpack(part, stage, &no_space)?;
    #[cfg(not(windows))]
    let ditto = Command::new("/usr/bin/ditto")
        .args(["-x", "-k"])
        .arg(part)
        .arg(stage)
        .output();
    #[cfg(not(windows))]
    match ditto {
        Ok(o) if o.status.success() => {}
        Ok(o) if String::from_utf8_lossy(&o.stderr).contains("space") => return Err(no_space),
        _ => return Err("Couldn't unpack Brigadier Computer Use. Try again.".into()),
    }
    verify(&stage.join(APP), &m.pin)?;
    #[cfg(not(windows))]
    return replace(dir, &stage.join(APP), &m.sha256);
    #[cfg(windows)]
    let dest = dir.join(&m.sha256);
    // One there without its app is broken (emptied by hand, a removal cut off): this one takes its
    // place, or every launch would find none and download again.
    #[cfg(windows)]
    if !dest.join(APP).is_dir() {
        let _ = fs::remove_dir_all(&dest).or_else(|_| fs::remove_file(&dest));
        fs::rename(stage, &dest).map_err(|e| e.to_string())?;
    }
    #[cfg(windows)]
    Ok(())
}

/// Where this build's helper is: one path for every build on macOS, a folder per zip on Windows.
#[cfg(not(windows))]
fn installed(data: &Path, _: &str) -> PathBuf {
    data.join("computer").join(APP)
}
#[cfg(windows)]
fn installed(data: &Path, sha256: &str) -> PathBuf {
    data.join("computer").join(sha256).join(APP)
}

/// The helper at `app` is this build's: on macOS, `installed` names its zip.
#[cfg(not(windows))]
fn current(data: &Path, sha256: &str, app: &Path) -> bool {
    fs::read_to_string(data.join("computer").join("installed"))
        .is_ok_and(|kept| kept.trim() == sha256)
        && app.is_dir()
}
#[cfg(windows)]
fn current(_: &Path, _: &str, app: &Path) -> bool {
    app.is_dir()
}

/// Removes the helper at `app`, so it reads as missing and downloads afresh.
pub(super) fn remove(app: &Path) {
    #[cfg(not(windows))]
    {
        let _ = app
            .parent()
            .map(|dir| fs::remove_file(dir.join("installed")));
        let _ = fs::remove_dir_all(app);
    }
    #[cfg(windows)]
    let _ = app.parent().map(fs::remove_dir_all);
}

/// Puts the checked `new` helper in place of the last build's, at the one path macOS keeps its
/// consent by. One running from the old keeps running from its moved files until it's ended.
#[cfg(not(windows))]
fn replace(dir: &Path, new: &Path, sha256: &str) -> Result<(), String> {
    let app = dir.join(APP);
    let old = dir.join(format!(".old-{}", process::id()));
    let _ = fs::remove_file(dir.join("installed"));
    if app.exists() {
        fs::rename(&app, &old).map_err(|e| e.to_string())?;
    }
    let moved = fs::rename(new, &app).map_err(|e| e.to_string());
    let _ = fs::remove_dir_all(&old);
    moved?;
    fs::write(dir.join("installed"), sha256).map_err(|e| e.to_string())
}

/// macOS has shown its direct-capture alert for the helper at its one path: a capture went
/// through it. Kept across builds, as macOS keeps its answer.
#[cfg(not(windows))]
pub(super) fn captured(data: &Path) -> bool {
    data.join("computer").join("captured").exists()
}

/// Notes, once, a picture the driver's `name` call gave (`found`): macOS has shown the helper its
/// direct-capture alert, so status stops asking for Test screen access. Windows has no such alert.
pub(super) fn capture_seen(data: &Path, name: &str, found: &Value) {
    let file = data.join("computer").join("captured");
    let took = name == "get_window_state" && !found["screenshot_file_path"].is_null();
    if cfg!(not(windows)) && took && !file.exists() {
        let _ = fs::write(file, "");
    }
}

/// The cached helper is still the one this build pins.
pub(super) fn cached(app: &Path) -> Result<(), String> {
    verify(app, &manifest().ok_or(MISMATCH)?.pin)
}

/// The app is whole, the very code the build pinned by its cdhash, and signed as this daemon is:
/// the same Developer ID team when it has one.
#[cfg(not(windows))]
fn verify(app: &Path, cdhash: &str) -> Result<(), String> {
    (crate::download::signed(app, ID, cdhash))
        .then_some(())
        .ok_or_else(|| MISMATCH.into())
}

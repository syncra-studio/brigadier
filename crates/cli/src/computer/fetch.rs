//! Brigadier Computer Use isn't in the package: it downloads on first use, pinned by the sha256 in
//! the build's computer-use.json (scripts/package). That sits beside this daemon in its build
//! folder, so it's trusted as the daemon is. One download at a time, to `<data>/computer/<sha256>/`,
//! which only appears whole; no other copy is ever used in its place: the json pins the helper's
//! cdhash too, checked at every launch, since that folder is the user's to write. On Windows it
//! pins each file's sha256 instead (fetch_windows.rs).

#[cfg(windows)]
use super::fetch_windows::{APP, OFFLINE, Pin, pin, unpack, verify};
use super::start::{launch, open_helper, start_guard};
use super::{lock, on};
use brigadier_core::adapters::setup;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::{Path, PathBuf};
#[cfg(not(windows))]
use std::process::Command;
use std::process::Stdio;
#[cfg(not(windows))]
use std::sync::LazyLock;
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

/// The daemon's own Team ID when it's Developer ID signed; ad hoc and dev builds have none.
#[cfg(not(windows))]
static TEAM: LazyLock<Option<String>> = LazyLock::new(|| {
    let me = std::env::current_exe().ok()?;
    let out = Command::new("/usr/bin/codesign")
        .arg("-dv")
        .arg(me)
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&out.stderr);
    let team = text
        .lines()
        .find_map(|l| l.strip_prefix("TeamIdentifier="))?;
    (team != "not set" && team.bytes().all(|b| b.is_ascii_alphanumeric())).then(|| team.into())
});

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
    let app = data.join("computer").join(&m.sha256).join(APP);
    if app.is_dir() {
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
            let _ = app.parent().map(fs::remove_dir_all);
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
    let curl =
        setup::find("curl", &[]).ok_or("Couldn't find curl to download Brigadier Computer Use.")?;
    let size = m.size.to_string();
    let mut child = brigadier_frames::spawn::windowless(curl)
        .args([
            "-fsSL",
            "--connect-timeout",
            "15",
            "--speed-limit",
            "1024",
            "--speed-time",
            "30",
        ])
        .args(["--max-time", "900", "--max-filesize", &size, "-o"])
        .arg(part)
        .arg(&m.url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            break status;
        }
        let got = fs::metadata(part).map_or(0, |f| f.len());
        if let State::Running { done, .. } = &mut *lock(&FETCH) {
            *done = got;
        }
        thread::sleep(Duration::from_millis(250));
    };
    match status.code() {
        Some(0) => {}
        // Couldn't resolve, connect, or send; timed out, too slow, or cut off.
        Some(6 | 7 | 18 | 28 | 35 | 52 | 55 | 56) => return Err(OFFLINE.into()),
        Some(23) => return Err(no_space),
        Some(63) => return Err(MISMATCH.into()),
        Some(22) => {
            return Err(
                "Couldn't download Brigadier Computer Use: the server refused. Try again later."
                    .into(),
            );
        }
        code => {
            return Err(format!(
                "Couldn't download Brigadier Computer Use (curl {}). Try again.",
                code.unwrap_or(-1)
            ));
        }
    }
    let mut file = fs::File::open(part).map_err(|e| e.to_string())?;
    if file.metadata().map_err(|e| e.to_string())?.len() != m.size {
        return Err(MISMATCH.into());
    }
    let mut hash = Sha256::new();
    let mut buf = vec![0; 1 << 16];
    loop {
        match file.read(&mut buf).map_err(|e| e.to_string())? {
            0 => break,
            n => hash.update(&buf[..n]),
        }
    }
    let sha: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if sha != m.sha256 {
        return Err(MISMATCH.into());
    }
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
    let dest = dir.join(&m.sha256);
    // One there without its app is broken (emptied by hand, a removal cut off): this one takes its
    // place, or every launch would find none and download again.
    if !dest.join(APP).is_dir() {
        let _ = fs::remove_dir_all(&dest).or_else(|_| fs::remove_file(&dest));
        fs::rename(stage, &dest).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// The cached helper is still the one this build pins.
pub(super) fn cached(app: &Path) -> Result<(), String> {
    verify(app, &manifest().ok_or(MISMATCH)?.pin)
}

/// The app is whole, the very code the build pinned by its cdhash, and signed as this daemon is:
/// the same Developer ID team when it has one.
#[cfg(not(windows))]
fn verify(app: &Path, cdhash: &str) -> Result<(), String> {
    let mut req = format!("identifier \"{ID}\" and cdhash H\"{cdhash}\"");
    if let Some(team) = TEAM.as_ref() {
        req += &format!(
            " and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = \"{team}\""
        );
    }
    let signed = Command::new("/usr/bin/codesign")
        .args(["--verify", "--deep", "--strict", "-R"])
        .arg(format!("={req}"))
        .arg(app)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success());
    let id = Command::new("/usr/bin/plutil")
        .args(["-extract", "CFBundleIdentifier", "raw", "-o", "-"])
        .arg(app.join("Contents/Info.plist"))
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim() == ID);
    (signed && id == Some(true))
        .then_some(())
        .ok_or_else(|| MISMATCH.into())
}

/// Removes a cut-off download's files, and every other build's helper no process runs from.
fn sweep(dir: &Path, keep: &str) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let procs = brigadier_frames::procs::all();
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        let left = name.starts_with(".part-") || name.starts_with(".stage-");
        let running = || {
            (procs.iter())
                .any(|p| brigadier_frames::procs::exe(p.pid).is_some_and(|e| e.starts_with(&path)))
        };
        if left || (name != keep && name.len() == 64 && !running()) {
            let _ = fs::remove_dir_all(&path).or_else(|_| fs::remove_file(&path));
        }
    }
}

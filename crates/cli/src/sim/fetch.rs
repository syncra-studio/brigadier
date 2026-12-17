//! Brigadier Simulator isn't in the package: it downloads on an agent's first `brigadier sim`,
//! pinned by simulator.json beside this daemon (scripts/package), as computer use's helper is.
//! One download at a time, to `<data>/simulator/<sha256>/`, which only appears whole; its seal is
//! checked again before each launch, as that folder is the user's to write: on macOS the app's
//! cdhash, on Linux and Windows the sha256 of brigadier-android, the one helper there.

use super::lock;
use crate::download;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use std::{fs, process, thread};

pub(super) const NAME: &str = "Brigadier Simulator";
const APP: &str = if cfg!(target_os = "macos") {
    "Brigadier Simulator.app"
} else {
    "Brigadier Simulator"
};
const ID: &str = "sh.brigadier.simulator";
const OFFLINE: &str = "Couldn't download Brigadier Simulator. Try again in a minute; if it fails again, check (or ask the owner to check) that this computer is online.";
const MISMATCH: &str = "The download of Brigadier Simulator didn't match the one this Brigadier expects, so it wasn't used. Try again.";
/// How long after a failed download an agent's call may start another.
const AGAIN: Duration = Duration::from_secs(60);
/// How long an agent's first call waits on the download.
const FIRST: Duration = Duration::from_secs(90);

#[derive(Clone)]
struct Manifest {
    url: String,
    sha256: String,
    seal: String,
    size: u64,
    /// brigadier-reader.dex's sha256; a pin from before it has none.
    reader: Option<String>,
}

/// This build's pin, from the daemon's real build folder; read each time, as a reinstall of the
/// same build may pin another zip (install.rs). None in a build without one.
fn manifest() -> Option<Manifest> {
    let me = fs::canonicalize(std::env::current_exe().ok()?).ok()?;
    let m: Value =
        serde_json::from_slice(&fs::read(me.with_file_name("simulator.json")).ok()?).ok()?;
    let hex = |s: &str, n: usize| s.len() == n && s.bytes().all(|b| b.is_ascii_hexdigit());
    let sha256 = m["sha256"].as_str()?.to_ascii_lowercase();
    let mac = cfg!(target_os = "macos");
    let seal = m[if mac { "cdhash" } else { "exe" }]
        .as_str()?
        .to_ascii_lowercase();
    // One names a folder, the other goes into a code requirement or is compared.
    if !hex(&sha256, 64) || !hex(&seal, if mac { 40 } else { 64 }) {
        return None;
    }
    Some(Manifest {
        url: m["url"].as_str()?.into(),
        sha256,
        seal,
        size: m["size"].as_u64().filter(|s| *s > 0)?,
        reader: (m["reader"].as_str())
            .map(|r| r.to_ascii_lowercase())
            .filter(|r| hex(r, 64)),
    })
}

/// A dev build with no pin runs the helpers built beside it (`swiftc`, `cargo build`); a release never does.
fn built(name: &str) -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map(|e| {
        e.with_file_name(name)
            .with_extension(std::env::consts::EXE_EXTENSION)
    });
    match exe {
        Ok(exe) if cfg!(debug_assertions) && exe.is_file() => Ok(exe),
        _ => Err(format!(
            "Not sent: this build of Brigadier has no {NAME}, so no device can be driven. Ask the owner for a build that has it."
        )),
    }
}

/// brigadier-android, from the same download: beside Brigadier Simulator inside it on macOS, alone
/// in it on Linux and Windows.
pub(super) fn android(data: &Path, here: &dyn Fn() -> bool) -> Result<PathBuf, String> {
    if manifest().is_none() {
        return built("brigadier-android");
    }
    let exe = need(data, here)?;
    Ok(match cfg!(target_os = "macos") {
        true => exe.with_file_name("brigadier-android"),
        false => exe,
    })
}

/// Brigadier's Android screen reader (layout.rs), named for its sha256: the pin's, or in a dev build
/// with none the one app/main/simulator/android-reader/build put beside it. Read each call, no file but the pin.
pub(super) fn reader() -> Option<String> {
    match manifest() {
        Some(m) => m.reader,
        None => dev_reader()
            .and_then(|d| fs::read(d).ok())
            .map(|b| sha256(&b)),
    }
}

/// The reader's file for that pin, checked just now; None till the download is here (asking starts it).
pub(super) fn reader_file(data: &Path, pin: &str) -> Option<PathBuf> {
    let dex = match manifest() {
        None => dev_reader()?,
        Some(_) => {
            let exe = need(data, &|| false).ok()?;
            match cfg!(target_os = "macos") {
                true => exe.parent()?.parent()?.join("Resources").join(DEX),
                false => exe.with_file_name(DEX),
            }
        }
    };
    // Not a link: the check and the push read one file.
    let plain = fs::symlink_metadata(&dex).is_ok_and(|e| e.is_file());
    (plain && sha256(&fs::read(&dex).ok()?) == pin).then_some(dex)
}

const DEX: &str = "brigadier-reader.dex";

fn dev_reader() -> Option<PathBuf> {
    let dex = std::env::current_exe().ok()?.with_file_name(DEX);
    (cfg!(debug_assertions) && dex.is_file()).then_some(dex)
}

fn sha256(b: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(b)
        .iter()
        .map(|x| format!("{x:02x}"))
        .collect()
}

/// The download's helper inside APP: Brigadier Simulator's on macOS, brigadier-android elsewhere.
fn exe(app: &Path) -> PathBuf {
    match cfg!(target_os = "macos") {
        true => app.join("Contents/MacOS/brigadier-simulator"),
        false => app.join(format!("brigadier-android{}", std::env::consts::EXE_SUFFIX)),
    }
}

/// Whether APP is the download pinned: its signature on macOS, else its one file's sha256.
fn sealed(app: &Path, m: &Manifest) -> bool {
    if cfg!(target_os = "macos") {
        return download::signed(app, ID, &m.seal);
    }
    let exe = exe(app);
    // A link could point the check at one file and the launch at another.
    let plain = fs::symlink_metadata(&exe).is_ok_and(|e| e.is_file());
    plain && fs::read(&exe).is_ok_and(|b| sha256(&b) == m.seal)
}

enum State {
    Idle,
    Running(u64, u64),
    Failed(String, Instant),
}

static FETCH: Mutex<State> = Mutex::new(State::Idle);

/// The helper's executable, checked against the pin just now; a download under way is waited on up
/// to FIRST while the caller waits, one that failed is tried again once it failed AGAIN ago.
pub(super) fn need(data: &Path, here: &dyn Fn() -> bool) -> Result<PathBuf, String> {
    let Some(m) = manifest() else {
        return built("brigadier-simulator");
    };
    let app = data.join("simulator").join(&m.sha256).join(APP);
    let until = Instant::now() + FIRST;
    loop {
        let mut state = lock(&FETCH);
        match &*state {
            State::Running(..) if Instant::now() < until && here() => {}
            State::Running(done, size) => {
                return Err(format!(
                    "{NAME} is still downloading ({}%). Try again in a moment.",
                    done * 100 / size.max(&1)
                ));
            }
            _ if app.is_dir() => {
                drop(state);
                if sealed(&app, &m) {
                    return Ok(exe(&app));
                }
                // Changed since: it goes, and the next call downloads it again.
                let _ = fs::remove_dir_all(app.parent().unwrap_or(&app));
                return Err(MISMATCH.into());
            }
            State::Failed(why, at) if at.elapsed() < AGAIN => return Err(why.clone()),
            _ => {
                *state = State::Running(0, m.size);
                let (data, m) = (data.to_path_buf(), m.clone());
                thread::spawn(move || {
                    let done = download(&data, &m);
                    if let Err(why) = &done {
                        eprintln!("brigadierd: the simulator's download: {why}");
                    }
                    *lock(&FETCH) = match done {
                        Ok(()) => State::Idle,
                        Err(why) => State::Failed(why, Instant::now()),
                    };
                });
            }
        }
        drop(state);
        thread::sleep(Duration::from_millis(250));
    }
}

/// At the daemon's start: what a cut-off download left and other builds' helpers go.
pub fn started(data: &Path) {
    if let Some(m) = manifest() {
        download::sweep(&data.join("simulator"), &m.sha256);
    }
}

fn download(data: &Path, m: &Manifest) -> Result<(), String> {
    let dir = data.join("simulator");
    let part = dir.join(format!(".part-{}", process::id()));
    let stage = dir.join(format!(".stage-{}", process::id()));
    let done = unpacked(&dir, &part, &stage, m);
    let _ = fs::remove_file(&part);
    let _ = fs::remove_dir_all(&stage);
    if done.is_ok() {
        download::sweep(&dir, &m.sha256);
    }
    done
}

fn unpacked(dir: &Path, part: &Path, stage: &Path, m: &Manifest) -> Result<(), String> {
    // shortcut: room for the zip and its app at 3× the zip, unmeasured, as computer use's.
    let need = m.size * 4;
    let no_space = format!(
        "Not enough disk space to download {NAME}: it needs {} MB free.",
        need.div_ceil(1_000_000)
    );
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    if brigadier_core::os::free_bytes(dir).is_some_and(|free| free < need) {
        return Err(no_space);
    }
    let z = download::Zip {
        name: NAME,
        url: &m.url,
        size: m.size,
        sha256: &m.sha256,
        offline: OFFLINE,
        mismatch: MISMATCH,
        no_space: &no_space,
    };
    download::zip(&z, part, &|got| {
        if let State::Running(done, _) = &mut *lock(&FETCH) {
            *done = got;
        }
    })?;
    // A zip on macOS and Windows, a tar.gz on Linux, where stock systems have tar but no unzip.
    fs::create_dir_all(stage).map_err(|e| e.to_string())?;
    let mut unpack = match std::env::consts::OS {
        "macos" => {
            let mut c = process::Command::new("/usr/bin/ditto");
            c.args(["-x", "-k"]).arg(part).arg(stage);
            c
        }
        os => {
            let tar = match os {
                "windows" => {
                    PathBuf::from(std::env::var_os("SystemRoot").unwrap_or("C:\\Windows".into()))
                        .join("System32\\tar.exe")
                }
                _ => "tar".into(),
            };
            let mut c = brigadier_frames::spawn::windowless(tar);
            c.arg("-xf").arg(part).arg("-C").arg(stage);
            c
        }
    };
    match brigadier_core::adapters::setup::run(&mut unpack, 300) {
        Ok(o) if o.status.success() => {}
        Ok(o) if String::from_utf8_lossy(&o.stderr).contains("space") => return Err(no_space),
        _ => return Err(format!("Couldn't unpack {NAME}. Try again.")),
    }
    if !sealed(&stage.join(APP), m) {
        return Err(MISMATCH.into());
    }
    let dest = dir.join(&m.sha256);
    // One there without its app is broken: this one takes its place.
    if !dest.join(APP).is_dir() {
        let _ = fs::remove_dir_all(&dest).or_else(|_| fs::remove_file(&dest));
        fs::rename(stage, &dest).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// The download as Settings shows it: `{kind: absent|going|failed|ready}`, and the pin's size; none
/// in a build without one.
pub(super) fn state(data: &Path) -> Option<(serde_json::Value, u64)> {
    use serde_json::json;
    let m = manifest()?;
    let here = data.join("simulator").join(&m.sha256).join(APP).is_dir();
    let s = match &*lock(&FETCH) {
        State::Running(done, size) => json!({"kind": "going", "done": done, "size": size}),
        State::Failed(why, _) => json!({"kind": "failed", "reason": why}),
        State::Idle if here => json!({"kind": "ready"}),
        State::Idle => json!({"kind": "absent"}),
    };
    Some((s, m.size))
}

/// Settings' Download: starts it, or tries again at once after a failure.
pub(super) fn start(data: &Path) {
    {
        let mut s = lock(&FETCH);
        if matches!(*s, State::Failed(..)) {
            *s = State::Idle;
        }
    }
    let data = data.to_path_buf();
    thread::spawn(move || {
        let _ = need(&data, &|| true);
    });
}

//! A helper downloaded on first use, as computer use's, the simulator's and voice's are: the zip its
//! build pins by length and sha256, then, on macOS, the app's signature against the pinned cdhash.

use brigadier_core::adapters::setup;
use brigadier_frames::system;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::LazyLock;
use std::time::Duration;
use std::{fs, process, thread};

/// The pinned zip, and the words a failure says.
pub(crate) struct Zip<'a> {
    pub name: &'a str,
    pub url: &'a str,
    pub size: u64,
    pub sha256: &'a str,
    pub offline: &'a str,
    pub mismatch: &'a str,
    pub no_space: &'a str,
}

/// Downloads `z` to `part`, telling `progress` its bytes so far, and checks its length and sha256.
pub(crate) fn zip(z: &Zip, part: &Path, progress: &dyn Fn(u64)) -> Result<(), String> {
    let name = z.name;
    let size = z.size.to_string();
    let limits = ["--max-time", "900", "--max-filesize", &size];
    match curl(name, z.url, &limits, part, z.offline, progress)? {
        Some(0) => {}
        Some(23) => return Err(z.no_space.into()),
        Some(63) => return Err(z.mismatch.into()),
        Some(22) => {
            return Err(format!(
                "Couldn't download {name}: the server refused. Try again later."
            ));
        }
        code => {
            return Err(format!(
                "Couldn't download {name} (curl {}). Try again.",
                code.unwrap_or(-1)
            ));
        }
    }
    if fs::metadata(part).map_err(|e| e.to_string())?.len() != z.size {
        return Err(z.mismatch.into());
    }
    match sha256(part)? == z.sha256 {
        true => Ok(()),
        false => Err(z.mismatch.into()),
    }
}

/// Runs curl with `args` too, saving `url` to `part` and telling `progress` its bytes so far. Its
/// exit code, or `offline` for one that says the network failed.
pub(crate) fn curl(
    name: &str,
    url: &str,
    args: &[&str],
    part: &Path,
    offline: &str,
    progress: &dyn Fn(u64),
) -> Result<Option<i32>, String> {
    let curl = setup::find("curl", &[]).ok_or(format!("Couldn't find curl to download {name}."))?;
    let mut child = brigadier_frames::spawn::windowless(curl)
        .args(["-fsSL", "--connect-timeout", "15"])
        .args(["--speed-limit", "1024", "--speed-time", "30"])
        .args(args)
        .arg("-o")
        .arg(part)
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            break status;
        }
        progress(fs::metadata(part).map_or(0, |f| f.len()));
        thread::sleep(Duration::from_millis(250));
    };
    match status.code() {
        // Couldn't resolve, connect, or send; timed out, too slow, or cut off.
        Some(6 | 7 | 18 | 28 | 35 | 52 | 55 | 56) => Err(offline.into()),
        code => Ok(code),
    }
}

/// The sha256 of the file at `path`.
pub(crate) fn sha256(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut hash = Sha256::new();
    let mut buf = vec![0; 1 << 16];
    loop {
        match file.read(&mut buf).map_err(|e| e.to_string())? {
            0 => break,
            n => hash.update(&buf[..n]),
        }
    }
    Ok(hash.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// The zip a build pins, and `seal`, what its unpacked helper is checked against.
#[derive(Clone)]
pub(crate) struct Pinned<S> {
    pub url: String,
    pub sha256: String,
    pub size: u64,
    pub seal: S,
}

/// This build's pin in `file`, from the daemon's real build folder, not through `bin/current`,
/// which a newer build may move. Read each time, as a reinstall of the same build may pin another
/// zip (install.rs). None in a build without one.
pub(crate) fn pinned<S>(file: &str, seal: fn(&Value) -> Option<S>) -> Option<Pinned<S>> {
    let me = fs::canonicalize(std::env::current_exe().ok()?).ok()?;
    let m: Value = serde_json::from_slice(&fs::read(me.with_file_name(file)).ok()?).ok()?;
    Some(Pinned {
        url: m["url"].as_str()?.into(),
        sha256: hex(&m["sha256"], 64)?, // it names a folder
        size: m["size"].as_u64().filter(|s| *s > 0)?,
        seal: seal(&m)?,
    })
}

/// The app's cdhash on macOS, which goes into a code requirement; elsewhere its exe's sha256.
pub(crate) fn seal(m: &Value) -> Option<String> {
    match cfg!(target_os = "macos") {
        true => hex(&m["cdhash"], 40),
        false => hex(&m["exe"], 64),
    }
}

/// `v` in lower case, when it is `n` hex digits.
pub(crate) fn hex(v: &Value, n: usize) -> Option<String> {
    let s = v.as_str()?.to_ascii_lowercase();
    (s.len() == n && s.bytes().all(|b| b.is_ascii_hexdigit())).then_some(s)
}

/// The helper's name, and what a failed download of it says.
pub(crate) struct Words<'a> {
    pub name: &'a str,
    pub offline: &'a str,
    pub mismatch: &'a str,
}

/// Downloads the pinned zip into `dir`, then has `finish` unpack it from the first path to the
/// second, check it there and put it in place; its last word is what a full disk says. Then what
/// the download left and other builds' helpers go.
pub(crate) fn install<S>(
    dir: &Path,
    w: &Words,
    m: &Pinned<S>,
    progress: &dyn Fn(u64),
    finish: &dyn Fn(&Path, &Path, &str) -> Result<(), String>,
) -> Result<(), String> {
    let part = dir.join(format!(".part-{}", process::id()));
    let stage = dir.join(format!(".stage-{}", process::id()));
    let done = (|| {
        // shortcut: room for the zip and its app at 3× the zip, unmeasured; measure if it ever falls short.
        let need = m.size * 4;
        let no_space = format!(
            "Not enough disk space to download {}: it needs {} MB free.",
            w.name,
            need.div_ceil(1_000_000)
        );
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        if brigadier_core::os::free_bytes(dir).is_some_and(|free| free < need) {
            return Err(no_space);
        }
        let z = Zip {
            name: w.name,
            url: &m.url,
            size: m.size,
            sha256: &m.sha256,
            offline: w.offline,
            mismatch: w.mismatch,
            no_space: &no_space,
        };
        zip(&z, &part, progress)?;
        finish(&part, &stage, &no_space)
    })();
    let _ = fs::remove_file(&part);
    let _ = fs::remove_dir_all(&stage);
    if done.is_ok() {
        sweep(dir, &m.sha256);
    }
    done
}

/// Unpacks `part` into `stage`: a zip on macOS and Windows, a tar.gz on Linux, where stock systems
/// have tar but no unzip. ditto makes `stage` itself; tar needs it there.
pub(crate) fn unpack(name: &str, part: &Path, stage: &Path, no_space: &str) -> Result<(), String> {
    let mut unpack = match std::env::consts::OS {
        "macos" => {
            let mut c = Command::new("/usr/bin/ditto");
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
    match system::run(&mut unpack, 300) {
        Ok(o) if o.status.success() => Ok(()),
        Ok(o) if String::from_utf8_lossy(&o.stderr).contains("space") => Err(no_space.into()),
        _ => Err(format!("Couldn't unpack {name}. Try again.")),
    }
}

/// Puts the checked `stage` at `dest`, in place of whatever is there.
pub(crate) fn place(stage: &Path, dest: &Path) -> Result<(), String> {
    let _ = fs::remove_dir_all(dest).or_else(|_| fs::remove_file(dest));
    fs::rename(stage, dest).map_err(|e| e.to_string())
}

/// The daemon's own Team ID when it's Developer ID signed; ad hoc and dev builds have none.
pub(crate) static TEAM: LazyLock<Option<String>> =
    LazyLock::new(|| team(&std::env::current_exe().ok()?));

/// The Team ID `code` is signed by; ad hoc code has none.
pub(crate) fn team(code: &Path) -> Option<String> {
    let out = Command::new("/usr/bin/codesign")
        .arg("-dv")
        .arg(code)
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&out.stderr);
    let team = text
        .lines()
        .find_map(|l| l.strip_prefix("TeamIdentifier="))?;
    (team != "not set" && team.bytes().all(|b| b.is_ascii_alphanumeric())).then(|| team.into())
}

/// The app is whole, its bundle `id`, the very code the build pinned by its cdhash, and signed as
/// this daemon is: the same Developer ID team when it has one.
pub(crate) fn signed(app: &Path, id: &str, cdhash: &str) -> bool {
    let mut req = format!("identifier \"{id}\" and cdhash H\"{cdhash}\"");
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
    let named = Command::new("/usr/bin/plutil")
        .args(["-extract", "CFBundleIdentifier", "raw", "-o", "-"])
        .arg(app.join("Contents/Info.plist"))
        .output()
        .ok()
        .filter(|o| o.status.success())
        .is_some_and(|o| String::from_utf8_lossy(&o.stdout).trim() == id);
    signed && named
}

/// Removes a cut-off download's files, and every other build's helper no process runs from.
pub(crate) fn sweep(dir: &Path, keep: &str) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let procs = brigadier_frames::procs::all();
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        let left = [".part-", ".stage-", ".old-"]
            .iter()
            .any(|p| name.starts_with(p));
        let running = || {
            (procs.iter())
                .any(|p| brigadier_frames::procs::exe(p.pid).is_some_and(|e| e.starts_with(&path)))
        };
        if left || (name != keep && name.len() == 64 && !running()) {
            let _ = fs::remove_dir_all(&path).or_else(|_| fs::remove_file(&path));
        }
    }
}

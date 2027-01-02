//! Add-ons › Simulators (`brigadier sim status | download | install android|ios | licence |
//! remove`), polled for progress as computer use's status is. Nothing installs without its click.
//! Android installs as sdk.rs says, with Google's `android` CLI, which carries its own Java: it lives,
//! unpacked, under `<data>/android/` and goes with Remove; the SDK goes in the standard folder,
//! shared with Android Studio, and stays. Build tools put a JDK in `<data>/jdk/` only when none is
//! found (jdk.rs), and it goes with Remove. iOS's runtime comes from `xcodebuild -downloadPlatform`.

use super::{android, emulator, fetch, helper, jdk, lock, records, sdk, simctl, verbs};
use brigadier_frames::system::jdk_home;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use std::{fs, thread};

/// What an Install shows while it runs: its step, and bytes or tenths of a percent, of `size`.
#[derive(Clone)]
enum Job {
    Going(&'static str, u64, u64),
    Failed(String),
}

static JOBS: Mutex<Option<HashMap<&'static str, Job>>> = Mutex::new(None);

fn set(which: &'static str, job: Option<Job>) {
    let mut jobs = lock(&JOBS);
    let jobs = jobs.get_or_insert_default();
    match job {
        Some(j) => jobs.insert(which, j),
        None => jobs.remove(which),
    };
}

fn job(which: &str) -> Option<Job> {
    lock(&JOBS).as_ref()?.get(which).cloned()
}

fn going(which: &str) -> bool {
    matches!(job(which), Some(Job::Going(..)))
}

/// The H.264 switch's setting, on by default: Linux's OpenH264, Windows' Media Foundation (D87, D93).
const CODEC: &str = if cfg!(windows) {
    "sim_h264"
} else {
    "sim_openh264"
};

pub fn run(data: &Path, args: &[String]) -> io::Result<Value> {
    let arg = |i: usize| args.get(i).map_or("", String::as_str);
    let fail = |e: String| Ok(json!({"ok": false, "error": e}));
    match (arg(1), arg(2)) {
        ("status", _) => Ok(status(data)),
        ("download", _) => {
            fetch::start(data);
            Ok(json!({"ok": true}))
        }
        ("licence", _) => match licence() {
            Ok(text) => Ok(json!({"ok": true, "text": text, "url": TERMS})),
            Err(e) => fail(e),
        },
        // The page shows Google's licence first; this click is its acceptance.
        ("install", "android") if arg(3) == "--accept-licence" => {
            start("android", data, sdk::install)
        }
        ("install", "android") => fail("Accept the Android SDK licence first.".into()),
        ("install", "jdk") if jdk_home(data).is_some() || jdk::system().is_some() => {
            fail("A JDK is already there.".into())
        }
        ("install", "jdk") => start("jdk", data, jdk::install),
        #[cfg(target_os = "linux")]
        ("install", "openh264") => start("openh264", data, super::openh264::install),
        #[cfg(any(target_os = "linux", windows))]
        ("codec", "true" | "false") => {
            crate::settings::run(data, &["settings".into(), CODEC.into(), arg(2).into()])?;
            super::live::codec_changed(data);
            Ok(json!({"ok": true}))
        }
        #[cfg(target_os = "linux")]
        ("remove", "openh264") => {
            if going("openh264") {
                return fail("An install is running: let it finish first.".into());
            }
            match super::openh264::remove(data) {
                Ok(()) => { refresh(data); Ok(json!({"ok": true})) }
                Err(e) => fail(e),
            }
        }
        ("install", "ios") if simctl::NO_IOS => fail(simctl::INTEL.into()),
        ("install", "ios") => start("ios", data, |_, p| install_ios(&|d, s| p("", d, s))),
        #[cfg(not(target_os = "linux"))]
        ("install" | "remove", "openh264") => fail("OpenH264 setup is available on Linux only.".into()),
        #[cfg(target_os = "macos")]
        ("codec", _) => fail("The Mac always streams H.264.".into()),
        ("remove", _) => match remove(data) {
            Ok(()) => Ok(json!({"ok": true})),
            Err(e) => fail(e),
        },
        _ => {
            fail("brigadier sim status | download | install android|jdk|ios|openh264 | codec true|false | licence | remove [openh264]".into())
        }
    }
}

type Work = fn(&Path, &dyn Fn(&'static str, u64, u64)) -> Result<(), String>;

fn start(which: &'static str, data: &Path, work: Work) -> io::Result<Value> {
    // Checked and set under one lock: two at once would share one downloads folder.
    {
        let mut jobs = lock(&JOBS);
        let jobs = jobs.get_or_insert_default();
        if matches!(jobs.get(which), Some(Job::Going(..))) {
            return Ok(json!({"ok": true}));
        }
        jobs.insert(which, Job::Going("", 0, 0));
    }
    let data = data.to_path_buf();
    thread::spawn(move || {
        let done = work(&data, &|step, d, s| {
            set(which, Some(Job::Going(step, d, s)))
        });
        // The rows it changed first, so the row goes from its bar to what's there.
        refresh(&data);
        set(which, done.err().map(Job::Failed));
    });
    Ok(json!({"ok": true}))
}

/// The platforms' rows as last read, and when: they run simctl and xcodebuild and size the SDK,
/// so status answers from here at once and reads again behind it when 10 s old.
static CACHE: Mutex<Option<(Instant, Value)>> = Mutex::new(None);
static READING: AtomicBool = AtomicBool::new(false);

fn refresh(data: &Path) {
    let v = rows(data);
    *lock(&CACHE) = Some((Instant::now(), v));
}

fn status(data: &Path) -> Value {
    let (helper, size) = fetch::state(data).unwrap_or((Value::Null, 0));
    let last = lock(&CACHE).clone();
    let fresh = matches!(&last, Some((at, _)) if at.elapsed() < Duration::from_secs(10));
    if !fresh && !READING.swap(true, Ordering::SeqCst) {
        let data = data.to_path_buf();
        thread::spawn(move || {
            refresh(&data);
            READING.store(false, Ordering::SeqCst);
        });
    }
    // Before the first read ends, each row says it's being checked.
    let rows = last.map_or_else(
        || json!({"xcode": CHECKING(), "runtime": CHECKING(), "android": CHECKING(), "jdk": CHECKING(), "kept": []}),
        |(_, v)| v,
    );
    // A JDK found after a failed download: the failure no longer stands.
    if rows["jdk"]["kind"] == "ready" && matches!(job("jdk"), Some(Job::Failed(_))) {
        set("jdk", None);
    }
    let row = |which: &str, ready: &Value| match job(which) {
        Some(Job::Going(step, done, size)) => {
            json!({"kind": "going", "step": step, "done": done, "size": size})
        }
        Some(Job::Failed(why)) => json!({"kind": "failed", "reason": why}),
        None => ready.clone(),
    };
    let removable = ["simulator", "android", "jdk", "jdk.part"]
        .iter()
        .any(|d| data.join(d).exists());
    json!({
        "ok": true,
        "helper": helper,
        "size": size,
        "removable": removable,
        "ios": !simctl::NO_IOS,
        "xcode": rows["xcode"],
        "runtime": row("ios", &rows["runtime"]),
        "android": row("android", &rows["android"]),
        "jdk": row("jdk", &rows["jdk"]),
        "jdk_home": jdk_home(data),
        "kept": rows["kept"],
        "openh264": row("openh264", rows.get("openh264").unwrap_or(&CHECKING())),
        "codec_on": crate::settings::get(data, CODEC) == "true",
        "openh264_owned": data.join("openh264/libopenh264.so.8").is_file(),
    })
}

fn ready(line: String) -> Value {
    json!({"kind": "ready", "line": line})
}

const ABSENT: fn() -> Value = || json!({"kind": "absent"});
const CHECKING: fn() -> Value = || json!({"kind": "checking"});

fn rows(data: &Path) -> Value {
    let out = |c: &mut Command| {
        let o = brigadier_frames::system::run(c, 30).ok()?;
        o.status
            .success()
            .then(|| String::from_utf8_lossy(&o.stdout).trim().to_string())
    };
    let mac = cfg!(target_os = "macos");
    let xcode = (mac
        && out(Command::new("/usr/bin/xcode-select").arg("-p"))
            .is_some_and(|p| p.contains(".app/")))
    .then(|| out(Command::new("/usr/bin/xcrun").args(["xcodebuild", "-version"])))
    .flatten();
    let runtime = xcode
        .as_ref()
        .and_then(|_| simctl::run(&["list", "runtimes", "available", "-j"], 30).ok())
        .and_then(|j| serde_json::from_str::<Value>(&j).ok())
        .and_then(|j| {
            let all = j["runtimes"].as_array()?.clone();
            let ios = all.into_iter().rfind(|r| r["platform"] == "iOS")?;
            Some(format!("iOS {}", ios["version"].as_str()?))
        });
    let mut kept = vec![];
    let sdk = android::sdk();
    let avd = brigadier_avd(data);
    let android = match (&sdk, &avd) {
        (Some(s), Some((name, dir))) if s.join("emulator").is_dir() => {
            kept.push(json!({"what": "sdk", "path": tilde(s), "size": size_of(s)}));
            kept.push(
                json!({"what": "avd", "name": name, "path": tilde(dir), "size": size_of(dir)}),
            );
            ready(format!("{} · {name}", tilde(s)))
        }
        (Some(s), _) if s.join("emulator").is_dir() && !android::devices().is_empty() => {
            kept.push(json!({"what": "sdk", "path": tilde(s), "size": size_of(s)}));
            ready(tilde(s))
        }
        _ => ABSENT(),
    };
    // Brigadier's own JDK, else one the system has: then nothing installs.
    let jdk = match (jdk_home(data), jdk::system()) {
        (Some(home), _) => ready(format!(
            "JetBrains Runtime {} · {}",
            jdk::VERSION,
            tilde(&home)
        )),
        (None, Some((version, home))) => ready(format!("Java {version} · {}", tilde(&home))),
        _ => ABSENT(),
    };
    #[cfg(target_os = "linux")]
    let codec = super::openh264::status(data);
    #[cfg(not(target_os = "linux"))]
    let codec = Value::Null;
    json!({
        "openh264": codec,
        "xcode": xcode.map_or_else(ABSENT, |v| ready(v.lines().next().unwrap_or("Xcode").into())),
        "runtime": runtime.map_or_else(ABSENT, ready),
        "android": android,
        "jdk": jdk,
        "kept": kept,
    })
}

fn tilde(p: &Path) -> String {
    let home = std::env::home_dir().unwrap_or_default();
    match p.strip_prefix(&home) {
        Ok(rest) if !home.as_os_str().is_empty() => Path::new("~").join(rest).display().to_string(),
        _ => p.display().to_string(),
    }
}

/// Bytes under `p`, not following links.
fn size_of(p: &Path) -> u64 {
    let Ok(m) = fs::symlink_metadata(p) else {
        return 0;
    };
    if !m.is_dir() {
        return m.len();
    }
    (fs::read_dir(p).into_iter().flatten().flatten())
        .map(|e| size_of(&e.path()))
        .sum()
}

/// Brigadier's own AVD, made by Install where the user had none: its name and folder.
fn brigadier_avd(data: &Path) -> Option<(String, PathBuf)> {
    let name = fs::read_to_string(data.join("sim-records/avd-name")).ok()?;
    let name = name.trim().to_string();
    let dir = android::avd_home()?.join(format!("{name}.avd"));
    dir.is_dir().then_some((name, dir))
}

/// Brigadier's `android` CLI, if Install has fetched it.
pub(super) fn cli(data: &Path) -> Option<PathBuf> {
    let p = data.join("android").join(if cfg!(windows) {
        "android.exe"
    } else {
        "android"
    });
    p.is_file().then_some(p)
}

/// `android --no-metrics …` with its unpacked self kept under `<data>/android/`, and the user's
/// AVDs where the emulator finds them.
pub(super) fn android_cli(data: &Path, sdk: &Path) -> Option<Command> {
    let mut c = brigadier_frames::spawn::windowless(cli(data)?);
    c.env("ANDROID_USER_HOME", data.join("android/home"))
        .arg("--no-metrics")
        .arg(format!("--sdk={}", sdk.display()));
    if let Some(avd) = android::avd_home() {
        c.env("ANDROID_AVD_HOME", avd);
    }
    Some(c)
}

const TERMS: &str = "https://developer.android.com/studio/terms";
pub(super) const REPO: &str = "https://dl.google.com/android/repository/repository2-3.xml";

pub(super) fn curl(args: &[&str], secs: u64) -> Result<Vec<u8>, String> {
    let o = brigadier_frames::system::run(Command::new("curl").args(["-fsSL"]).args(args), secs)
        .map_err(|e| format!("Couldn't download: {e}"))?;
    match o.status.success() {
        true => Ok(o.stdout),
        false => Err(
            "Couldn't download from Google. Check that this computer is online, then try again."
                .into(),
        ),
    }
}

/// Google's Android SDK licence, as its own repository serves it to sdkmanager.
fn licence() -> Result<String, String> {
    let xml = String::from_utf8_lossy(&curl(&[REPO], 60)?).into_owned();
    let start = xml
        .find("<license id=\"android-sdk-license\"")
        .and_then(|i| Some(i + xml[i..].find('>')? + 1))
        .ok_or("Google's licence wasn't in its repository.")?;
    let end = xml[start..]
        .find("</license>")
        .ok_or("Google's licence didn't read.")?;
    Ok(xml[start..start + end]
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
        .trim()
        .to_string())
}

/// `xcodebuild -downloadPlatform iOS`, its percent as the bar.
fn install_ios(progress: &dyn Fn(u64, u64)) -> Result<(), String> {
    let mut child = Command::new("/usr/bin/xcrun")
        .args(["xcodebuild", "-downloadPlatform", "iOS"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("xcodebuild didn't start: {e}"))?;
    let mut out = child.stdout.take().ok_or("no output")?;
    let mut err = child.stderr.take().ok_or("no output")?;
    let errs = thread::spawn(move || {
        let mut b = String::new();
        let _ = err.read_to_string(&mut b);
        b
    });
    let mut buf = [0u8; 4096];
    let mut last = String::new();
    while let Ok(n) = out.read(&mut buf) {
        if n == 0 {
            break;
        }
        last.push_str(&String::from_utf8_lossy(&buf[..n]));
        // "Downloading iOS 27.2 Simulator: 12.5% (1 GB of 8 GB)", redrawn with \r.
        let line = last
            .rsplit(['\r', '\n'])
            .find(|l| l.contains('%'))
            .unwrap_or("");
        let pct = line
            .split('%')
            .next()
            .and_then(|h| h.rsplit([' ', ':', '(']).next()?.parse::<f64>().ok());
        if let Some(p) = pct {
            progress((p * 10.0) as u64, 1000);
        }
        if last.len() > 8192 {
            last = last[last.len() - 1024..].to_string();
        }
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    match status.success() {
        true => Ok(()),
        false => {
            let e = errs.join().unwrap_or_default();
            let line = (e.lines().rev())
                .find(|l| !l.trim().is_empty())
                .unwrap_or("it failed");
            Err(format!("xcodebuild: {}", line.trim()))
        }
    }
}

/// Every device the feature booted stops, then Brigadier's own files go: the helper's download,
/// the `android` CLI, the JDK, the device-frame cache and the phones Add emulator made. The SDK, its images, Install's and the user's AVDs and
/// Xcode's runtimes stay.
fn remove(data: &Path) -> Result<(), String> {
    if going("android") || going("jdk") || going("ios") || going("openh264") {
        return Err("An install is running: let it finish first.".into());
    }
    if let Err(e) = verbs::stop(data, records::all_booted(data), false) {
        return Err(format!("A device didn't stop, so nothing was deleted: {e}"));
    }
    // The phones Add emulator made are Brigadier's (D58); Install's and the user's own stay.
    remove_added(data).map_err(|e| format!("Nothing more was deleted: {e}"))?;
    helper::stop();
    // Boot logs and gRPC tokens of the emulators it ran, Install's AVD's too.
    let records = data.join("sim-records");
    let _ = fs::remove_dir_all(records.join("grpc"));
    for log in (fs::read_dir(&records).into_iter().flatten().flatten())
        .filter(|f| f.file_name().to_string_lossy().starts_with("emulator-"))
    {
        let _ = fs::remove_file(log.path());
    }
    // The JDK first: a Gradle daemon still running on it holds its files on Windows, and then
    // nothing else is gone yet.
    for dir in [
        "jdk",
        "jdk.part",
        "simulator",
        "android",
        "openh264",
        "sim-masks",
    ] {
        match fs::remove_dir_all(data.join(dir)) {
            Err(e) if e.kind() != io::ErrorKind::NotFound && dir.starts_with("jdk") => {
                return Err(format!(
                    "Couldn't delete the JDK, so nothing else was deleted: a Gradle build may still be \
                     running on it. Stop it (`./gradlew --stop` in its project), then try again. {e}"
                ));
            }
            Err(e) if e.kind() != io::ErrorKind::NotFound => {
                return Err(format!("Couldn't delete {}: {e}", data.join(dir).display()));
            }
            _ => {}
        }
    }
    refresh(data);
    Ok(())
}

/// Remove's part: every AVD Add emulator made, stopped if running, and its files deleted (D58).
fn remove_added(data: &Path) -> Result<(), String> {
    (records::avds_added(data).iter()).try_for_each(|name| remove_avd(data, name))
}

/// One AVD Add emulator made, stopped if running, and its files deleted: Remove's, or its project's going.
pub(super) fn remove_avd(data: &Path, name: &str) -> Result<(), String> {
    if let Some(serial) = (android::devices().into_iter())
        .find(|d| d.udid == name)
        .and_then(|d| d.serial)
    {
        emulator::shutdown(&serial)?;
    }
    if let Some(home) = android::avd_home() {
        let gone = |r: std::io::Result<()>| match r {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        };
        gone(fs::remove_dir_all(home.join(format!("{name}.avd"))))
            .and(gone(fs::remove_file(home.join(format!("{name}.ini")))))
            .map_err(|e| format!("Couldn't delete the emulator {name}: {e}"))?;
    }
    let _ = fs::remove_file(data.join(format!("sim-records/emulator-{name}.log")));
    records::avd_removed(data, name);
    super::create::unmade(data, name);
    Ok(())
}

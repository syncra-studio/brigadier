//! A device's lifecycle and everything else Apple's `simctl` does, each call with its own timeout.
//! Measured on Xcode 27.2: a boot takes about 18 s to finish, and for about a minute after it some
//! calls apply their change but don't return for 20 s, so a device is settled before it's used.

use super::{BootError, lock};
use brigadier_core::adapters::setup;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::process::Command;
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

#[derive(Clone)]
pub(super) struct Device {
    pub udid: String,
    pub name: String,
    /// "iOS 27.2", "Android 36".
    pub os: String,
    pub booted: bool,
    /// Still booting: up enough to need a shutdown, not yet to drive.
    pub booting: bool,
    /// An Android emulator's adb serial while it runs; iOS has none.
    pub serial: Option<String>,
    /// When an iOS simulator was last booted (simctl's ISO time), none if it never was.
    pub used: Option<String>,
}

impl Device {
    pub fn android(&self) -> bool {
        self.os.starts_with("Android")
    }
}

/// Xcode 27 is Apple Silicon macOS only; Windows, Linux and Intel Macs only run Android emulators.
pub(super) const NO_IOS: bool = !cfg!(all(target_os = "macos", target_arch = "aarch64"));
pub(super) const INTEL: &str = "iOS Simulators need an Apple Silicon Mac with Xcode 27.2.";
/// What simctl can't run without: told with what the agent can do instead.
const NO_XCODE: &str = "Not sent: iOS Simulators need Xcode, which isn't set up on this Mac. Ask the owner to install it in Extensions › Simulators, then run this again; `brigadier sim boot android` needs no Xcode.";

/// `simctl <args>`'s output, or its words on a failure.
pub(super) fn run(args: &[&str], secs: u64) -> Result<String, String> {
    if NO_IOS {
        return Err(INTEL.into());
    }
    let mut c = Command::new("/usr/bin/xcrun");
    c.arg("simctl").args(args);
    let o = setup::run(&mut c, secs).map_err(|e| match e.as_str() {
        e if e.starts_with("timed out") => format!("`simctl {}` {e}.", args[0]),
        _ => NO_XCODE.into(),
    })?;
    match o.status.success() {
        true => Ok(String::from_utf8_lossy(&o.stdout).into_owned()),
        false => {
            let err = String::from_utf8_lossy(&o.stderr);
            // CoreSimulator puts its reason ("current state: Shutdown") on the second line.
            // `simctl io` notes what it detected and chose first; those aren't the reason.
            let lines: Vec<&str> = (err.lines())
                .map(str::trim)
                .filter(|l| {
                    !l.is_empty() && !l.starts_with("Detected file type") && !l.starts_with("Note:")
                })
                .take(2)
                .collect();
            if lines.first().is_some_and(|l| l.starts_with("xcrun: error")) {
                return Err(NO_XCODE.into());
            }
            let line = if lines.is_empty() {
                "it failed".into()
            } else {
                lines.join(" ")
            };
            Err(format!("simctl {}: {}", args[0], line))
        }
    }
}

pub(super) fn device_list() -> Result<Value, String> {
    serde_json::from_str(&run(&["list", "devices", "available", "--json"], 30)?)
        .map_err(|e| format!("simctl's device list didn't read: {e}"))
}

/// The available iOS devices, newest OS first.
pub(super) fn devices() -> Result<Vec<Device>, String> {
    let list = device_list()?;
    let mut all = vec![];
    for (runtime, devices) in list["devices"].as_object().into_iter().flatten() {
        let Some(os) = os_of(runtime) else { continue };
        for d in devices.as_array().into_iter().flatten() {
            all.push(Device {
                udid: d["udid"].as_str().unwrap_or("").into(),
                name: d["name"].as_str().unwrap_or("").into(),
                os: os.clone(),
                booted: d["state"] == "Booted",
                booting: d["state"] == "Booting",
                serial: None,
                // Xcode 27.2 names it lastUsedAt; older ones lastBootedAt.
                used: (d["lastUsedAt"].as_str().or(d["lastBootedAt"].as_str())).map(String::from),
            });
        }
    }
    let version = |d: &Device| -> Vec<u32> {
        (d.os.split([' ', '.']))
            .filter_map(|p| p.parse().ok())
            .collect()
    };
    all.sort_by_key(|d| std::cmp::Reverse(version(d)));
    Ok(all)
}

/// `com.apple.CoreSimulator.SimRuntime.iOS-27-2` is "iOS 27.2"; any other platform is none.
fn os_of(runtime: &str) -> Option<String> {
    let rest = runtime.strip_prefix("com.apple.CoreSimulator.SimRuntime.iOS-")?;
    let version: Vec<&str> = (rest.split('-'))
        .take_while(|p| p.chars().all(|c| c.is_ascii_digit()))
        .collect();
    Some(format!("iOS {}", version.join(".")))
}

/// The devices settled since this daemon started.
static SETTLED: Mutex<Option<HashSet<String>>> = Mutex::new(None);

/// Boots `udid` and waits till bootstatus says it has finished, telling the booting list when a first
/// boot is in its setup (about 35 s of data migration on Xcode 27.2, 50 with two at once). One that
/// doesn't finish is shut down if Brigadier started it (`mine`), else left booting.
/// A stop (`here` false) ends the wait, and the boot too if Brigadier started it.
pub(super) fn up(
    data: &std::path::Path,
    here: &dyn Fn() -> bool,
    udid: &str,
    mine: bool,
) -> Result<(), BootError> {
    lock(&SETTLED).get_or_insert_default().remove(udid);
    if NO_IOS {
        return Err(INTEL.into());
    }
    // -b starts a stopped device and follows one whose boot is already under way.
    let mut c = Command::new("/usr/bin/xcrun");
    c.args(["simctl", "bootstatus", udid, "-b"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    let mut child = brigadier_frames::spawn::alone(&mut c).map_err(|_| NO_XCODE)?;
    if let Some(out) = child.stdout.take() {
        let id = udid.to_string();
        thread::spawn(move || {
            use std::io::BufRead;
            for line in std::io::BufReader::new(out).lines().map_while(Result::ok) {
                if let Some(what) = line.trim().strip_prefix("Waiting on ") {
                    super::create::booting_step(&id, what.starts_with("Data Migration"));
                }
            }
        });
    }
    let (send, errors) = std::sync::mpsc::channel();
    if let Some(err) = child.stderr.take() {
        thread::spawn(move || {
            use std::io::Read;
            let mut text = String::new();
            let _ = std::io::BufReader::new(err).read_to_string(&mut text);
            let _ = send.send(
                text.lines()
                    .find(|line| !line.trim().is_empty())
                    .map(String::from),
            );
        });
    }
    let limit = Duration::from_secs(240);
    let until = Instant::now() + limit;
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(_)) => {
                // One Brigadier started is shut down, not left half up.
                if mine {
                    let _ = shutdown(udid);
                }
                let reason = errors
                    .recv_timeout(Duration::from_millis(250))
                    .ok()
                    .flatten();
                let reason = match reason {
                    Some(r) if r.starts_with("xcrun: error") => NO_XCODE.into(),
                    r => r.unwrap_or_else(|| "The simulator stopped while booting.".into()),
                };
                return Err(reason.into());
            }
            Err(e) => {
                brigadier_frames::spawn::kill_tree(child.id());
                let _ = child.wait();
                if mine {
                    let _ = shutdown(udid);
                }
                return Err(format!("Couldn't check the simulator's boot status: {e}").into());
            }
            Ok(None) if Instant::now() > until || !here() => {
                brigadier_frames::spawn::kill_tree(child.id());
                let _ = child.wait();
                let stopped = mine && shutdown(udid).is_ok();
                if stopped {
                    super::records::unbooted(data, udid);
                }
                let mut e: BootError = match here() {
                    true => BootError::timeout(limit, stopped),
                    false if stopped => super::emulator::STOPPED.into(),
                    false => "Stopped.".into(),
                };
                e.timed_out |= !stopped; // Still coming up: Brigadier's to shut down.
                return Err(e);
            }
            Ok(None) => thread::sleep(Duration::from_millis(250)),
        }
    }
}

/// Waits until `udid` answers promptly: right after a boot its calls hang for about a minute.
pub(super) fn settle(here: &dyn Fn() -> bool, udid: &str) -> Result<(), String> {
    if lock(&SETTLED).get_or_insert_default().contains(udid) {
        return Ok(());
    }
    let until = Instant::now() + Duration::from_secs(90);
    loop {
        let at = Instant::now();
        let answered = run(&["ui", udid, "appearance"], 30).is_ok();
        if answered && at.elapsed() < Duration::from_secs(1) {
            lock(&SETTLED).get_or_insert_default().insert(udid.into());
            return Ok(());
        }
        if !here() {
            return Err("Stopped.".into());
        }
        if Instant::now() > until {
            return Err(
                "The simulator booted but still doesn't answer promptly; try again in a minute."
                    .into(),
            );
        }
        thread::sleep(Duration::from_millis(500));
    }
}

/// The clipboard syncs running: each device's devicectl pid.
static SYNCS: Mutex<Option<HashMap<String, u32>>> = Mutex::new(None);

/// The Mac's clipboard and `udid`'s kept the same both ways, with Xcode's own `devicectl
/// pasteboard sync-with-host`, as Device Hub does: one per device, started again each time its
/// session ends till the device is down. A UDID only: an AVD name is no simulator.
pub(super) fn sync_clipboard(data: &std::path::Path, udid: &str) {
    let uuid = udid.len() == 36 && udid.chars().all(|c| c == '-' || c.is_ascii_hexdigit());
    if NO_IOS || !uuid || lock(&SYNCS).get_or_insert_default().contains_key(udid) {
        return;
    }
    lock(&SYNCS).get_or_insert_default().insert(udid.into(), 0);
    let (udid, notes) = (udid.to_string(), clipboard_notes(data));
    thread::spawn(move || {
        loop {
            let at = Instant::now();
            let mut c = Command::new("/usr/bin/xcrun");
            // Ten minutes a session, so one a crash leaves ends soon; devicectl's own --timeout
            // must be longer.
            c.args(["devicectl", "--timeout", "660", "device", "pasteboard"])
                .args([
                    "sync-with-host",
                    "--session-timeout",
                    "600",
                    "--device",
                    &udid,
                ])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null());
            let Ok(mut child) = brigadier_frames::spawn::grouped(&mut c) else {
                break;
            };
            lock(&SYNCS)
                .get_or_insert_default()
                .insert(udid.clone(), child.id());
            // Its own group outlives the daemon: noted so the app's quit ends it.
            let start = brigadier_frames::procs::info(child.id() as i32).map_or(0, |p| p.start_us);
            let _ = std::fs::create_dir_all(&notes);
            let note = notes.join(&udid);
            let _ = std::fs::write(&note, format!("{} {start}", child.id()));
            let _ = child.wait();
            let _ = std::fs::remove_file(&note);
            // Over at once: the device is down, or devicectl can't sync it.
            let stopped = !lock(&SYNCS).get_or_insert_default().contains_key(&udid);
            if stopped || at.elapsed() < Duration::from_secs(30) {
                break;
            }
        }
        lock(&SYNCS).get_or_insert_default().remove(&udid);
    });
}

fn clipboard_notes(data: &std::path::Path) -> std::path::PathBuf {
    data.join("sim-records/clipboard")
}

/// Every clipboard sync still running ends (sim::end_clipboard_syncs).
pub(super) fn end_clipboard_syncs(data: &std::path::Path) {
    let Ok(dir) = std::fs::read_dir(clipboard_notes(data)) else {
        return;
    };
    for f in dir.filter_map(Result::ok).map(|e| e.path()) {
        let text = std::fs::read_to_string(&f).unwrap_or_default();
        if let Some((pid, start)) = text.split_once(' ')
            && let (Ok(pid), Ok(start)) = (pid.parse::<i32>(), start.parse::<u64>())
            && brigadier_frames::procs::info(pid).is_some_and(|p| p.start_us == start)
        {
            brigadier_frames::procs::kill_group(pid, start);
        }
        let _ = std::fs::remove_file(f);
    }
}

/// Shuts `udid` down; one still booting or shutting down (CoreSimulator's 405) is asked again
/// for up to 15 s, and one already down or gone is done.
pub(super) fn shutdown(udid: &str) -> Result<(), String> {
    super::control::stop_for_shutdown(udid);
    super::control::stop_route(udid);
    super::live::shutting_down(udid);
    lock(&SETTLED).get_or_insert_default().remove(udid);
    if let Some(pid) = lock(&SYNCS).get_or_insert_default().remove(udid)
        && pid != 0
    {
        brigadier_frames::spawn::kill_tree(pid);
    }
    let until = Instant::now() + Duration::from_secs(15);
    loop {
        match run(&["shutdown", udid], 60) {
            Ok(_) => return Ok(()),
            Err(e) if e.contains("current state: Shutdown") || e.contains("Invalid device") => {
                return Ok(());
            }
            Err(e)
                if Instant::now() < until
                    && ["405", "Booting", "Shutting Down"]
                        .iter()
                        .any(|w| e.contains(w)) =>
            {
                thread::sleep(Duration::from_secs(1));
            }
            Err(e) => return Err(e),
        }
    }
}

/// Launches `bundle` with `args`, once more if the first fails, as one does right after a boot;
/// its pid.
pub(super) fn launch(udid: &str, bundle: &str, args: &[String]) -> Result<String, String> {
    let mut a = vec!["launch", "--terminate-running-process", udid, bundle];
    a.extend(args.iter().map(String::as_str));
    let out = run(&a, 60).or_else(|_| {
        thread::sleep(Duration::from_secs(2));
        run(&a, 60)
    })?;
    // "com.example.app: 4242"
    Ok(out.rsplit(':').next().unwrap_or("").trim().into())
}

/// Install a build and read its bundle back from the device, with whether this is a new install.
pub(super) fn install(udid: &str, app: &str) -> Result<Option<(String, bool)>, String> {
    let bundle = bundle_of(std::path::Path::new(app));
    let container = |id: &str| run(&["get_app_container", udid, id, "app"], 30);
    let new = bundle.as_deref().is_some_and(|id| container(id).is_err());
    run(&["install", udid, app], 300)?;
    Ok(bundle
        .filter(|id| container(id).is_ok())
        .map(|id| (id, new)))
}

/// The bundle id an installed app's folder names.
pub(super) fn bundle_of(app: &std::path::Path) -> Option<String> {
    let mut c = Command::new("/usr/bin/plutil");
    c.args(["-extract", "CFBundleIdentifier", "raw", "-o", "-"])
        .arg(app.join("Info.plist"));
    let o = setup::run(&mut c, 15).ok()?;
    let id = String::from_utf8_lossy(&o.stdout).trim().to_string();
    (o.status.success() && !id.is_empty()).then_some(id)
}

/// An installed app's Info.plist `key`: CFBundleExecutable names its process, for its logs;
/// CFBundleDisplayName or CFBundleName its screen.
pub(super) fn app_key(udid: &str, bundle: &str, key: &str) -> Option<String> {
    app_value(udid, bundle, key, "raw")
}

fn app_value(udid: &str, bundle: &str, key: &str, format: &str) -> Option<String> {
    let dir = run(&["get_app_container", udid, bundle, "app"], 30).ok()?;
    let mut c = Command::new("/usr/bin/plutil");
    c.args(["-extract", key, format, "-o", "-"])
        .arg(std::path::Path::new(dir.trim()).join("Info.plist"));
    let o = setup::run(&mut c, 15).ok()?;
    let v = String::from_utf8_lossy(&o.stdout).trim().to_string();
    (o.status.success() && !v.is_empty()).then_some(v)
}

/// Text that goes inside a double-quoted predicate string as itself.
pub(super) fn quoted(text: &str) -> String {
    text.replace('\\', "\\\\").replace('"', "\\\"")
}

/// Only the guest's LaunchServices preferences change, as Expo's serve-sim preapproves openurl.
pub(super) fn approve_url(udid: &str, url: &str, app: Option<&str>) -> Result<(), String> {
    let scheme = scheme(url)?;
    if matches!(scheme.as_str(), "http" | "https") {
        return Ok(());
    }
    let apps = apps(udid)?;
    let mut handlers = vec![];
    for bundle in apps
        .as_object()
        .ok_or("Not sent: the simulator's app list wasn't a dictionary.")?
        .keys()
    {
        if app.is_some_and(|wanted| wanted != bundle) {
            continue;
        }
        let types = app_value(udid, bundle, "CFBundleURLTypes", "json")
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .unwrap_or(Value::Null);
        if declares(&types, &scheme) {
            handlers.push(bundle.as_str());
        }
    }
    let Some(bundle) = handler(&handlers, app)? else {
        return Ok(());
    };
    let domain = "com.apple.launchservices.schemeapproval";
    let key = format!("com.apple.CoreSimulator.CoreSimulatorBridge-->{scheme}");
    run(
        &[
            "spawn", udid, "defaults", "write", domain, &key, "-string", bundle,
        ],
        15,
    )?;
    if run(&["spawn", udid, "defaults", "read", domain, &key], 15)?.trim() != bundle {
        return Err("Not sent: the simulator's URL scheme approval didn't read back.".into());
    }
    Ok(())
}

/// The installed apps by bundle id, each with its Info keys (`ApplicationType`, `CFBundleName`…).
pub(super) fn apps(udid: &str) -> Result<Value, String> {
    let apps = run(&["listapps", udid], 30)?;
    let mut command = Command::new("/usr/bin/plutil");
    command.args(["-convert", "json", "-o", "-", "-"]);
    let out = setup::run_fed(
        &mut command,
        15,
        &std::sync::atomic::AtomicBool::new(false),
        Some(&apps),
    )?;
    serde_json::from_slice(&out.stdout)
        .map_err(|_| "Not sent: the simulator's app list couldn't be read.".into())
}

fn scheme(url: &str) -> Result<String, String> {
    let scheme = url.split_once(':').map(|(s, _)| s).unwrap_or("");
    if !scheme
        .as_bytes()
        .first()
        .is_some_and(u8::is_ascii_alphabetic)
        || !scheme
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"+.-".contains(&c))
    {
        return Err("Not sent: give an absolute URL with a scheme, such as myapp://path.".into());
    }
    Ok(scheme.to_ascii_lowercase())
}

fn declares(types: &Value, scheme: &str) -> bool {
    types.as_array().into_iter().flatten().any(|kind| {
        kind["CFBundleURLSchemes"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|s| s.as_str().is_some_and(|s| s.eq_ignore_ascii_case(scheme)))
    })
}

fn handler<'a>(handlers: &[&'a str], app: Option<&str>) -> Result<Option<&'a str>, String> {
    match handlers {
        [bundle] => Ok(Some(bundle)),
        [] if app.is_some() => Err("Not sent: --app doesn't declare this URL scheme on the simulator.".into()),
        // Built-in schemes without a declared app keep CoreSimulator's normal handling.
        [] => Ok(None),
        _ => Err("Not sent: more than one app declares this URL scheme; name one with --app <bundle id>.".into()),
    }
}

/// `sim location <lat,lon>|clear` on an iPhone: a route replaying (`sim set route`) stops first, as `sim set location`
/// stops it, so its next fix doesn't move the device off the place just set.
pub(super) fn location(udid: &str, at: &str) -> Result<String, String> {
    super::control::stop_route(udid);
    match at {
        "clear" => run(&["location", udid, "clear"], 30)?,
        _ => run(&["location", udid, "set", at], 30)?,
    };
    // The simulator can't be asked where it is, so this isn't read back.
    Ok(match at {
        "clear" => "Sent: the location is cleared.".into(),
        _ => format!("Sent: the location is {at}, for apps that ask for it."),
    })
}

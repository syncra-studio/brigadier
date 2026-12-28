//! `brigadierd --install`, run by the packaged app from inside its bundle [D40, D71]. It puts this
//! build's binaries in `bin/<build>/` under the data folder, points `bin/current` at them, and
//! starts the daemon there. On macOS it is a launchd job of its own, labelled by data folder: in
//! the app's coalition, a quit with a helper left running had macOS force-quit the daemon, every
//! host and every agent [D598, D606]. The job runs the build's small `Brigadier.app`, copied to
//! `bin/Brigadier.app`, which starts the daemon as its child and stays its parent (launcher.rs), so
//! macOS's privacy prompts read as Brigadier and their answers last across builds: what asks is the
//! responsible process, kept as its bundle's id, where a bare binary is kept, and shown, as its path.
//! That path outlives the daemon in the hosts it started, so the bundle's never moves with a build
//! and is never swept. If launchd refuses it, or elsewhere, the daemon is exec'd as before.
//!
//! A build folder is never written once it is in place, but for its helper pins (computer-use.json, simulator.json): a busy host keeps running its old build's
//! files, while an idle one sees `current/brigadier-host` change and re-execs onto the new build
//! [D60, D82]. Folders appear whole (staged, then renamed) and `current` moves by one rename, so an
//! install cut off at any point leaves the previous build running.
//!
//! The same build for Apple silicon replaces Intel's, which its dmg put there and Rosetta runs:
//! beside it as `bin/<build>-aarch64`, so the folder in use is never written [D223].

use brigadier_core::{ids, session_dir};
use brigadier_frames::{lock_held, take_lock, wire};
use serde_json::Value;
use std::fs::{self, File};
use std::io::{self, Read};
#[cfg(unix)]
use std::os::unix::process::CommandExt;
use std::path::Path;
#[cfg(target_os = "macos")]
use std::path::PathBuf;
use std::process::{self, Command};
use std::thread;
use std::time::{Duration, Instant};

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
use linux::start_unit;

/// The launcher's program in `bin`.
#[cfg(target_os = "macos")]
const LAUNCHER: &str = "Brigadier.app/Contents/MacOS/Brigadier";

/// Off in the daemon's environment, its launchd job's or exec'd (proposed, O134): macOS otherwise
/// keeps every big block freed dirty, 2.4 GB after the first thread saves of 4 GB of logs, and
/// pressure relief doesn't free it. A macOS that ignores it only keeps that memory.
#[cfg(target_os = "macos")]
pub const LARGE_CACHE: &str = "MallocLargeCache";

pub fn install_and_exec(data: &Path) -> io::Result<()> {
    #[cfg(target_os = "macos")]
    unsafe {
        std::env::set_var(LARGE_CACHE, "0")
    };
    let bin = data.join("bin");
    fs::create_dir_all(&bin)?;
    let mine = wire::build();
    // Computer use's helper downloads on first use, from the computer-use.json that rides in bin
    // (computer/fetch.rs): an older build's pointer to its bundled helper goes.
    let _ = fs::remove_file(data.join("computer-helper"));
    {
        let _lock = wait_lock(&bin.join("install.lock"))?;
        let current = build_of(&bin.join("current"));
        // Never replace a newer build: an older app copy runs the newer daemon instead [D82].
        let intel = current == Some(mine) && swaps(arch_of(&bin.join("current/brigadierd")));
        let exe = std::env::current_exe()?;
        let here = exe.parent().unwrap_or(Path::new("."));
        if current.is_none_or(|c| c < mine) || intel {
            put(&bin, here, mine)?;
            sweep(data, &bin, mine, current);
        }
        // The same build from another package (a local test, a re-run release) pins other helper
        // zips: its computer-use.json and simulator.json replace the ones in place, each by one
        // rename (computer/fetch.rs, sim/fetch.rs).
        for name in ["computer-use.json", "simulator.json", "voice.json"] {
            let pin = here.join(name);
            #[cfg(not(windows))]
            let installed = bin.join("current").join(name);
            // Windows' `current` is a file naming the build's folder.
            #[cfg(windows)]
            let installed = bin.join(mine.to_string()).join(name);
            if build_of(&bin.join("current")) == Some(mine)
                && arch_of(&bin.join("current/brigadierd")) == arch_of(&exe)
                && pin.is_file()
                && fs::read(&pin).ok() != fs::read(&installed).ok()
            {
                let stage = bin.join(format!(".stage-{}", process::id()));
                copy_file(&pin, &stage)?;
                fs::rename(&stage, &installed)?;
            }
        }
        #[cfg(target_os = "macos")]
        if start_job(data, &bin)? {
            return Ok(());
        }
        #[cfg(target_os = "linux")]
        if start_unit(data, &bin)? {
            return Ok(());
        }
    }
    #[cfg(unix)]
    return Err(Command::new(bin.join("current/brigadierd")).exec());
    // No exec: the daemon starts out of every job around this one, which then ends [D157].
    #[cfg(windows)]
    {
        let build = build_of(&bin.join("current")).unwrap_or(mine);
        let daemon = bin.join(build.to_string()).join("brigadierd.exe");
        let log = crate::logging::open(&data.join("daemon.log"))?;
        let mut daemon = brigadier_frames::spawn::detached(Command::new(daemon).stderr(log))?;
        // One that ends at once ends this with its code, which the app shows.
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline {
            match daemon.try_wait()? {
                Some(end) if end.success() => break,
                Some(end) => process::exit(end.code().unwrap_or(1)),
                None => thread::sleep(Duration::from_millis(20)),
            }
        }
        Ok(())
    }
}

/// Starts the daemon as the data folder's launchd job unless this build or a newer one runs, and
/// says whether launchd took it. Runs under the install lock, which it holds until the daemon holds
/// its own, so a second install can't boot out a job just started.
#[cfg(target_os = "macos")]
fn start_job(data: &Path, bin: &Path) -> io::Result<bool> {
    let lock = data.join("daemon.lock");
    let mut older = None;
    if lock_held(&lock) {
        // The job can't be loaded twice, so an older daemon is stopped here rather than by the new one.
        match crate::replace::answering(data)? {
            Some((pid, build)) if outdated(pid, build) => older = Some(pid),
            _ => return Ok(true),
        }
    }
    // Copied while the older daemon still runs, so an install cut off here leaves it running.
    let staged = stage_launcher(bin);
    let label = label(data);
    let domain = format!("gui/{}", unsafe { libc::geteuid() });
    // The job with its daemon; its hosts are in sessions of their own and stay.
    let bootout = || {
        let _ = Command::new("/bin/launchctl")
            .args(["bootout", &format!("{domain}/{label}")])
            .output();
    };
    // Before the stop: launchd would start a daemon killed there again, beside this one.
    bootout();
    if let Some(pid) = older {
        crate::replace::stop(data, pid);
    }
    // One launchd had just started again after a crash is still ending.
    let deadline = Instant::now() + Duration::from_secs(2);
    while lock_held(&lock) {
        if Instant::now() >= deadline {
            return Ok(true);
        }
        thread::sleep(Duration::from_millis(20));
    }
    // Only now the last daemon, and its launcher, is gone: macOS refuses what a process asks for
    // while the code it runs isn't what its path holds. Failed, the job runs the launcher there is,
    // else the bare daemon.
    if let Err(e) = staged.and_then(|stage| stage.map_or(Ok(()), |s| swap_launcher(bin, &s))) {
        eprintln!("brigadierd: the launcher: {e}");
    }
    let launcher = Some(bin.join(LAUNCHER)).filter(|p| p.exists());
    let esc = |s: &str| {
        s.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
    };
    let env: String = std::env::vars_os()
        .map(|(k, v)| {
            (
                k.to_string_lossy().into_owned(),
                v.to_string_lossy().into_owned(),
            )
        })
        // macOS's own for this process (malloc's debugging, XPC's), not the daemon's; ours stays.
        .filter(|(k, _)| k == LARGE_CACHE || (!k.starts_with("Malloc") && !k.starts_with("XPC_")))
        // XML can't hold other control characters; such a variable would fail the whole plist.
        .filter(|(k, v)| {
            !format!("{k}{v}")
                .chars()
                .any(|c| c.is_control() && !"\t\n\r".contains(c))
        })
        .map(|(k, v)| format!("<key>{}</key><string>{}</string>", esc(&k), esc(&v)))
        .collect();
    let argv: String = (launcher.into_iter())
        .chain([bin.join("current/brigadierd")])
        .map(|p| format!("<string>{}</string>", esc(&p.to_string_lossy())))
        .collect();
    let log = data.join("daemon.log");
    let mut output = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log)?;
    crate::logging::trim(&mut output)?;
    let stderr = esc(&log.to_string_lossy());
    let plist = data.join("daemon.plist");
    // Interactive: no resource limits, as when the app started it. Started again
    // only after a crash: a stop, or leaving another daemon be, ends with 0.
    fs::write(
        &plist,
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>{label}</string>
<key>ProgramArguments</key><array>{argv}</array>
<key>EnvironmentVariables</key><dict>{env}</dict>
<key>StandardErrorPath</key><string>{stderr}</string>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>ThrottleInterval</key><integer>2</integer>
<key>AbandonProcessGroup</key><true/>
<key>ProcessType</key><string>Interactive</string>
</dict></plist>
"#
        ),
    )?;
    // Refused while the job booted out is still ending, which launchd gives 5s.
    let deadline = Instant::now() + Duration::from_secs(7);
    loop {
        let out = Command::new("/bin/launchctl")
            .args(["bootstrap", &domain])
            .arg(&plist)
            .output()?;
        if out.status.success() {
            break;
        }
        if Instant::now() >= deadline {
            let why = String::from_utf8_lossy(&out.stderr);
            eprintln!("brigadierd: launchd: {}", why.trim());
            return Ok(false);
        }
        thread::sleep(Duration::from_millis(100));
    }
    let deadline = Instant::now() + Duration::from_secs(10);
    while !lock_held(&lock) && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(20));
    }
    // Taken but never started, as with a launcher that can't run, is refused too.
    let started = lock_held(&lock);
    if !started {
        bootout();
    }
    Ok(started)
}

/// The data folder's launchd job, the same from every build; `brigadier quit` names it too (the
/// CLI's sessions/jobs.rs).
#[cfg(target_os = "macos")]
fn label(data: &Path) -> String {
    brigadier::owner::unit(data).replacen("brigadier-", "ai.brigadier.daemon.", 1)
}

/// The build `current` points at, if its folder holds a daemon.
#[cfg(unix)]
fn build_of(current: &Path) -> Option<u32> {
    let build = build_in(fs::read_link(current).ok()?.to_str()?)?;
    current.join("brigadierd").exists().then_some(build)
}

/// The build a folder in `bin` holds: `3351`, or `3351-aarch64` beside Intel's.
fn build_in(name: &str) -> Option<u32> {
    name.split('-').next()?.parse().ok()
}

/// The arch a thin Mach-O file is for, as Rust names it; None for anything else, a universal or
/// unreadable file or another system's, which counts as this build's own: no swap.
pub(crate) fn arch_of(exe: &Path) -> Option<&'static str> {
    let mut head = [0u8; 8];
    File::open(exe).ok()?.read_exact(&mut head).ok()?;
    if head[..4] != [0xcf, 0xfa, 0xed, 0xfe] {
        return None;
    }
    match u32::from_le_bytes([head[4], head[5], head[6], head[7]]) {
        0x0100_0007 => Some("x86_64"),
        0x0100_000c => Some("aarch64"),
        _ => None,
    }
}

/// Whether this daemon replaces the daemon `pid` of `build`: an older build, one from before build
/// numbers, or this build for Intel where this one is Apple silicon's [D223].
pub(crate) fn outdated(pid: i32, build: Option<u64>) -> bool {
    let mine = wire::build() as u64;
    let exe = brigadier_frames::procs::exe(pid);
    build.is_none_or(|b| b < mine)
        || (build == Some(mine) && swaps(exe.as_deref().and_then(arch_of)))
}

/// Says why this daemon leaves daemon `pid` of the same build serving `data` and exits: else a
/// rebuilt binary of that number seems to serve when the old one still does [B-1].
pub(crate) fn stays(data: &Path, pid: i32, build: Option<u64>) {
    let mine = wire::build() as u64;
    if build != Some(mine) {
        return;
    }
    let start = brigadier_frames::procs::info(pid).map(|p| p.start_us);
    let at = start
        .filter(|&s| s > 0)
        .map_or("start unknown".into(), |s| {
            let at = brigadier_core::os::local_time(
                (brigadier_frames::procs::wall_us(s) / 1_000_000) as i64,
            );
            format!(
                "started {}-{:02}-{:02} {:02}:{:02}",
                at.tm_year + 1900,
                at.tm_mon + 1,
                at.tm_mday,
                at.tm_hour,
                at.tm_min
            )
        });
    eprintln!(
        "brigadierd: daemon {pid} (build {mine}, {at}) keeps serving {}; this one (build {mine}) isn't newer, so it exits",
        data.display()
    );
    // launchd's own, where any other end would have it started again.
    #[cfg(target_os = "macos")]
    if std::env::var("XPC_SERVICE_NAME").is_ok_and(|name| name == label(data)) {
        process::exit(0);
    }
    // The window shows this warning too, without holding a detached daemon's stderr open.
    process::exit(3);
}

/// Whether this build replaces the same build for `other`: only Apple silicon over Intel, never
/// back, so two app copies don't take turns [D223].
pub(crate) fn swaps(other: Option<&str>) -> bool {
    replaces(std::env::consts::ARCH, other)
}

fn replaces(mine: &str, other: Option<&str>) -> bool {
    mine == "aarch64" && other == Some("x86_64")
}

/// On Windows `current` is a file naming the build: symlinks need Developer Mode.
#[cfg(windows)]
fn build_of(current: &Path) -> Option<u32> {
    let build: u32 = fs::read_to_string(current).ok()?.trim().parse().ok()?;
    let folder = current.with_file_name(build.to_string());
    folder.join("brigadierd.exe").exists().then_some(build)
}

fn wait_lock(path: &Path) -> io::Result<File> {
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        if let Some(lock) = take_lock(path)? {
            return Ok(lock);
        }
        if Instant::now() > deadline {
            return Err(io::Error::other("another install still holds the lock"));
        }
        thread::sleep(Duration::from_millis(50));
    }
}

/// `current`'s launcher, copied beside its one path, `bin/Brigadier.app`, unless its Info.plist,
/// which names the build, is there already.
#[cfg(target_os = "macos")]
fn stage_launcher(bin: &Path) -> io::Result<Option<PathBuf>> {
    let from = bin.join("current/Brigadier.app");
    let plist = fs::read(from.join("Contents/Info.plist"))?;
    let arch = |app: &Path| arch_of(&app.join("Contents/MacOS/Brigadier"));
    if fs::read(bin.join("Brigadier.app/Contents/Info.plist")).is_ok_and(|old| old == plist)
        && arch(&bin.join("Brigadier.app")) == arch(&from)
    {
        return Ok(None);
    }
    let stage = bin.join(format!(".stage-app-{}", process::id()));
    let _ = fs::remove_dir_all(&stage);
    copy(&from, &stage)?;
    Ok(Some(stage))
}

/// Puts the copy at its path by one rename, so it is there whole or not at all.
#[cfg(target_os = "macos")]
fn swap_launcher(bin: &Path, stage: &Path) -> io::Result<()> {
    let app = bin.join("Brigadier.app");
    if !app.exists() {
        return fs::rename(stage, &app);
    }
    brigadier_core::os::swap(stage, &app)?;
    let _ = fs::remove_dir_all(stage);
    Ok(())
}

/// Copies a folder, each file on disk before it returns.
fn copy(from: &Path, to: &Path) -> io::Result<()> {
    fs::create_dir(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let to = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy(&entry.path(), &to)?;
        } else {
            copy_file(&entry.path(), &to)?;
        }
    }
    Ok(())
}

fn copy_file(from: &Path, to: &Path) -> io::Result<()> {
    fs::copy(from, to)?;
    // Written to: Windows flushes only a file open for writing.
    fs::OpenOptions::new().write(true).open(to)?.sync_all()
}

fn put(bin: &Path, here: &Path, build: u32) -> io::Result<()> {
    // Under the lock, so these are what a cut-off or failed install left.
    for entry in fs::read_dir(bin)?.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with(".stage-") || name.starts_with(".current-") {
            let path = entry.path();
            let _ = fs::remove_dir_all(&path).or_else(|_| fs::remove_file(&path));
        }
    }
    let mut name = build.to_string();
    if swaps(arch_of(&bin.join(&name).join("brigadierd"))) {
        name = format!("{build}-{}", std::env::consts::ARCH);
    }
    let dest = bin.join(&name);
    // A folder only ever appears whole, so one that exists is complete.
    if !dest.exists() {
        let stage = bin.join(format!(".stage-{}", process::id()));
        fs::create_dir(&stage)?;
        for entry in fs::read_dir(here)? {
            let entry = entry?;
            let to = stage.join(entry.file_name());
            if entry.file_type()?.is_file() {
                copy_file(&entry.path(), &to)?;
            } else if entry.file_name() == "Brigadier.app" {
                copy(&entry.path(), &to)?;
            }
        }
        fs::rename(&stage, &dest)?;
    }
    let link = bin.join(format!(".current-{}", process::id()));
    #[cfg(unix)]
    std::os::unix::fs::symlink(&name, &link)?;
    #[cfg(windows)]
    fs::write(&link, &name)?;
    fs::rename(&link, bin.join("current"))
}

/// Removes builds older than the one just replaced that no live host runs. The replaced build
/// stays: its daemon may still be running.
fn sweep(data: &Path, bin: &Path, mine: u32, replaced: Option<u32>) {
    let live: Vec<u64> = ids(data)
        .iter()
        .map(|id| session_dir(data, id))
        .filter(|dir| lock_held(&dir.join("owner.lock")))
        .filter_map(|dir| {
            let info: Value =
                serde_json::from_slice(&fs::read(dir.join("owner.json")).ok()?).ok()?;
            info["build"].as_u64()
        })
        .collect();
    for entry in fs::read_dir(bin).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if build_in(&name)
            .is_some_and(|b| b != mine && Some(b) != replaced && !live.contains(&(b as u64)))
        {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

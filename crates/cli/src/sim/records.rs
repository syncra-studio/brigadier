//! What the feature leaves on devices, by exact name: the devices it booted and the sessions that
//! used them (Remove, the app's quit and their last session's archive or delete stop them) and
//! the apps each session newly installed (uninstalled when the session is deleted, on a device that
//! is down then at its next boot). In `<data>/sim-records/`.

use super::{
    android, artifact_extension, droid, live, lock,
    simctl::{self, Device},
};
use std::borrow::Cow;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

static WRITE: Mutex<()> = Mutex::new(());

pub(super) fn dir(data: &Path) -> PathBuf {
    data.join("sim-records")
}

/// Runs `f` under this process's lock and the folder's file lock, so `brigadier quit`, a
/// standalone delete and the daemon never write over each other's records.
pub(super) fn locked<T>(data: &Path, f: impl FnOnce() -> T) -> T {
    let _one = lock(&WRITE);
    let _file = brigadier_core::projects::lock(&dir(data), ".lock");
    f()
}

pub(super) fn lines(file: &Path) -> Vec<String> {
    let text = fs::read_to_string(file).unwrap_or_default();
    text.lines()
        .filter(|l| !l.is_empty())
        .map(String::from)
        .collect()
}

/// Writes `lines` whole, or removes the file once none are left. Call under `locked`.
fn put(file: &Path, lines: &[String]) {
    if lines.is_empty() {
        let _ = fs::remove_file(file);
        return;
    }
    let _ = fs::create_dir_all(file.parent().unwrap_or(file));
    let text: String = lines.iter().map(|l| format!("{l}\n")).collect();
    let _ = brigadier_core::write_atomic(file, text.as_bytes());
}

/// Keeps only the lines `keep` passes. Call under `locked`.
pub(super) fn strip(file: &Path, keep: &dyn Fn(&str) -> bool) {
    let had = lines(file);
    let left: Vec<String> = had.iter().filter(|l| keep(l)).cloned().collect();
    if left.len() != had.len() {
        put(file, &left);
    }
}

/// Every record file in `sub` (`used`, `apps`), dot-files too.
fn files(data: &Path, sub: &str) -> Vec<PathBuf> {
    (fs::read_dir(dir(data).join(sub))
        .into_iter()
        .flatten()
        .flatten())
    .map(|e| e.path())
    .filter(|p| p.is_file())
    .collect()
}

/// The sessions with a record in `sub`, without `.owed`.
pub(super) fn sessions(data: &Path, sub: &str) -> Vec<String> {
    (files(data, sub).iter())
        .filter_map(|p| p.file_name()?.to_str().map(String::from))
        .filter(|n| !n.starts_with('.'))
        .collect()
}

pub(super) fn add(data: &Path, file: &Path, line: &str) {
    locked(data, || {
        let mut had = lines(file);
        if !had.iter().any(|l| l == line) {
            had.push(line.into());
            put(file, &had);
        }
    });
}

/// The device a `booted` line names: before its tab, the boot it was recorded for.
fn device_of(line: &str) -> &str {
    line.split('\t').next().unwrap_or(line)
}

/// What tells this boot of `device` (a UDID or AVD name) from a later one, read from the running
/// processes, never a device list: a simulator's launchd_sim, an emulator's process, each with its
/// start. Found as soon as its boot is under way.
fn boot_id(device: &str) -> Option<String> {
    let udid = device.len() == 36 && device.chars().all(|c| c == '-' || c.is_ascii_hexdigit());
    let pid = match udid {
        true => launchd_sim(device)?,
        false => android::lock_pid(&android::avd_folder(device)?)?,
    };
    let start = brigadier_frames::procs::info(pid)?.start_us;
    Some(format!("{pid}@{start}"))
}

/// The launchd_sim running simulator `udid`: its bootstrap is in the device's own folder.
fn launchd_sim(udid: &str) -> Option<i32> {
    use brigadier_frames::procs;
    let folder = format!("/Devices/{udid}/");
    (procs::all().into_iter()).map(|p| p.pid).find(|&pid| {
        procs::args(pid).is_some_and(|(args, _)| {
            args.first().is_some_and(|a| a.ends_with("launchd_sim"))
                && args.iter().any(|a| a.contains(&folder))
        })
    })
}

/// This feature is booting `device` (a UDID or AVD name): its line, as yet unstamped, is ours till
/// `stamp` ties it to the boot, looked for each second from now, so a quit early in the boot still
/// shuts it down. One whose boot never starts goes after 5 minutes.
pub(super) fn booted(data: &Path, device: &str) {
    let file = dir(data).join("booted");
    locked(data, || {
        let mut had: Vec<String> = (lines(&file).into_iter())
            .filter(|l| device_of(l) != device)
            .collect();
        had.push(device.into());
        put(&file, &had);
    });
    let (data, device) = (data.to_path_buf(), device.to_string());
    std::thread::spawn(move || {
        for _ in 0..300 {
            std::thread::sleep(std::time::Duration::from_secs(1));
            if tie(&data, &device) {
                return;
            }
        }
        stamp(&data, &device);
    });
}

/// Ties `device`'s unstamped line to the boot running now; whether there's no line left to tie.
fn tie(data: &Path, device: &str) -> bool {
    let file = dir(data).join("booted");
    if !lines(&file).iter().any(|l| l == device) {
        return true;
    }
    let Some(boot) = boot_id(device) else {
        return false;
    };
    locked(data, || {
        let now: Vec<String> = (lines(&file).into_iter())
            .map(|l| match l == device {
                true => format!("{device}\t{boot}"),
                false => l,
            })
            .collect();
        put(&file, &now);
    });
    true
}

/// The boot `booted` began is done or over: its line names the boot running now, or goes if none
/// does, so a later one isn't taken for ours.
pub(super) fn stamp(data: &Path, device: &str) {
    if !tie(data, device) {
        locked(data, || strip(&dir(data).join("booted"), &|l| l != device));
    }
}

/// Whether `d` runs on the very boot this feature started, or one it's starting and hasn't
/// stamped yet: one shut down and booted again by someone else isn't.
pub(super) fn ours(data: &Path, d: &Device) -> bool {
    let had = lines(&dir(data).join("booted"));
    if had.contains(&d.udid) {
        return true;
    }
    let Some(boot) = boot_id(&d.udid) else {
        return false;
    };
    had.contains(&format!("{}\t{boot}", d.udid))
}

/// The devices whose boot this feature started but a daemon gone since never stamped: each
/// stamped to the boot running now, or let go if none runs.
pub(super) fn unstamped(data: &Path) {
    for l in lines(&dir(data).join("booted")) {
        if !l.contains('\t') {
            stamp(data, &l);
        }
    }
}

/// Each stamped boot that has ended, by a shutdown outside Brigadier or a crash: its device, booted
/// again, isn't ours.
pub(super) fn lapsed(data: &Path) {
    let file = dir(data).join("booted");
    for l in lines(&file) {
        let Some((device, boot)) = l.split_once('\t') else {
            continue;
        };
        if boot_id(device).as_deref() != Some(boot) {
            locked(data, || strip(&file, &|x| x != l));
        }
    }
}

/// Every device this feature booted, which Remove and the app's quit stop.
pub(super) fn all_booted(data: &Path) -> Vec<String> {
    (lines(&dir(data).join("booted")).iter())
        .map(|l| device_of(l).to_string())
        .collect()
}

/// `device` runs on a boot this feature didn't start: it's the owner's, never shut down by a cleanup.
pub(super) fn disown(data: &Path, device: &str) {
    locked(data, || {
        strip(&dir(data).join("booted"), &|l| device_of(l) != device)
    });
}

/// `device` is shut down: one booted again by someone else isn't ours, and no session's old use of
/// it keeps a later one up.
pub(super) fn unbooted(data: &Path, device: &str) {
    locked(data, || {
        strip(&dir(data).join("booted"), &|l| device_of(l) != device);
        for f in files(data, "used") {
            strip(&f, &|l| l != device);
        }
    });
}

/// `device` was deleted or erased: every record of it goes, owed uninstalls too.
pub(super) fn drop_device(data: &Path, device: &str) {
    let on = format!("{device}\t");
    locked(data, || {
        strip(&dir(data).join("booted"), &|l| device_of(l) != device);
        for f in files(data, "used") {
            strip(&f, &|l| l != device);
        }
        for f in files(data, "apps") {
            strip(&f, &|l| !l.starts_with(&on));
        }
    });
}

/// Session `me` used `device`, so it stays up while `me` is live (D88).
/// Session `me`'s used file; Home's `@home:<project>` without the colon Windows refuses.
fn used_file(data: &Path, me: &str) -> PathBuf {
    dir(data).join("used").join(me.replace(':', "_"))
}

pub(super) fn used(data: &Path, me: &str, device: &str) {
    add(data, &used_file(data, me), device);
}

/// A Home draft's devices go with the session it started.
pub(super) fn transfer_used(data: &Path, from: &str, to: &str) {
    let (from, to) = (used_file(data, from), used_file(data, to));
    locked(data, || {
        let moved = lines(&from);
        if moved.is_empty() {
            return;
        }
        let mut had = lines(&to);
        had.extend(
            moved
                .into_iter()
                .filter(|d| !had.contains(d))
                .collect::<Vec<_>>(),
        );
        put(&to, &had);
        let _ = fs::remove_file(&from);
    });
}

/// Whether session `me` used a device.
pub(super) fn uses(data: &Path, me: &str) -> bool {
    used_file(data, me).is_file()
}

/// Session `me` was archived or is gone: the devices this feature booted that it used, to shut
/// down unless another session uses them (`in_use`).
pub(super) fn let_go(data: &Path, me: &str) -> Vec<String> {
    let file = used_file(data, me);
    locked(data, || {
        let mine = lines(&file);
        let _ = fs::remove_file(&file);
        let booted = lines(&dir(data).join("booted"));
        (mine.into_iter())
            .filter(|d| booted.iter().any(|l| device_of(l) == d))
            .collect()
    })
}

/// Each session's used file (by its file name) with the devices it names.
pub(super) fn all_used(data: &Path) -> Vec<(String, Vec<String>)> {
    locked(data, || {
        (sessions(data, "used").into_iter())
            .map(|id| (lines(&dir(data).join("used").join(&id)), id))
            .map(|(devices, id)| (id, devices))
            .collect()
    })
}

/// Whether any session's record names `device`.
pub(super) fn in_use(data: &Path, device: &str) -> bool {
    locked(data, || {
        (files(data, "used").iter()).any(|f| lines(f).iter().any(|l| l == device))
    })
}

/// Install an app and keep the verified install with its session for cleanup.
pub(super) fn install(
    data: &Path,
    me: &str,
    d: &Device,
    path: &str,
) -> Result<Option<String>, String> {
    let app = if let Some(serial) = &d.serial {
        Some(android::install(serial, path)?)
    } else {
        simctl::install(&d.udid, path)?
    };
    Ok(app.map(|(id, new)| {
        installed(data, me, &d.udid, &id, new);
        id
    }))
}

/// An ID goes straight to launch. An artifact first takes the same install path as `sim install`.
pub(super) fn launch_id<'a>(
    data: &Path,
    here: &dyn Fn() -> bool,
    me: &str,
    d: &Device,
    arg: &'a str,
) -> Result<Cow<'a, str>, String> {
    let Some(ext) = artifact_extension(arg).filter(|_| arg.contains(['/', '\\'])) else {
        return Ok(Cow::Borrowed(arg));
    };
    let expected = if d.android() { "apk" } else { "app" };
    if ext != expected {
        return Err(format!(
            "Not sent: {} takes a built .{expected}, and {arg} is a .{ext}.",
            d.name
        ));
    }
    if !Path::new(arg).is_absolute() {
        return Err("Not sent: give the artifact's absolute path in a launch step.".into());
    }
    let id = install(data, me, d, arg)?.ok_or_else(|| {
        format!("Installed {arg}. Launch stopped because the bundle ID couldn't be verified.")
    })?;
    installed_launch_ready(here, d, &id)?;
    Ok(Cow::Owned(id))
}

/// The install is already recorded. Recheck the launch after waiting and after arming its read-back.
pub(super) fn installed_launch_ready(
    here: &dyn Fn() -> bool,
    d: &Device,
    id: &str,
) -> Result<(), String> {
    let stopped = |why| format!("Installed {id}. Launch stopped. {why}");
    if !here() {
        return Err(stopped("The call was cancelled.".into()));
    }
    live::wait_for_owner(&d.udid).map_err(stopped)?;
    if d.android() {
        droid::verify(d).map_err(stopped)?;
    }
    if !here() {
        return Err(stopped("The call was cancelled.".into()));
    }
    Ok(())
}

/// Session `me` installed `app` on `device`: recorded if it wasn't there before (`new`), or if
/// another session's record already holds it, so that one's delete leaves it to `me`.
fn installed(data: &Path, me: &str, device: &str, app: &str, new: bool) {
    let line = format!("{device}\t{app}");
    if new || others(data, me, &line) {
        add(data, &dir(data).join("apps").join(me), &line);
    }
}

/// Every app any session installed on `device`, once each.
pub(super) fn on(data: &Path, device: &str) -> Vec<String> {
    let mut apps: Vec<String> = (fs::read_dir(dir(data).join("apps"))
        .into_iter()
        .flatten()
        .flatten())
    .filter(|e| e.file_name() != ".owed")
    .filter_map(|e| fs::read_to_string(e.path()).ok())
    .flat_map(|t| {
        t.lines()
            .filter_map(|l| l.strip_prefix(&format!("{device}\t")).map(String::from))
            .collect::<Vec<_>>()
    })
    .collect();
    apps.sort();
    apps.dedup();
    apps
}

/// Whether a session other than `me` has `line` in its record.
fn others(data: &Path, me: &str, line: &str) -> bool {
    (fs::read_dir(dir(data).join("apps"))
        .into_iter()
        .flatten()
        .flatten())
    .filter_map(|e| e.file_name().into_string().ok())
    .filter(|n| n != me && n != ".owed")
    .any(|n| {
        fs::read_to_string(dir(data).join("apps").join(n))
            .is_ok_and(|t| t.lines().any(|l| l == line))
    })
}

/// Whether a deleted session left an uninstall owed.
pub(super) fn owes(data: &Path) -> bool {
    dir(data).join("apps").join(".owed").is_file()
}

/// Session `me` is gone: its apps are owed an uninstall.
pub(super) fn gone(data: &Path, me: &str) {
    let apps = dir(data).join("apps");
    locked(data, || {
        let Ok(text) = fs::read_to_string(apps.join(me)) else {
            return;
        };
        let owed = apps.join(".owed");
        let mut had = lines(&owed);
        // An app another session also holds stays for that one.
        for l in text
            .lines()
            .filter(|l| !l.is_empty() && !others(data, me, l))
        {
            if !had.iter().any(|h| h == l) {
                had.push(l.into());
            }
        }
        put(&owed, &had);
        let _ = fs::remove_file(apps.join(me));
    });
}

/// `app` was uninstalled from `device` on purpose: no session owes it any more.
pub(super) fn remove_installed(data: &Path, device: &str, app: &str) {
    let line = format!("{device}\t{app}");
    locked(data, || {
        for f in files(data, "apps") {
            strip(&f, &|l| l != line);
        }
    });
}

/// Each owed uninstall `remove(device, app)` does (true) is struck off; the rest stay owed.
pub(super) fn settle_owed(data: &Path, remove: &dyn Fn(&str, &str) -> bool) {
    let owed = dir(data).join("apps").join(".owed");
    // The uninstalls run unlocked: a deletion meanwhile adds to the file and mustn't wait on adb.
    let text = locked(data, || lines(&owed));
    let done: Vec<&String> = (text.iter())
        .filter(|l| l.split_once('\t').is_some_and(|(d, a)| remove(d, a)))
        .collect();
    if done.is_empty() {
        return;
    }
    locked(data, || strip(&owed, &|l| !done.iter().any(|d| *d == l)));
}

/// This copy started its screen reader on the emulator `serial` running AVD `avd`.
pub(super) fn reader_started(data: &Path, serial: &str, avd: &str) {
    let line = format!("{serial}\t{avd}");
    add(data, &dir(data).join("readers"), &line);
}

/// The readers this copy started, each "serial\tavd", forgotten as they're handed over.
pub(super) fn take_readers(data: &Path) -> Vec<String> {
    let file = dir(data).join("readers");
    locked(data, || {
        let had = lines(&file);
        let _ = fs::remove_file(&file);
        had
    })
}

/// Add emulator made the AVD `name`: Brigadier's, deleted by Remove (D58).
pub(super) fn avd_added(data: &Path, name: &str) {
    add(data, &dir(data).join("avds"), name);
}

/// Every AVD Add emulator made and Remove hasn't deleted yet.
pub(super) fn avds_added(data: &Path) -> Vec<String> {
    lines(&dir(data).join("avds"))
}

/// Remove deleted the AVD `name`.
pub(super) fn avd_removed(data: &Path, name: &str) {
    locked(data, || strip(&dir(data).join("avds"), &|l| l != name));
}

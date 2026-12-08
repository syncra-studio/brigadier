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

fn dir(data: &Path) -> PathBuf {
    data.join("sim-records")
}

fn add(file: &Path, line: &str) {
    let _one = lock(&WRITE);
    let had = fs::read_to_string(file).unwrap_or_default();
    if had.lines().any(|l| l == line) {
        return;
    }
    let _ = fs::create_dir_all(file.parent().unwrap_or(file));
    let _ = fs::write(file, format!("{had}{line}\n"));
}

/// This feature booted `device` (a UDID or AVD name).
pub(super) fn booted(data: &Path, device: &str) {
    add(&dir(data).join("booted"), device);
}

/// Every device this feature booted, which Remove and the app's quit stop.
pub(super) fn all_booted(data: &Path) -> Vec<String> {
    let all = fs::read_to_string(dir(data).join("booted")).unwrap_or_default();
    all.lines().map(String::from).collect()
}

/// `device` was shut down through Brigadier: one booted again by someone else isn't ours.
pub(super) fn unbooted(data: &Path, device: &str) {
    let _one = lock(&WRITE);
    let file = dir(data).join("booted");
    let all = fs::read_to_string(&file).unwrap_or_default();
    let left: String = (all.lines())
        .filter(|l| *l != device)
        .map(|l| format!("{l}\n"))
        .collect();
    let _ = match left.is_empty() {
        true => fs::remove_file(&file),
        false => fs::write(&file, left),
    };
}

/// Session `me` used `device`, so it stays up while `me` is live (D88).
pub(super) fn used(data: &Path, me: &str, device: &str) {
    add(&dir(data).join("used").join(me), device);
}

/// Whether session `me` used a device.
pub(super) fn uses(data: &Path, me: &str) -> bool {
    dir(data).join("used").join(me).is_file()
}

/// Session `me` was archived or is gone: the devices this feature booted that it used, to shut
/// down unless another session uses them (`in_use`).
pub(super) fn let_go(data: &Path, me: &str) -> Vec<String> {
    let used = dir(data).join("used");
    let _one = lock(&WRITE);
    let Ok(mine) = fs::read_to_string(used.join(me)) else {
        return vec![];
    };
    let _ = fs::remove_file(used.join(me));
    let booted = fs::read_to_string(dir(data).join("booted")).unwrap_or_default();
    (mine.lines())
        .filter(|d| booted.lines().any(|b| b == *d))
        .map(String::from)
        .collect()
}

/// Whether any session's record names `device`.
pub(super) fn in_use(data: &Path, device: &str) -> bool {
    let _one = lock(&WRITE);
    (fs::read_dir(dir(data).join("used"))
        .into_iter()
        .flatten()
        .flatten())
    .filter_map(|e| fs::read_to_string(e.path()).ok())
    .any(|t| t.lines().any(|l| l == device))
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
        add(&dir(data).join("apps").join(me), &line);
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
    let _one = lock(&WRITE);
    let Ok(text) = fs::read_to_string(apps.join(me)) else {
        return;
    };
    // An app another session also holds stays for that one.
    let mine: String = (text.lines())
        .filter(|l| !others(data, me, l))
        .map(|l| format!("{l}\n"))
        .collect();
    let owed = apps.join(".owed");
    let had = fs::read_to_string(&owed).unwrap_or_default();
    if mine.is_empty() || fs::write(&owed, had + &mine).is_ok() {
        let _ = fs::remove_file(apps.join(me));
    }
}

/// Each owed uninstall `remove(device, app)` does (true) is struck off; the rest stay owed.
pub(super) fn settle_owed(data: &Path, remove: &dyn Fn(&str, &str) -> bool) {
    let owed = dir(data).join("apps").join(".owed");
    // The uninstalls run unlocked: a deletion meanwhile adds to the file and mustn't wait on adb.
    let Ok(text) = ({
        let _one = lock(&WRITE);
        fs::read_to_string(&owed)
    }) else {
        return;
    };
    let done: Vec<&str> = (text.lines())
        .filter(|l| l.split_once('\t').is_some_and(|(d, a)| remove(d, a)))
        .collect();
    let _one = lock(&WRITE);
    let now = fs::read_to_string(&owed).unwrap_or_default();
    let left: String = (now.lines())
        .filter(|l| !done.contains(l))
        .map(|l| format!("{l}\n"))
        .collect();
    let _ = match left.is_empty() {
        true => fs::remove_file(&owed),
        false => fs::write(&owed, left),
    };
}

/// Add emulator made the AVD `name`: Brigadier's, deleted by Remove (D58).
pub(super) fn avd_added(data: &Path, name: &str) {
    add(&dir(data).join("avds"), name);
}

/// Every AVD Add emulator made and Remove hasn't deleted yet.
pub(super) fn avds_added(data: &Path) -> Vec<String> {
    let all = fs::read_to_string(dir(data).join("avds")).unwrap_or_default();
    all.lines()
        .filter(|l| !l.is_empty())
        .map(String::from)
        .collect()
}

/// Remove deleted the AVD `name`.
pub(super) fn avd_removed(data: &Path, name: &str) {
    let _one = lock(&WRITE);
    let file = dir(data).join("avds");
    let left: String = (fs::read_to_string(&file).unwrap_or_default().lines())
        .filter(|l| *l != name)
        .map(|l| format!("{l}\n"))
        .collect();
    let _ = fs::write(file, left);
}

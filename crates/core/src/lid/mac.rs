//! macOS: `pmset disablesleep` through `sudo -n`, allowed by a sudoers rule for those two commands
//! alone. That's Brigadier's own, installed once behind an administrator prompt, or any other
//! keep-awake app's rule.

use super::{Battery, dry_run, marker};
use brigadier_frames::log::now_ms;
use core_foundation::array::{CFArray, CFArrayRef};
use core_foundation::base::{CFType, CFTypeRef, TCFType};
use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
use core_foundation::number::CFNumber;
use core_foundation::string::{CFString, CFStringRef};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::Duration;
use std::{fs, io, thread};

const SUDO: &str = "/usr/bin/sudo";
const PMSET: &str = "/usr/bin/pmset";
/// Sudo skips files in sudoers.d whose name has a dot, so the rule is checked as `RULE.new` first.
const RULE: &str = "/etc/sudoers.d/brigadier-lid-closed";

/// Every Mac shows the rows.
pub fn shown() -> bool {
    true
}

/// Installs the rule behind one administrator prompt.
pub fn install() -> io::Result<()> {
    let uid = unsafe { libc::getuid() };
    let rule =
        format!("#{uid} ALL=(root) NOPASSWD: {PMSET} disablesleep 1, {PMSET} disablesleep 0");
    let script = format!(
        "mkdir -p /etc/sudoers.d && echo '{rule}' > {RULE}.new && chmod 0440 {RULE}.new \
         && /usr/sbin/visudo -c -q -f {RULE}.new && mv -f {RULE}.new {RULE} || {{ rm -f {RULE}.new; exit 1; }}"
    );
    let prompt = "Brigadier wants to keep working with the lid closed. It asks once; after that it can only turn sleep off and on again.";
    let apple = format!(
        "do shell script \"{script}\" with administrator privileges with prompt \"{prompt}\""
    );
    let out = Command::new("/usr/bin/osascript")
        .args(["-e", &apple])
        .stdin(Stdio::null())
        .output()?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(io::Error::other(match err.contains("-128") {
            true => "The administrator password was not given.".to_string(),
            false => format!("Setting up failed: {}", err.trim()),
        }));
    }
    Ok(())
}

/// Whether sudo lets this user run both commands without a password: Brigadier's rule or another's.
pub fn authorized() -> bool {
    let Ok(out) = Command::new(SUDO)
        .args(["-n", "-l"])
        .stdin(Stdio::null())
        .output()
    else {
        return false;
    };
    out.status.success() && allows(&String::from_utf8_lossy(&out.stdout))
}

/// Reads `sudo -l`: an entry, wrapped lines joined, `(root|ALL) NOPASSWD: …` whose commands include
/// both `pmset disablesleep` values, the bare program, or `ALL`.
fn allows(listing: &str) -> bool {
    let Some((_, rules)) = listing.split_once("may run the following commands") else {
        return false;
    };
    let mut entries: Vec<String> = Vec::new();
    for line in rules.lines().skip(1) {
        match entries.last_mut() {
            Some(entry) if line.starts_with("        ") => entry.extend([" ", line.trim()]),
            _ if line.starts_with("    ") => entries.push(line.trim().to_string()),
            _ => {}
        }
    }
    entries.iter().any(|entry| {
        let Some((runas, commands)) = entry.strip_prefix('(').and_then(|e| e.split_once(')'))
        else {
            return false;
        };
        let users = runas.split(':').next().unwrap_or_default();
        if !users.split(',').any(|u| matches!(u.trim(), "root" | "ALL")) {
            return false;
        }
        let Some((_, commands)) = commands.split_once("NOPASSWD:") else {
            return false;
        };
        let specs: Vec<String> = commands
            .split(',')
            .map(|c| c.split_whitespace().collect::<Vec<_>>().join(" "))
            .collect();
        ["1", "0"].iter().all(|v| {
            specs
                .iter()
                .any(|s| s == "ALL" || s == PMSET || *s == format!("{PMSET} disablesleep {v}"))
        })
    })
}

/// `SleepDisabled` in `pmset -g`.
pub fn sleep_disabled() -> Option<bool> {
    let out = Command::new(PMSET).arg("-g").output().ok()?;
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .find_map(|line| {
            let mut words = line.split_whitespace();
            (words.next()? == "SleepDisabled").then(|| words.next() == Some("1"))
        })
}

fn pmset_disablesleep(on: bool) -> io::Result<()> {
    if dry_run() {
        eprintln!(
            "brigadierd: dry run: would run sudo -n pmset disablesleep {}",
            on as u8
        );
        return Ok(());
    }
    let v = if on { "1" } else { "0" };
    let out = Command::new(SUDO)
        .args(["-n", PMSET, "disablesleep", v])
        .stdin(Stdio::null())
        .output()?;
    match out.status.success() {
        true => Ok(()),
        false => Err(io::Error::other(
            String::from_utf8_lossy(&out.stderr).trim().to_string(),
        )),
    }
}

/// Disables sleep, the marker first so that it is undone even after a crash.
pub fn take(data: &Path) -> io::Result<Option<Child>> {
    let pid = std::process::id().to_string();
    fs::write(marker(data), &pid)?;
    if let Err(e) = pmset_disablesleep(true) {
        let _ = fs::remove_file(marker(data));
        return Err(e);
    }
    // Without it, sleep would stay off if this daemon were killed. A failed undo keeps the marker.
    match guard(&pid, &marker(data)) {
        Ok(guard) => Ok(Some(guard)),
        Err(e) => {
            if pmset_disablesleep(false).is_ok() {
                let _ = fs::remove_file(marker(data));
            }
            Err(io::Error::other(format!(
                "can't start the sleep guard: {e}"
            )))
        }
    }
}

/// Turns sleep back on.
pub fn restore(_data: &Path) -> io::Result<()> {
    pmset_disablesleep(false)
}

/// Sleep is one switch, not one per power plan: nothing to follow.
pub fn follow(_data: &Path) -> io::Result<()> {
    Ok(())
}

#[link(name = "IOKit", kind = "framework")]
unsafe extern "C" {
    fn IOPSCopyPowerSourcesInfo() -> CFTypeRef;
    fn IOPSCopyPowerSourcesList(info: CFTypeRef) -> CFArrayRef;
    fn IOPSGetPowerSourceDescription(info: CFTypeRef, source: CFTypeRef) -> CFDictionaryRef;
    fn IOPSGetProvidingPowerSourceType(info: CFTypeRef) -> CFStringRef;
}

/// What `pmset -g batt` reads, with no process: the first battery or UPS that tells its charge; none
/// on a Mac with neither.
pub fn battery() -> Option<Battery> {
    // The two copies are ours, released as they drop; what is only got is retained while read.
    unsafe {
        let info = IOPSCopyPowerSourcesInfo();
        let info = (!info.is_null()).then(|| CFType::wrap_under_create_rule(info))?;
        let list = IOPSCopyPowerSourcesList(info.as_CFTypeRef());
        let list: CFArray = (!list.is_null()).then(|| CFArray::wrap_under_create_rule(list))?;
        let from = IOPSGetProvidingPowerSourceType(info.as_CFTypeRef());
        let from = (!from.is_null()).then(|| CFString::wrap_under_get_rule(from))?;
        let percent = list.iter().find_map(|source| {
            let about = IOPSGetPowerSourceDescription(info.as_CFTypeRef(), *source);
            let about: CFDictionary<CFString, CFType> =
                (!about.is_null()).then(|| CFDictionary::wrap_under_get_rule(about))?;
            let read = |key| {
                let key = CFString::from_static_string(key);
                about.find(&key)?.downcast::<CFNumber>()?.to_i64()
            };
            let charge = read("Current Capacity")? * 100;
            u32::try_from(charge.checked_div(read("Max Capacity")?)?).ok()
        })?;
        Some(Battery {
            percent,
            used: from == "Battery Power",
        })
    }
}

/// A process of its own that restores sleep once the daemon is gone, unless a newer daemon took
/// the marker over.
fn guard(pid: &str, marker: &Path) -> io::Result<Child> {
    use std::os::unix::process::CommandExt;
    let restore = if dry_run() {
        ":"
    } else {
        "/usr/bin/sudo -n /usr/bin/pmset disablesleep 0"
    };
    // Blocks on stdin EOF (zero wakeups while the daemon lives); if stdin closes early, falls back
    // to polling the daemon's pid before restoring sleep.
    let script = format!(
        r#"cat >/dev/null
while kill -0 "$1" 2>/dev/null; do sleep 5; done
if [ "$(cat "$2" 2>/dev/null)" = "$1" ]; then {restore} && rm -f "$2"; fi"#
    );
    Command::new("/bin/sh")
        .args(["-c", &script, "brigadier-sleep-guard", pid])
        .arg(marker)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
}

/// powerd takes a moment to apply sleep coming back on and refuses until then, so a few tries.
/// Says when it asked, once macOS took it.
pub fn sleep_if_lid_closed() -> Option<u64> {
    for _ in 0..10 {
        let out = Command::new("/usr/sbin/ioreg")
            .args(["-r", "-k", "AppleClamshellState", "-d", "1"])
            .output()
            .ok()?;
        let report = String::from_utf8_lossy(&out.stdout);
        // Open, or plugged in with an external display (the closed lid doesn't sleep it): leave it.
        if !report.contains("\"AppleClamshellState\" = Yes")
            || !report.contains("\"AppleClamshellCausesSleep\" = Yes")
        {
            return None;
        }
        let at = now_ms();
        if Command::new(PMSET)
            .arg("sleepnow")
            .stdout(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
        {
            return Some(at);
        }
        thread::sleep(Duration::from_millis(500));
    }
    None
}

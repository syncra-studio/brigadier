//! Apps on an Android emulator: reading an APK's package, installing, uninstalling and launching.

use super::{adb, exe, sdk, shell};
use brigadier_core::adapters::setup;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

/// The SDK's newest build-tools' aapt2, which reads an APK's package without installing it.
fn aapt2() -> Option<PathBuf> {
    let tools = sdk()?.join("build-tools");
    let version = |p: &Path| -> Vec<u32> {
        let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
        name.split(['.', '-'])
            .filter_map(|n| n.parse().ok())
            .collect()
    };
    let mut all: Vec<PathBuf> = (fs::read_dir(tools).ok()?.filter_map(Result::ok))
        .map(|e| e.path().join(exe("aapt2")))
        .filter(|p| p.is_file())
        .collect();
    all.sort_by_key(|p| p.parent().map(version));
    all.pop()
}

/// `apk`'s package, read from the file before anything is installed: from its manifest (apk.rs), else by
/// build-tools' aapt2 when the SDK has them.
fn apk_package(apk: &str) -> Result<String, String> {
    if let Some(p) = super::super::apk::package(apk) {
        return Ok(p);
    }
    let unread = format!(
        "Not installed: {apk} doesn't read as an APK: its AndroidManifest.xml names no package."
    );
    let tool = aapt2().ok_or(unread.clone())?;
    let o = setup::run(Command::new(tool).args(["dump", "packagename", apk]), 30)?;
    let out = String::from_utf8_lossy(&o.stdout).trim().to_string();
    match o.status.success() && !out.is_empty() && !out.contains(char::is_whitespace) {
        true => Ok(out),
        false => {
            let err = String::from_utf8_lossy(&o.stderr);
            let line = err.lines().find(|l| !l.trim().is_empty());
            Err(line.map_or(unread, |l| {
                format!("Not installed: {apk} doesn't read as an APK: {}", l.trim())
            }))
        }
    }
}

/// Whether `package` is on the device; an error when the device didn't say, never a guess.
fn has(serial: &str, package: &str) -> Result<bool, String> {
    let out = shell(serial, &["pm", "list", "packages", package], 30)?;
    Ok(out
        .lines()
        .any(|l| l.trim() == format!("package:{package}")))
}

/// Installs `apk`; its package, read from the APK before installing and found on the device after,
/// and whether it wasn't there before.
pub(in super::super) fn install(serial: &str, apk: &str) -> Result<(String, bool), String> {
    let package = apk_package(apk)?;
    // Ours to uninstall later only once the device said it wasn't there.
    let had = has(serial, &package)?;
    let out = adb(&["-s", serial, "install", "-r", "-t", apk], 300)?;
    if !out.contains("Success") {
        let line = out.lines().rev().find(|l| !l.trim().is_empty());
        return Err(format!(
            "adb install: {}",
            line.unwrap_or("it failed").trim()
        ));
    }
    match has(serial, &package)? {
        true => Ok((package, !had)),
        false => Err(format!(
            "adb install said Success, but {package} isn't on the device."
        )),
    }
}

/// Whether `package` is off the device now, uninstalled here or already gone.
pub(in super::super) fn uninstall(serial: &str, package: &str) -> bool {
    adb(&["-s", serial, "uninstall", package], 60).is_ok_and(|o| o.contains("Success"))
        || has(serial, package) == Ok(false)
}

/// Starts `package` fresh at its launcher activity; its pid.
pub(in super::super) fn launch(serial: &str, package: &str) -> Result<String, String> {
    let found = shell(
        serial,
        &["cmd", "package", "resolve-activity", "--brief", package],
        30,
    )?;
    let Some(activity) = found.lines().rev().map(str::trim).find(|l| l.contains('/')) else {
        return Err(format!(
            "Not sent: {package} has no launcher activity on this device: is it installed?"
        ));
    };
    let out = shell(serial, &["am", "start", "-W", "-S", "-n", activity], 60)?;
    if let Some(e) = out.lines().find(|l| l.starts_with("Error")) {
        return Err(format!("am start: {}", e.trim()));
    }
    Ok(shell(serial, &["pidof", package], 10)
        .unwrap_or_default()
        .trim()
        .into())
}

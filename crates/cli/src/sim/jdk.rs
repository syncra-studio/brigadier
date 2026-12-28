//! Extensions › Simulators' Build tools. Gradle runs on a JDK it can't fetch itself: the Android
//! Gradle Plugin 9.5 needs 17 or newer (developer.android.com/build/releases/gradle-plugin). With
//! none found, Brigadier puts in the JetBrains Runtime, the JDK Google recommends and Android Studio
//! bundles (developer.android.com/build/jdks), pinned, under `<data>/jdk/`, fetched as sdk.rs fetches
//! Google's zips; Remove deletes it. Gradle fetches the SDK platforms and build-tools itself, under
//! the SDK licence Android's Install accepts.

use super::sdk::{Zip, fetch};
use brigadier_core::adapters::setup;
use brigadier_frames::system;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;
use std::{fs, thread};

pub(super) const VERSION: &str = "21.0.11";
const BUILD: &str = "b1163.125";
/// Each system's JBRSDK: its platform, length and sha512, from its release page (JetBrains/
/// JetBrainsRuntime, jbr-release-21.0.11b1163.125).
const PINS: [(&str, u64, &str); 6] = [
    (
        "osx-aarch64",
        232533203,
        "4b2769d097547b70df3cd8ff49d137579acb7fea874419052ec3450565665dc3262caa9a7a9f7e9ca611fd02650eb002845b3cd029cebc300eb00dd00ef45c43",
    ),
    (
        "osx-x64",
        234820930,
        "f04b98392ba10e5151ed9103297dc297ff608e6f1585ad7a7d7d45617cb16890ea8e606ff5fe9d267455efa7d3f15cd6155c451caca8c111c30967a9e7b5f49d",
    ),
    (
        "linux-aarch64",
        239403579,
        "3943662d179c9ec41ea383ef8382bc861dcb21207d6cc378600b56e409218d9e868ac96ec48c6878af8036c23a4220881e5a73d02e75e0416a1e308ae413c3d8",
    ),
    (
        "linux-x64",
        241262169,
        "690fbea6224aeb57478f98ad56671fdbb6e927b3513555e78088f276552c554fe672705e9c6da4a65ed8279846f42e0756bae539d8282bee01f78d2fd68f846a",
    ),
    (
        "windows-aarch64",
        258989368,
        "ce525bf785b42b1467534cd872da57580b1141f47f2bfa92138f66bdb2284430b9f926a11f09dd1543f904cd422e30c3a47b5a60605b0d8ca3031c38ef69a38c",
    ),
    (
        "windows-x64",
        279324417,
        "0442a85fb203a70879701396df5f1bb347332ac680c511f078de17d4861c91fe8075115f6a9d3325f07e083f36eb6a9f532a07cab541a8649703d900dfc04022",
    ),
];

/// A JDK 17 or newer the system already has, as Gradle finds it: the user's JAVA_HOME, else `java`
/// on the login PATH (macOS's `/usr/bin/java` fails when there's none). Its version and home; a
/// runtime without `javac` can't build, so it doesn't count.
pub(super) fn system() -> Option<(String, PathBuf)> {
    let exe = |name: &str| {
        if cfg!(windows) {
            format!("{name}.exe")
        } else {
            name.into()
        }
    };
    let home = (setup::login().vars.get("JAVA_HOME").cloned())
        .or_else(|| std::env::var("JAVA_HOME").ok())
        .map(|h| PathBuf::from(h).join("bin").join(exe("java")))
        .filter(|j| j.is_file());
    let java = home.or_else(|| setup::find("java", &[]))?;
    let o = system::run(
        Command::new(java).args(["-XshowSettings:properties", "-version"]),
        15,
    )
    .ok()?;
    let text = String::from_utf8_lossy(&o.stderr);
    let prop = |k: &str| {
        (text.lines())
            .find_map(|l| l.trim().strip_prefix(k)?.trim_start().strip_prefix('='))
            .map(|v| v.trim().to_string())
    };
    // "1.8" and older don't read, and are too old anyway.
    let spec: u32 = prop("java.specification.version")?.parse().ok()?;
    let home = PathBuf::from(prop("java.home")?);
    (o.status.success() && spec >= 17 && home.join("bin").join(exe("javac")).is_file())
        .then_some(())?;
    Some((prop("java.version")?, home))
}

pub(super) fn install(
    data: &Path,
    progress: &dyn Fn(&'static str, u64, u64),
) -> Result<(), String> {
    let platform = match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => "osx-aarch64",
        ("macos", _) => "osx-x64",
        ("linux", "aarch64") => "linux-aarch64",
        ("linux", _) => "linux-x64",
        ("windows", "aarch64") => "windows-aarch64",
        ("windows", _) => "windows-x64",
        _ => return Err("There's no JetBrains Runtime for this computer.".into()),
    };
    let (_, size, sum) = PINS
        .iter()
        .find(|(p, ..)| *p == platform)
        .ok_or("No pin.")?;
    let zip = Zip {
        url: format!(
            "https://cache-redirector.jetbrains.com/intellij-jbr/jbrsdk-{VERSION}-{platform}-{BUILD}.tar.gz"
        ),
        size: *size,
        sum: sum.to_string(),
    };
    let part = data.join("jdk.part");
    let _ = fs::remove_dir_all(&part);
    fs::create_dir_all(part.join("home")).map_err(|e| e.to_string())?;
    let file = part.join("jdk.tar.gz");
    let (got, stop) = (AtomicU64::new(0), AtomicBool::new(false));
    let done = thread::scope(|s| {
        let fetching = s.spawn(|| fetch(&zip, &file, &got, &stop));
        while !fetching.is_finished() {
            progress("", got.load(Ordering::Relaxed), zip.size);
            thread::sleep(Duration::from_millis(500));
        }
        fetching
            .join()
            .unwrap_or(Err("The download stopped.".into()))
    });
    let unpacked = done.and_then(|()| {
        let mut tar = brigadier_frames::spawn::windowless("tar");
        tar.arg("-xzf").arg(&file).arg("-C").arg(part.join("home"));
        let o = system::run(tar.args(["--strip-components", "1"]), 300)?;
        o.status
            .success()
            .then_some(())
            .ok_or("The JDK didn't unpack.".to_string())?;
        let _ = fs::remove_dir_all(data.join("jdk"));
        fs::rename(part.join("home"), data.join("jdk")).map_err(|e| e.to_string())?;
        system::jdk_home(data)
            .map(|_| ())
            .ok_or("The JDK unpacked without java in it.".into())
    });
    let _ = fs::remove_dir_all(&part);
    unpacked
}

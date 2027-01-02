//! Add-ons › Simulators' Android Install: Google's zips fetched by Brigadier itself, eight
//! ranges at a time per zip and all at once (Google's `android sdk install` takes one connection,
//! a fraction of the line), each checked by its sha1 and unpacked by the CLI as it lands, into the
//! standard SDK folder; then, where the user has no emulator, one phone on the image installed.

mod archive;

use self::archive::{STOPPED, archive};
pub(super) use self::archive::{Zip, fetch};
use super::android;
use super::setup::{REPO, android_cli, cli, curl};
use serde_json::{Value, json};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;
use std::{fs, thread};

const PLAY: &str = "google_apis_playstore";
const IMAGES: &str =
    "https://dl.google.com/android/repository/sys-img/google_apis_playstore/sys-img2-4.xml";

pub(super) fn install(
    data: &Path,
    progress: &dyn Fn(&'static str, u64, u64),
) -> Result<(), String> {
    let os = match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => "darwin_arm64",
        ("macos", _) => "darwin_x86_64",
        ("linux", "aarch64") => "linux_arm64",
        ("linux", _) => "linux_x86_64",
        ("windows", "x86_64") => "windows_x86_64",
        _ => return Err("Google has no Android SDK for this computer.".into()),
    };
    let exe = if cfg!(windows) {
        "android.exe"
    } else {
        "android"
    };
    let sdk = android::sdk()
        .or_else(android::standard)
        .ok_or("No home folder for the SDK.")?;
    let home = data.join("android");
    fs::create_dir_all(home.join("home")).map_err(|e| e.to_string())?;
    progress("tool", 0, 0);
    if cli(data).is_none() {
        let part = home.join(".android.part");
        let url = format!("https://dl.google.com/android/cli/latest/{os}/{exe}");
        curl(&["-o", &part.to_string_lossy(), &url], 300)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&part, fs::Permissions::from_mode(0o755));
        }
        fs::rename(&part, home.join(exe)).map_err(|e| e.to_string())?;
    }
    let list = step(data, &sdk, &["sdk", "list", "--all"], &|| {})?;
    let list = String::from_utf8_lossy(&list);
    let abi = if std::env::consts::ARCH == "aarch64" {
        "arm64-v8a"
    } else {
        "x86_64"
    };
    let image =
        newest_image(&list, abi).ok_or("Google lists no Google Play image for this computer.")?;
    // What's missing, from Google's lists: each zip's url, size and sha1.
    let text = |url| {
        curl(&[url], 60).map_or_else(
            |_| String::new(),
            |b| String::from_utf8_lossy(&b).into_owned(),
        )
    };
    let (repo, images) = (text(REPO), text(IMAGES));
    let missing = (["platform-tools", "emulator", image.as_str()].into_iter())
        .filter(|p| !sdk.join(p).join("package.xml").is_file())
        .map(|p| {
            let (xml, list) = match p.starts_with("system-images/") {
                true => (&images, IMAGES),
                false => (&repo, REPO),
            };
            let zip = archive(xml, list, &p.replace('/', ";"))
                .ok_or(format!("Google's list has no {p} for this computer."))?;
            Ok((p, zip))
        })
        .collect::<Result<Vec<_>, String>>()?;
    let total = missing.iter().map(|(_, z)| z.size).sum::<u64>();
    let got = AtomicU64::new(0);
    let stop = AtomicBool::new(false);
    let tick = || {
        let got = got.load(Ordering::Relaxed);
        progress(if got < total { "download" } else { "unpack" }, got, total)
    };
    // In the SDK folder, so each moves into the CLI's cache without a copy.
    let stage = sdk.join(".brigadier-downloads");
    let _ = fs::remove_dir_all(&stage);
    fs::create_dir_all(&stage).map_err(|e| e.to_string())?;
    let done = thread::scope(|s| {
        let fetches: Vec<_> = (missing.iter())
            .map(|(_, z)| s.spawn(|| fetch(z, &stage.join(&z.sum), &got, &stop)))
            .collect();
        // Each unpacks once its zip and those before it are in: the image needs the emulator.
        // shortcut: `android sdk install` takes a finished zip from `.sdk/arch/<sha1>`, its own
        // undocumented cache, and clears the rest of it, so one goes in at a time. If that cache
        // moves, the CLI downloads the package itself, slower; upgrade if Google documents a way.
        let unpack = || -> Result<(), String> {
            let mut fetches = fetches.into_iter().zip(&missing);
            while let Some((fetching, (p, z))) = fetches.next() {
                while !fetching.is_finished() {
                    tick();
                    thread::sleep(Duration::from_millis(500));
                }
                let joined = |f: thread::ScopedJoinHandle<Result<(), String>>| {
                    f.join().unwrap_or(Err("The download stopped.".into()))
                };
                if let Err(e) = joined(fetching) {
                    // One failing stops the rest: what's said is its reason, not their stop.
                    stop.store(true, Ordering::Relaxed);
                    let rest = fetches.filter_map(|(f, _)| joined(f).err());
                    return Err(std::iter::once(e)
                        .chain(rest)
                        .find(|e| e != STOPPED)
                        .unwrap_or_else(|| STOPPED.into()));
                }
                let arch = sdk.join(".sdk/arch");
                fs::create_dir_all(&arch).map_err(|e| e.to_string())?;
                fs::rename(stage.join(&z.sum), arch.join(&z.sum)).map_err(|e| e.to_string())?;
                step(data, &sdk, &["sdk", "install", p], &tick)?;
            }
            Ok(())
        };
        let done = unpack();
        stop.store(true, Ordering::Relaxed);
        done
    });
    let _ = fs::remove_dir_all(&stage);
    done?;
    // The user's own emulators are the ones to use: a phone is made only where there's none.
    if !android::devices().is_empty() {
        return Ok(());
    }
    progress("phone", 0, 0);
    // A Pixel 10 since D72; an install from before keeps its Medium Phone till Remove and Install again.
    let name = phone("Brigadier_Pixel_10", "Pixel 10", &image, abi)?;
    fs::create_dir_all(data.join("sim-records")).map_err(|e| e.to_string())?;
    fs::write(data.join("sim-records/avd-name"), name).map_err(|e| e.to_string())?;
    Ok(())
}

/// A Brigadier phone, written as avdmanager writes one, on the image just installed: `android
/// emulator create` takes an image of its own choosing and downloads it too. One already there is
/// used as it is.
fn phone(name: &str, display: &str, image: &str, abi: &str) -> Result<String, String> {
    let avd = android::avd_home().ok_or("No folder for emulators.")?;
    let dir = avd.join(format!("{name}.avd"));
    let write = |p: PathBuf, text: String| fs::write(p, text).map_err(|e| e.to_string());
    if !dir.join("config.ini").is_file() {
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let cpu = if abi == "arm64-v8a" {
            "arm64"
        } else {
            "x86_64"
        };
        // Google Play's image has the Play services passkeys and Google sign-in need.
        let tag = image.split('/').nth(2).unwrap_or("google_apis");
        let play = tag == PLAY;
        let shown = if play { "Google Play" } else { "Google APIs" };
        // Android Studio's Pixel 10 (D72): by its device name the emulator turns on the Pixel 10's own rounded
        // corners and punch-hole, which the view's frame then reads. Without hw.keyboard key events do nothing;
        // without hw.mainKeys=no SystemUI's edge-back gesture is off, so a side swipe does nothing.
        write(
            dir.join("config.ini"),
            format!(
                "avd.ini.encoding=UTF-8\nAvdId={name}\navd.ini.displayname={display}\n\
                 abi.type={abi}\nhw.cpu.arch={cpu}\nimage.sysdir.1={image}/\ntag.id={tag}\n\
                 tag.display={shown}\nPlayStore.enabled={play}\nhw.device.name=pixel_10\n\
                 hw.lcd.width=1080\nhw.lcd.height=2424\nhw.lcd.density=420\nhw.ramSize=2048\n\
                 hw.cpu.ncore=4\n\
                 disk.dataPartition.size=6G\nhw.gpu.enabled=yes\nhw.keyboard=yes\nhw.mainKeys=no\n"
            ),
        )?;
    }
    let target = image.split('/').nth(1).unwrap_or_default();
    let ini = avd.join(format!("{name}.ini"));
    if ini.is_file() {
        return Ok(name.into());
    }
    write(
        ini,
        format!(
            "avd.ini.encoding=UTF-8\npath={}\ntarget={target}\n",
            dir.display()
        ),
    )?;
    Ok(name.into())
}

/// A phone Install or Add made before it had `hw.mainKeys=no` gets it, so its side swipes go back; the user's
/// own are left as they are.
pub(super) fn main_keys(data: &Path, avd: &str) {
    let install = fs::read_to_string(data.join("sim-records/avd-name")).unwrap_or_default();
    let ours = install.trim() == avd || super::records::avds_added(data).iter().any(|a| a == avd);
    let Some(home) = android::avd_home().filter(|_| ours) else {
        return;
    };
    let ini = fs::read_to_string(home.join(format!("{avd}.ini"))).unwrap_or_default();
    let at = android::ini(&ini, "path").map_or(home.join(format!("{avd}.avd")), PathBuf::from);
    let config = at.join("config.ini");
    if let Ok(text) = fs::read_to_string(&config)
        && android::ini(&text, "hw.mainKeys").is_none()
    {
        let _ = fs::write(&config, format!("{}\nhw.mainKeys=no\n", text.trim_end()));
    }
}

/// The phone image Install set up, else one an emulator already there (Android Studio's) runs, with its
/// ABI: `system-images/android-37.0/google_apis/arm64-v8a`.
fn usual_image(data: &Path, home: &Path) -> Option<String> {
    let install = fs::read_to_string(data.join("sim-records/avd-name")).unwrap_or_default();
    let any = || {
        (fs::read_dir(home).ok()?.flatten())
            .filter(|e| e.path().extension().is_some_and(|x| x == "avd"))
            .filter_map(|e| fs::read_to_string(e.path().join("config.ini")).ok())
            .find(|c| android::ini(c, "image.sysdir.1").is_some())
    };
    let config = (fs::read_to_string(home.join(format!("{}.avd/config.ini", install.trim()))).ok())
        .or_else(any)?;
    Some(
        android::ini(&config, "image.sysdir.1")?
            .trim_end_matches('/')
            .to_string(),
    )
}

/// Add emulator…'s choices: each Google Play phone image installed, newest first, each with the Pixel 10
/// Install's phone is (D72); picked to start with, Install's image.
pub(super) fn phone_choices(data: &Path) -> Result<Value, String> {
    let sdk = android::sdk().ok_or("Install Android in Add-ons › Simulators first.")?;
    let home = android::avd_home().ok_or("No folder for emulators.")?;
    let mut images = vec![];
    for level in fs::read_dir(sdk.join("system-images"))
        .into_iter()
        .flatten()
        .flatten()
    {
        let name = level.file_name().to_string_lossy().into_owned();
        let Some(version) = name.strip_prefix("android-") else {
            continue;
        };
        let Ok(number) = version
            .split('.')
            .map(str::parse::<u32>)
            .collect::<Result<Vec<_>, _>>()
        else {
            continue;
        };
        let abi = if cfg!(target_arch = "aarch64") {
            "arm64-v8a"
        } else {
            "x86_64"
        };
        let image = format!("system-images/{name}/{PLAY}/{abi}");
        if sdk.join(&image).is_dir() {
            images.push((number, image, format!("Android {version}")));
        }
    }
    let usual = usual_image(data, &home).filter(|id| {
        id.starts_with("system-images/")
            && id.split('/').nth(2) == Some(PLAY)
            && id.split('/').all(|part| {
                !part.is_empty()
                    && part
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
                    && part != "."
                    && part != ".."
            })
            && sdk.join(id).is_dir()
    });
    if let Some(id) = &usual
        && !images.iter().any(|(_, image, _)| image == id)
        && let Some(version) = id
            .split('/')
            .nth(1)
            .and_then(|level| level.strip_prefix("android-"))
    {
        images.push((vec![], id.clone(), format!("Android {version}")));
    }
    images.sort_by(|a, b| b.0.cmp(&a.0));
    let first = images
        .first()
        .ok_or("No Google Play image for a new phone yet: `brigadier sim install android --accept-licence` fetches it, and the phones there stay as they are.")?
        .1
        .clone();
    let picked = usual
        .filter(|i| images.iter().any(|(_, id, _)| id == i))
        .unwrap_or(first);
    Ok(json!({
        "runtimes": images.iter().map(|(_, id, name)| json!({"id": id, "name": name, "kinds": [{"id": "pixel_10", "name": "Pixel 10"}]})).collect::<Vec<_>>(),
        "runtime": picked,
        "kind": "pixel_10",
    }))
}

/// Add emulator… (D58): a Pixel 10 like Install's on `image`, named `named` or "Pixel 10",
/// numbered only when an AVD already has that name; its AVD id and name.
pub(super) fn add_phone(
    data: &Path,
    image: &str,
    named: Option<&str>,
) -> Result<(String, String), String> {
    let home = android::avd_home().ok_or("No folder for emulators.")?;
    let choices = phone_choices(data)?;
    if !choices["runtimes"]
        .as_array()
        .is_some_and(|runtimes| runtimes.iter().any(|each| each["id"] == image))
    {
        return Err("Pick an installed Android OS.".into());
    }
    let abi = image.rsplit('/').next().unwrap_or("arm64-v8a");
    let taken: Vec<String> = android::devices().into_iter().map(|d| d.name).collect();
    let name = super::create::free_name(named.unwrap_or("Pixel 10"), &taken);
    // An AVD's id takes only letters, digits, '.', '_' and '-'.
    let base: String = (named.unwrap_or("Brigadier Pixel 10").chars())
        .map(|c| match c.is_ascii_alphanumeric() || ".-".contains(c) {
            true => c,
            false => '_',
        })
        .collect();
    let base = match base.trim_matches('_') {
        "" => "Brigadier_Pixel_10",
        b => b,
    };
    let id = (1..)
        .map(|n| match n {
            1 => base.to_string(),
            n => format!("{base}_{n}"),
        })
        .find(|id| {
            !home.join(format!("{id}.ini")).exists() && !home.join(format!("{id}.avd")).exists()
        })
        .ok_or("No free emulator name.")?;
    let id = phone(&id, &name, image, abi)?;
    Ok((id, name))
}

/// The highest `system-images/android-<n>/google_apis_playstore/<abi>`, not an extension level's.
fn newest_image(list: &str, abi: &str) -> Option<String> {
    let tail = format!("/{PLAY}/{abi}");
    (list.split_whitespace())
        .filter(|w| w.starts_with("system-images/android-") && w.ends_with(&tail))
        .filter_map(|w| {
            let level = w
                .strip_prefix("system-images/android-")?
                .split('/')
                .next()?;
            let n: Vec<u32> = level
                .split('.')
                .map(|p| p.parse().ok())
                .collect::<Option<_>>()?;
            Some((n, w.to_string()))
        })
        .max()
        .map(|(_, w)| w)
}

/// One `android` CLI step to its end, `tick` every 2 s meanwhile; its output, or its words.
fn step(data: &Path, sdk: &Path, args: &[&str], tick: &dyn Fn()) -> Result<Vec<u8>, String> {
    let mut c = android_cli(data, sdk).ok_or("Google's android CLI isn't there.")?;
    let mut child = c
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Google's android CLI didn't start: {e}"))?;
    let mut out = child.stdout.take().ok_or("no output")?;
    let mut err = child.stderr.take().ok_or("no output")?;
    let reader = thread::spawn(move || {
        let mut b = vec![];
        let _ = out.read_to_end(&mut b);
        b
    });
    let errs = thread::spawn(move || {
        let mut b = String::new();
        let _ = err.read_to_string(&mut b);
        b
    });
    let status = loop {
        if let Ok(Some(s)) = child.try_wait() {
            break s;
        }
        tick();
        thread::sleep(Duration::from_secs(2));
    };
    let out = reader.join().unwrap_or_default();
    let errs = errs.join().unwrap_or_default();
    match status.success() {
        true => Ok(out),
        false => {
            let text = format!("{errs}\n{}", String::from_utf8_lossy(&out));
            let line = (text.lines().rev())
                .find(|l| !l.trim().is_empty())
                .unwrap_or("it failed");
            Err(format!("android {}: {}", args.join(" "), line.trim()))
        }
    }
}

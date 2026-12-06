//! Settings › Simulators' Android Install: Google's zips fetched by Brigadier itself, eight
//! ranges at a time per zip and all at once (Google's `android sdk install` takes one connection,
//! a fraction of the line), each checked by its sha1 and unpacked by the CLI as it lands, into the
//! standard SDK folder; then Brigadier's one phone on the image installed.

use super::android;
use super::setup::{REPO, android_cli, cli, curl};
use sha1::{Digest, Sha1};
use sha2::Sha512;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;
use std::{fs, thread};

const IMAGES: &str = "https://dl.google.com/android/repository/sys-img/google_apis/sys-img2-4.xml";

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
        newest_image(&list, abi).ok_or("Google lists no Google APIs image for this computer.")?;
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
        // Android Studio's Pixel 10 (D72): by its device name the emulator turns on the Pixel 10's own rounded
        // corners and punch-hole, which the view's frame then reads. Without hw.keyboard key events do nothing.
        write(
            dir.join("config.ini"),
            format!(
                "avd.ini.encoding=UTF-8\nAvdId={name}\navd.ini.displayname={display}\n\
                 abi.type={abi}\nhw.cpu.arch={cpu}\nimage.sysdir.1={image}/\ntag.id=google_apis\n\
                 tag.display=Google APIs\nPlayStore.enabled=false\nhw.device.name=pixel_10\n\
                 hw.lcd.width=1080\nhw.lcd.height=2424\nhw.lcd.density=420\nhw.ramSize=2048\n\
                 hw.cpu.ncore=4\n\
                 disk.dataPartition.size=6G\nhw.gpu.enabled=yes\nhw.keyboard=yes\n"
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

/// Add emulator… (D58): another phone like Install's, on the same image, under the next free name.
/// With no Install of Brigadier's, an emulator already there (Android Studio's) gives the image.
pub(super) fn add_phone(data: &Path) -> Result<String, String> {
    let home = android::avd_home().ok_or("No folder for emulators.")?;
    let install = fs::read_to_string(data.join("sim-records/avd-name")).unwrap_or_default();
    let install = install.trim();
    let any = || {
        (fs::read_dir(&home).ok()?.flatten())
            .filter(|e| e.path().extension().is_some_and(|x| x == "avd"))
            .filter_map(|e| fs::read_to_string(e.path().join("config.ini")).ok())
            .find(|c| android::ini(c, "image.sysdir.1").is_some())
    };
    let config = (fs::read_to_string(home.join(format!("{install}.avd/config.ini"))).ok())
        .or_else(any)
        .ok_or("Install Android in Settings › Simulators first.")?;
    let image =
        android::ini(&config, "image.sysdir.1").ok_or("Install's phone has no system image.")?;
    let abi = android::ini(&config, "abi.type").unwrap_or("arm64-v8a".into());
    let n = (2..)
        .find(|n| !home.join(format!("Brigadier_Phone_{n}.ini")).exists())
        .unwrap_or(2);
    phone(
        &format!("Brigadier_Phone_{n}"),
        &format!("Phone {n}"),
        image.trim_end_matches('/'),
        &abi,
    )
}

/// One package's zip for this computer, from Google's repository list at `list` (`path` as
/// `system-images;android-37.0;google_apis;arm64-v8a`), on the stable channel `sdk install` takes.
fn archive(xml: &str, list: &str, path: &str) -> Option<Zip> {
    let os = if cfg!(target_os = "macos") {
        "macosx"
    } else {
        std::env::consts::OS
    };
    let arch = if std::env::consts::ARCH == "aarch64" {
        "aarch64"
    } else {
        "x64"
    };
    let open = format!("<remotePackage path=\"{path}\">");
    let a = (xml.match_indices(&open))
        .filter_map(|(i, _)| xml[i..].split("</remotePackage>").next())
        .filter(|p| p.contains("<channelRef ref=\"channel-0\""))
        .flat_map(|p| p.split("<archive>").skip(1))
        .find(|a| {
            let fits = |tag: &str, want: &str| {
                a.split_once(&format!("<{tag}>"))
                    .is_none_or(|(_, rest)| rest.starts_with(want))
            };
            fits("host-os", os) && fits("host-arch", arch)
        })?;
    let tag = |open: &str| Some(a.split_once(open)?.1.split('<').next()?.trim().to_string());
    let sha1 = tag("<checksum type=\"sha1\">")?.to_ascii_lowercase();
    let file = tag("<url>")?;
    // A name in the list's folder; the sha1 names files, so it's only hex.
    let ok = sha1.len() == 40 && sha1.bytes().all(|b| b.is_ascii_hexdigit());
    if !ok || file.contains('/') || file.contains("..") {
        return None;
    }
    Some(Zip {
        url: format!("{}/{file}", list.rsplit_once('/')?.0),
        size: tag("<size>")?.parse().ok()?,
        sum: sha1,
    })
}

/// A file to fetch: where, how long, and its sha1 (Google's lists) or sha512 (jdk.rs's pin).
pub(super) struct Zip {
    pub url: String,
    pub size: u64,
    pub sum: String,
}

/// How many ranges of one zip download side by side (one connection gets a fraction of the line),
/// each taking the next piece as it ends, so all stay busy to the last byte.
const RANGES: u64 = 8;
const PIECE: u64 = 32 << 20;
const STOPPED: &str = "Stopped.";

/// Fetches `z` to `to` over RANGES connections, each piece by curl straight into its place, adding
/// its bytes to `got`, through a redirect; then checks its sum. A cut-off range picks up where it stopped, three times.
pub(super) fn fetch(z: &Zip, to: &Path, got: &AtomicU64, stop: &AtomicBool) -> Result<(), String> {
    const OFFLINE: &str = "Couldn't download. Check that this computer is online, then try again.";
    let curl = brigadier_core::adapters::setup::find("curl", &[]).ok_or("Couldn't find curl.")?;
    let file = fs::File::create(to).map_err(|e| e.to_string())?;
    file.set_len(z.size).map_err(|e| e.to_string())?;
    let next = AtomicU64::new(0);
    let range = |start: u64| -> Result<(), String> {
        let end = (start + PIECE).min(z.size);
        let mut at = start;
        let mut tries = 0;
        while at < end {
            let mut child = brigadier_frames::spawn::windowless(curl.clone())
                .args(["-fsSL", "--connect-timeout", "15", "--speed-limit", "1024"])
                .args(["--speed-time", "30", "-r", &format!("{at}-{}", end - 1)])
                .arg(&z.url)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| e.to_string())?;
            let mut out = child.stdout.take().ok_or("no output")?;
            let mut buf = vec![0; 1 << 16];
            loop {
                if stop.load(Ordering::Relaxed) {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(STOPPED.into());
                }
                let n = match out.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => n,
                };
                // A server that ignores the range sends more than asked for.
                if at + n as u64 > end {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("The server sent more than was asked for.".into());
                }
                if let Err(e) = write_at(&file, &buf[..n], at) {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(e.to_string());
                }
                at += n as u64;
                got.fetch_add(n as u64, Ordering::Relaxed);
            }
            let _ = child.wait();
            tries += 1;
            if at < end && tries > 3 {
                return Err(OFFLINE.into());
            }
        }
        Ok(())
    };
    let failed = thread::scope(|s| {
        let all: Vec<_> = (0..RANGES)
            .map(|_| {
                s.spawn(|| {
                    loop {
                        let start = next.fetch_add(PIECE, Ordering::Relaxed);
                        if start >= z.size || stop.load(Ordering::Relaxed) {
                            return Ok(());
                        }
                        range(start)?;
                    }
                })
            })
            .collect();
        let mut failed = None;
        for each in all {
            if let Err(e) = each.join().unwrap_or(Err(OFFLINE.into())) {
                stop.store(true, Ordering::Relaxed);
                failed.get_or_insert(e);
            }
        }
        failed
    });
    if let Some(e) = failed {
        return Err(e);
    }
    if stop.load(Ordering::Relaxed) {
        return Err(STOPPED.into());
    }
    let mut file = fs::File::open(to).map_err(|e| e.to_string())?;
    let (mut sha1, mut sha512) = (Sha1::new(), Sha512::new());
    let long = z.sum.len() == 128;
    let mut buf = vec![0; 1 << 16];
    loop {
        match file.read(&mut buf).map_err(|e| e.to_string())? {
            0 => break,
            n if long => sha512.update(&buf[..n]),
            n => sha1.update(&buf[..n]),
        }
    }
    let hex = |b: &[u8]| b.iter().map(|b| format!("{b:02x}")).collect::<String>();
    let sum = if long {
        hex(&sha512.finalize())
    } else {
        hex(&sha1.finalize())
    };
    match sum == z.sum {
        true => Ok(()),
        false => Err("A download didn't match its checksum. Try again.".into()),
    }
}

fn write_at(file: &fs::File, buf: &[u8], at: u64) -> io::Result<()> {
    #[cfg(unix)]
    return std::os::unix::fs::FileExt::write_all_at(file, buf, at);
    #[cfg(windows)]
    {
        let mut done = 0;
        while done < buf.len() {
            done +=
                std::os::windows::fs::FileExt::seek_write(file, &buf[done..], at + done as u64)?;
        }
        Ok(())
    }
}

/// The highest `system-images/android-<n>/google_apis/<abi>`, not an extension level's.
fn newest_image(list: &str, abi: &str) -> Option<String> {
    let tail = format!("/google_apis/{abi}");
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

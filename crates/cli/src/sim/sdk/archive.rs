//! Google's SDK archives: find the matching zip and download it in parallel ranges.

use sha1::{Digest, Sha1};
use sha2::Sha512;
use std::io::{self, Read};
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::{fs, thread};

/// One package's zip for this computer, from Google's repository list at `list` (`path` as
/// `system-images;android-37.0;google_apis;arm64-v8a`), on the stable channel `sdk install` takes.
pub(super) fn archive(xml: &str, list: &str, path: &str) -> Option<Zip> {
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
pub(in crate::sim) struct Zip {
    pub(in crate::sim) url: String,
    pub(in crate::sim) size: u64,
    pub(in crate::sim) sum: String,
}

/// How many ranges of one zip download side by side (one connection gets a fraction of the line),
/// each taking the next piece as it ends, so all stay busy to the last byte.
const RANGES: u64 = 8;
const PIECE: u64 = 32 << 20;
pub(super) const STOPPED: &str = "Stopped.";

/// Fetches `z` to `to` over RANGES connections, each piece by curl straight into its place, adding
/// its bytes to `got`, through a redirect; then checks its sum. A cut-off range picks up where it
/// stopped, three times.
pub(in crate::sim) fn fetch(
    z: &Zip,
    to: &Path,
    got: &AtomicU64,
    stop: &AtomicBool,
) -> Result<(), String> {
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

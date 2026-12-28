//! General tools that know nothing of who uses them: running a program to its end, ids, hashes,
//! times, and what the system keeps for every program.

use serde_json::Value;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

mod reason;
pub use reason::reason;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use windows::{long_paths, powershell, system_env};

/// Runs a probe to its end or kills its whole group after `secs`. Stdin is closed, so a probe
/// that asks a question fails instead of waiting.
pub fn run(command: &mut Command, secs: u64) -> Result<Output, String> {
    run_until(command, secs, &AtomicBool::new(false))
}

/// `run`, also ended as soon as `stop` is set, so whoever waits on it can leave at once.
pub fn run_until(command: &mut Command, secs: u64, stop: &AtomicBool) -> Result<Output, String> {
    run_fed(command, secs, stop, None)
}

/// `run_until` with `input` written to its stdin, which then closes.
pub fn run_fed(
    command: &mut Command,
    secs: u64,
    stop: &AtomicBool,
    input: Option<&str>,
) -> Result<Output, String> {
    let stdin = match input {
        Some(_) => Stdio::piped(),
        None => Stdio::null(),
    };
    let child = command
        .stdin(stdin)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = crate::spawn::alone(child).map_err(|e| crate::spawn::spawn_error(child, e))?;
    if let (Some(text), Some(mut w)) = (input.map(String::from), child.stdin.take()) {
        std::thread::spawn(move || {
            use std::io::Write;
            let _ = w.write_all(text.as_bytes());
        });
    }
    let done = std::sync::Arc::new((std::sync::Mutex::new(2u8), std::sync::Condvar::new()));
    let pipe = |r: Option<Box<dyn Read + Send>>| {
        let (tx, rx) = std::sync::mpsc::channel();
        let done = std::sync::Arc::clone(&done);
        std::thread::spawn(move || {
            let mut buf = vec![];
            if let Some(mut r) = r {
                let _ = r.read_to_end(&mut buf);
            }
            let _ = tx.send(buf);
            let (lock, cvar) = &*done;
            let mut left = lock.lock().unwrap_or_else(|e| e.into_inner());
            *left = left.saturating_sub(1);
            if *left == 0 {
                cvar.notify_one();
            }
        });
        rx
    };
    let out = pipe(child.stdout.take().map(|s| Box::new(s) as _));
    let err = pipe(child.stderr.take().map(|s| Box::new(s) as _));
    let deadline = Instant::now() + Duration::from_secs(secs);
    let mut wait = Duration::from_millis(1);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline && !stop.load(Ordering::SeqCst) => {
                let (lock, cvar) = &*done;
                let left = lock.lock().unwrap_or_else(|e| e.into_inner());
                if *left > 0 {
                    let _ = cvar.wait_timeout(left, wait);
                    wait = (wait * 2).min(Duration::from_millis(15));
                } else {
                    drop(left);
                    std::thread::sleep(Duration::from_millis(1));
                }
            }
            _ => {
                crate::spawn::kill_tree(child.id());
                let _ = child.wait();
                if stop.load(Ordering::SeqCst) {
                    return Err("stopped".into());
                }
                return Err(format!("timed out after {secs} s"));
            }
        }
    };
    // Drain pipes cleanly once the child has exited; never call `kill_tree(child.id())` after
    // `try_wait` already reaped the child (the PID may have been reused), and never silently
    // return empty output on timeout.
    let drain = deadline
        .saturating_duration_since(Instant::now())
        .max(Duration::from_secs(5));
    let stdout = out
        .recv_timeout(drain)
        .map_err(|_| format!("timed out draining stdout after {secs} s"))?;
    let stderr = err
        .recv_timeout(drain)
        .map_err(|_| format!("timed out draining stderr after {secs} s"))?;
    Ok(Output {
        status,
        stdout,
        stderr,
    })
}

/// How an agent's install line runs: bash, its pipes failing it; on Windows its own PowerShell,
/// which runs a downloaded script only past its policy.
pub fn install_argv(line: &str) -> Vec<String> {
    #[cfg(unix)]
    let argv = ["/bin/bash", "-c", &format!("set -o pipefail; {line}")];
    #[cfg(windows)]
    let argv = [
        &powershell(),
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        line,
    ];
    argv.map(String::from).to_vec()
}

/// The first `https` link a sign-in printed, up to a space or a control character (a terminal
/// link's own escape ends it).
pub fn code_page(out: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(out);
    let start = text.find("https://")?;
    let page = text[start..]
        .chars()
        .take_while(|c| !c.is_whitespace() && !c.is_control());
    Some(page.collect())
}

/// Whether `latest` is a newer version than `current`, each as its CLI words it ("2.1.322 (Claude
/// Code)", "codex-cli 0.9"): their first dotted numbers, part by part. One that doesn't read is
/// never newer.
pub fn newer(latest: &str, current: &str) -> bool {
    let parts = |v: &str| -> Option<Vec<u64>> {
        let v = &v[v.find(|c: char| c.is_ascii_digit())?..];
        let end = v
            .find(|c: char| !c.is_ascii_digit() && c != '.')
            .unwrap_or(v.len());
        v[..end].split('.').map(|p| p.parse().ok()).collect()
    };
    matches!((parts(latest), parts(current)), (Some(l), Some(c)) if l > c)
}

/// Other Unix systems need no extra system variables.
#[cfg(all(unix, not(target_os = "linux")))]
pub fn system_env() -> Vec<(String, String)> {
    Vec::new()
}

/// The desktop session an agent, browser opener or terminal command belongs to.
#[cfg(target_os = "linux")]
pub fn system_env() -> Vec<(String, String)> {
    [
        "DISPLAY",
        "WAYLAND_DISPLAY",
        "XDG_RUNTIME_DIR",
        "DBUS_SESSION_BUS_ADDRESS",
        "XDG_DATA_DIRS",
        // KDE picks the default browser from kde-mimeapps.list only when it knows it is KDE.
        "XDG_CURRENT_DESKTOP",
    ]
    .into_iter()
    .filter_map(|k| Some((k.into(), std::env::var(k).ok()?)))
    .collect()
}

/// Where Android Studio and Settings › Simulators' Install put the Android SDK.
pub fn android_standard() -> Option<PathBuf> {
    let home = std::env::home_dir()?;
    Some(if cfg!(target_os = "macos") {
        home.join("Library/Android/sdk")
    } else if cfg!(windows) {
        PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join(r"Android\Sdk")
    } else {
        home.join("Android/Sdk")
    })
}

/// The JDK Settings › Simulators put in `<data>/jdk/` when none was found: its home.
pub fn jdk_home(data: &Path) -> Option<PathBuf> {
    let java = if cfg!(windows) { "java.exe" } else { "java" };
    let jdk = data.join("jdk");
    [jdk.join("Contents/Home"), jdk]
        .into_iter()
        .find(|h| h.join("bin").join(java).is_file())
}

/// A random UUID (v4), for a conversation id the CLI lets us pick.
pub fn uuid() -> String {
    let mut b = [0u8; 16];
    fill_random(&mut b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    dashed(&h)
}

/// `b` from the system's random source: /dev/urandom's on Unix, ProcessPrng on Windows, which has
/// no /dev/urandom (reading it there left every id and password all zeros).
pub fn fill_random(b: &mut [u8]) {
    getrandom::fill(b).expect("the system's random source");
}

/// A command id as a UUID (v5's shape, from its SHA-1), for an agent that names an input only by
/// a UUID it was given: the same id gives the same UUID, in every build.
pub fn uuid_of(cid: &str) -> String {
    let mut h = sha1(cid.as_bytes())[..32].to_string();
    let variant = 8 | (u8::from_str_radix(&h[16..17], 16).unwrap_or(0) & 3);
    h.replace_range(12..13, "5");
    h.replace_range(16..17, &format!("{variant:x}"));
    dashed(&h)
}

fn dashed(h: &str) -> String {
    format!(
        "{}-{}-{}-{}-{}",
        &h[..8],
        &h[8..12],
        &h[12..16],
        &h[16..20],
        &h[20..]
    )
}

/// SHA-1 in hex (FIPS 180-4), for a CLI that names a folder by the hash of a path.
pub fn sha1(data: &[u8]) -> String {
    let mut h: [u32; 5] = [0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0];
    let mut m = data.to_vec();
    m.push(0x80);
    while m.len() % 64 != 56 {
        m.push(0);
    }
    m.extend((data.len() as u64 * 8).to_be_bytes());
    for block in m.chunks(64) {
        let mut w = [0u32; 80];
        for i in 0..80 {
            w[i] = match i {
                0..16 => u32::from_be_bytes(block[4 * i..4 * i + 4].try_into().unwrap()),
                _ => (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1),
            };
        }
        let [mut a, mut b, mut c, mut d, mut e] = h;
        for (i, wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..20 => ((b & c) | (!b & d), 0x5A827999),
                20..40 => (b ^ c ^ d, 0x6ED9EBA1),
                40..60 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDC),
                _ => (b ^ c ^ d, 0xCA62C1D6),
            };
            let t = (a.rotate_left(5))
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(*wi);
            (e, d, c, b, a) = (d, c, b.rotate_left(30), a, t);
        }
        for (x, y) in h.iter_mut().zip([a, b, c, d, e]) {
            *x = x.wrapping_add(y);
        }
    }
    h.iter().map(|x| format!("{x:08x}")).collect()
}

/// A URL query value or path, percent-encoded but for URL-safe characters and `/`.
pub fn encode(text: &str) -> String {
    text.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

pub fn home_path(rest: &str) -> PathBuf {
    // HOME, else the account's; on Windows USERPROFILE, which Windows sets and HOME it doesn't.
    std::env::home_dir().unwrap_or_default().join(rest)
}

/// Text of a JSON line's field, or empty.
pub fn s<'a>(v: &'a Value, path: &[&str]) -> &'a str {
    path.iter().fold(v, |v, k| &v[*k]).as_str().unwrap_or("")
}

/// An RFC 3339 time ("2026-11-11T13:49:58Z", "…T13:49:58.120+02:00") as Unix ms.
pub fn iso_ms(at: &str) -> Option<u64> {
    let (date, rest) = at.split_once('T')?;
    let (time, zone) = rest.split_at(rest.find(['Z', '+', '-']).unwrap_or(rest.len()));
    let n = |p: &str| p.parse::<i64>().ok();
    let mut d = date.split('-').map(n);
    let (y, m, day) = (d.next()??, d.next()??, d.next()??);
    let (hms, fraction) = time.split_once('.').unwrap_or((time, ""));
    let mut t = hms.split(':').map(n);
    let (h, min, sec) = (t.next()??, t.next()??, t.next().unwrap_or(Some(0))?);
    let millis = n(&format!("{fraction:0<3}")[..3])?;
    let offset = match zone {
        "" | "Z" => 0,
        _ => {
            let (hh, mm) = zone[1..].split_once(':').unwrap_or((&zone[1..], "0"));
            (n(hh)? * 60 + n(mm)?) * if zone.starts_with('-') { -1 } else { 1 }
        }
    };
    // Days from 1970-01-01, Howard Hinnant's days_from_civil.
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + day - 1;
    let days = era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468;
    u64::try_from((((days * 24 + h) * 60 + min - offset) * 60 + sec) * 1000 + millis).ok()
}

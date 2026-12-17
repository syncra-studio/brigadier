//! Brigadier's Android screen reader (app/main/simulator/android-reader) on the emulator: started on a
//! read, it holds the device's one UiAutomation and answers each later read in milliseconds, where
//! Google's `android layout` spawns for about 0.8 s. It's reached through the adb server's own socket,
//! the very server `adb` picks, so reads and actions hit one server and device. None whenever it can't
//! serve, and then nothing of it holds UiAutomation, so layout.rs reads through Google's tool as before.

use super::{android, fetch, lock};
use serde_json::Value;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use std::{env, thread};

/// By serial: one read at a time, with its start, kill and fallback, a snapshot's too.
static ONE: Mutex<Option<HashMap<String, Arc<Mutex<()>>>>> = Mutex::new(None);
/// By serial: when its reader last failed to start, so a device that can't run it isn't kept waiting.
static FAILED: Mutex<Option<HashMap<String, Instant>>> = Mutex::new(None);
const AGAIN: Duration = Duration::from_secs(300);
const DEX: &str = "/data/local/tmp/brigadier-reader.dex";

pub(super) fn one_at_a_time(serial: &str) -> Arc<Mutex<()>> {
    lock(&ONE)
        .get_or_insert_default()
        .entry(serial.into())
        .or_default()
        .clone()
}

/// `{"windows": [as `android layout --flat`'s], "focus": "<front package>"}`, read just now. The caller
/// holds one_at_a_time.
pub(super) fn read(data: &Path, serial: &str) -> Option<Value> {
    read_as(data, serial, "read")
}

/// Ask the running reader during frame settling. Recovery belongs to the normal read.
pub(super) fn probe(serial: &str, by: Instant) -> Option<Value> {
    let pin = fetch::reader()?;
    let name = format!("brigadier-reader-{}", &pin[..12]);
    ask(&server()?, serial, &name, "read", Some(by)).ok()
}

/// As `read`, for `what`: `read all` keeps every visible node, containers too, with its depth, and each
/// window's layer.
pub(super) fn read_as(data: &Path, serial: &str, what: &str) -> Option<Value> {
    let at = server()?;
    let pin = fetch::reader()?;
    // Its version in its name: another build's is never asked.
    let name = format!("brigadier-reader-{}", &pin[..12]);
    if let Ok(v) = ask(&at, serial, &name, what, None) {
        return Some(v);
    }
    // Stopped when it failed, so Google's tool can read.
    let failed = lock(&FAILED).get_or_insert_default().get(serial).copied();
    if failed.is_some_and(|t| t.elapsed() < AGAIN) {
        return None;
    }
    // Down, another build's or stuck: none may keep UiAutomation from the next.
    stop(serial);
    let dex = fetch::reader_file(data, &pin)?;
    let read = start(serial, &dex, &name).and_then(|()| {
        let until = Instant::now() + Duration::from_secs(5);
        loop {
            thread::sleep(Duration::from_millis(50));
            match ask(&at, serial, &name, what, None) {
                Err(_) if Instant::now() < until => {}
                r => return r,
            }
        }
    });
    match read {
        Ok(v) => {
            // This copy's, so its quit ends it and never another copy's.
            if let Some(avd) = android::avd_name(serial) {
                super::records::reader_started(data, serial, &avd);
            }
            Some(v)
        }
        Err(why) => {
            eprintln!("brigadierd: Android's screen reader on {serial}: {why}");
            stop(serial);
            lock(&FAILED)
                .get_or_insert_default()
                .insert(serial.into(), Instant::now());
            None
        }
    }
}

fn start(serial: &str, dex: &Path, name: &str) -> Result<(), String> {
    android::adb(&["-s", serial, "push", &dex.to_string_lossy(), DEX], 30)?;
    // Off adb's shell, so it outlives this call; it deletes its file once loaded.
    let run = format!(
        "CLASSPATH={DEX} nohup app_process / ai.brigadier.reader.Main {name} >/dev/null 2>&1 &"
    );
    android::adb(&["-s", serial, "shell", &run], 15).map(drop)
}

/// Ends Brigadier's reader on the device, and with it its hold on UiAutomation. Google's, which the
/// owner's own `android layout` may be using, is left.
pub(super) fn stop(serial: &str) {
    let kill = "for p in $(pidof brigadier-reader); do kill $p; done; true";
    let _ = android::adb(&["-s", serial, "shell", kill], 15);
}

/// One request to the reader `name` on `serial`, through the adb server at `at`, and its one line.
fn ask(
    at: &[SocketAddr],
    serial: &str,
    name: &str,
    what: &str,
    by: Option<Instant>,
) -> Result<Value, String> {
    let err = |e: std::io::Error| e.to_string();
    let left = |usual| match by {
        Some(by) => by.saturating_duration_since(Instant::now()),
        None => usual,
    };
    let mut s = (at.iter())
        .find_map(|a| TcpStream::connect_timeout(a, left(Duration::from_secs(1))).ok())
        .ok_or("no adb server")?;
    let timeout = |s: &TcpStream| -> Result<(), String> {
        let wait = Some(left(Duration::from_secs(10)));
        s.set_read_timeout(wait).map_err(err)?;
        if by.is_some() {
            s.set_write_timeout(wait).map_err(err)?;
        }
        Ok(())
    };
    for req in [
        format!("host:transport:{serial}"),
        format!("localabstract:{name}"),
    ] {
        timeout(&s)?;
        write!(s, "{:04x}{req}", req.len()).map_err(err)?;
        let mut ok = [0u8; 4];
        s.read_exact(&mut ok).map_err(err)?;
        if &ok != b"OKAY" {
            return Err(format!("adb refused {req}"));
        }
    }
    timeout(&s)?;
    s.write_all(format!("{what}\n").as_bytes()).map_err(err)?;
    let mut out = String::new();
    s.read_to_string(&mut out).map_err(err)?;
    serde_json::from_str(out.trim()).map_err(|e| format!("its answer didn't read: {e}"))
}

/// Where `adb` finds its server, as its client/commandline.cpp and socket_spec.cpp decide it:
/// ADB_SERVER_SOCKET if set, else ANDROID_ADB_SERVER_ADDRESS and _PORT, by default local port 5037.
/// None for an address we don't speak (a socket file, a host name), so Google's tool reads instead.
fn server() -> Option<Vec<SocketAddr>> {
    let var = |k: &str| env::var_os(k).map(|v| v.into_string().ok());
    let spec = match var("ADB_SERVER_SOCKET") {
        Some(s) => s?,
        None => {
            let port = match var("ANDROID_ADB_SERVER_PORT") {
                Some(Some(p)) if !p.is_empty() => p.parse::<u16>().ok().filter(|p| *p > 0)?,
                Some(None) => return None,
                _ => 5037,
            };
            match var("ANDROID_ADB_SERVER_ADDRESS") {
                Some(host) => format!("tcp:{}:{port}", host?),
                None => format!("tcp:{port}"),
            }
        }
    };
    let rest = spec.strip_prefix("tcp:")?;
    let local = |port| {
        // adb's network_loopback_client: IPv4 first.
        vec![
            SocketAddr::new(Ipv4Addr::LOCALHOST.into(), port),
            SocketAddr::new(Ipv6Addr::LOCALHOST.into(), port),
        ]
    };
    if let Ok(port) = rest.parse::<u16>() {
        return Some(local(port));
    }
    let (host, port) = match rest.strip_prefix('[') {
        Some(v6) => v6.split_once("]:")?,
        None => rest.split_once(':')?,
    };
    let port = port.parse::<u16>().ok()?;
    match host {
        "localhost" => Some(local(port)),
        _ => Some(vec![SocketAddr::new(host.parse::<IpAddr>().ok()?, port)]),
    }
}

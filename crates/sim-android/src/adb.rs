//! H.264 frames over adb for an emulator whose gRPC is unavailable.

use crate::{WATCHES, end_watch, line, lock};
use base64::Engine;
use serde_json::{Value, json};
use std::io::Read;
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

fn who(req: &Value) -> Result<(String, String), String> {
    let adb = req["adb"].as_str().ok_or("No adb given.")?;
    let serial = req["serial"].as_str().ok_or("No emulator given.")?;
    Ok((adb.into(), serial.into()))
}

fn adb(adb: &str, serial: &str) -> Command {
    let mut c = Command::new(adb);
    c.args(["-s", serial])
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut c, 0x0800_0000);
    c
}

/// The screen's own size in pixels, as `wm size` says: an override over the physical.
fn size(req: &Value) -> Result<(u32, u32), String> {
    let (exe, serial) = who(req)?;
    let o = (adb(&exe, &serial).args(["shell", "wm", "size"]).output())
        .map_err(|e| format!("Couldn't run adb: {e}"))?;
    let text = String::from_utf8_lossy(&o.stdout);
    let last = text
        .lines()
        .filter_map(|l| l.split(": ").nth(1))
        .next_back();
    let (w, h) = last
        .and_then(|s| s.trim().split_once('x'))
        .ok_or("The emulator didn't say its screen size over adb.")?;
    Ok((
        w.parse().map_err(|_| "A bad screen size.")?,
        h.parse().map_err(|_| "A bad screen size.")?,
    ))
}

struct Recording(Child);

impl Drop for Recording {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// `screenrecord`'s H.264 till it ends, each read sent on; its NAL units are cut into frames by the
/// caller. A key frame comes first.
fn record(
    exe: &str,
    serial: &str,
    w: u32,
    h: u32,
) -> Result<(Recording, tokio::sync::mpsc::Receiver<Vec<u8>>), String> {
    let mut c = adb(exe, serial);
    c.args([
        "exec-out",
        "screenrecord",
        "--output-format=h264",
        "--bit-rate",
        "4M",
    ])
    .args(["--size", &format!("{w}x{h}"), "-"])
    .stdout(Stdio::piped());
    let mut child = c.spawn().map_err(|e| format!("Couldn't run adb: {e}"))?;
    let mut out = child.stdout.take().ok_or("No screenrecord output.")?;
    let (tx, rx) = tokio::sync::mpsc::channel(8);
    std::thread::spawn(move || {
        let mut buf = vec![0; 1 << 16];
        while let Ok(n @ 1..) = out.read(&mut buf) {
            if tx.blocking_send(buf[..n].to_vec()).is_err() {
                return;
            }
        }
    });
    Ok((Recording(child), rx))
}

/// The NAL units whole in `buf` (Annex B), each with its start code; the rest stays.
fn units(buf: &mut Vec<u8>, all: bool) -> Vec<Vec<u8>> {
    let starts: Vec<usize> = (0..buf.len().saturating_sub(3))
        .filter(|&i| buf[i..i + 4] == [0, 0, 0, 1])
        .collect();
    let mut ends: Vec<usize> = starts.iter().skip(1).copied().collect();
    if all && !starts.is_empty() {
        ends.push(buf.len());
    }
    let units = starts
        .iter()
        .zip(&ends)
        .map(|(&a, &b)| buf[a..b].to_vec())
        .collect();
    let used = ends.last().copied().unwrap_or(0);
    buf.drain(..used);
    units
}

/// A view's frames, until unwatched; screenrecord again for a key frame, and when its 3 minutes end.
pub(crate) async fn watch(id: String, req: &Value) -> Result<Value, String> {
    let (exe, serial) = who(req)?;
    let full = size(req)?;
    // Half size, as gRPC's stream with no side said; even, as the encoder wants.
    let (w, h) = ((full.0 / 2) & !7, (full.1 / 2) & !7);
    let key = Arc::new(tokio::sync::Notify::new());
    let (sized, _) = tokio::sync::watch::channel(0);
    let (for_task, asked) = (id.clone(), key.clone());
    let mut next = record(&exe, &serial, w, h)?;
    let mut watches = lock(&WATCHES);
    let task = tokio::spawn(async move {
        let id = for_task;
        let error = loop {
            let began = Instant::now();
            let (rec, mut rx) = next;
            let (mut buf, mut params) = (vec![], vec![]);
            let ended = loop {
                // The last frame of a burst is whole once nothing follows it for a moment.
                let got = tokio::select! {
                    got = tokio::time::timeout(Duration::from_millis(30), rx.recv()) => got,
                    () = asked.notified() => break false,
                };
                let all = match got {
                    Ok(Some(bytes)) => {
                        buf.extend_from_slice(&bytes);
                        false
                    }
                    Ok(None) => break true,
                    Err(_) => true,
                };
                for u in units(&mut buf, all) {
                    let kind = u.get(4).map_or(0, |b| b & 0x1f);
                    if !matches!(kind, 1 | 5) {
                        params.extend_from_slice(&u);
                        continue;
                    }
                    let mut data = std::mem::take(&mut params);
                    data.extend_from_slice(&u);
                    line(
                        &json!({"ev": "frame", "watch": id, "codec": "h264", "key": kind == 5,
                        "w": w, "h": h, "rot": 0,
                        "data": base64::engine::general_purpose::STANDARD.encode(&data)}),
                    );
                }
            };
            if ended && began.elapsed() < Duration::from_secs(5) {
                break "The emulator's screen recording over adb stopped: is it still running?"
                    .to_string();
            }
            drop(rec);
            next = match record(&exe, &serial, w, h) {
                Ok(r) => r,
                Err(e) => break e,
            };
        };
        end_watch(&id, &asked, error);
    });
    if let Some((old, _, _)) = watches
        .get_or_insert_default()
        .insert(id, (task.abort_handle(), key, sized))
    {
        old.abort();
    }
    Ok(json!({"w": full.0, "h": full.1}))
}

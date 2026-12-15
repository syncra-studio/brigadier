//! The phone powers of D57 (remote design §4.7), and the site preview's [D16]: every paired phone has
//! all of them, with no switch [D55] (an old `powers` field in `devices.json` is read by nothing). Each
//! use is still signed (`fresh`) and logged here in `data/remote-log.jsonl`, kept under 1 MB, which
//! Settings › Connections shows.

use serde_json::{Value, json};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

const LOG: &str = "remote-log.jsonl";
const MOST: u64 = 1 << 20;
const SHOWN: usize = 500;
static LOG_LOCK: Mutex<()> = Mutex::new(());

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// One use, appended; past 1 MB only the newest entries within half of it are kept.
pub(super) fn log(data: &Path, device: &str, power: &str, argv: &[String]) {
    let path = data.join(LOG);
    // Plugin configuration may contain API keys; only its signed wire copy keeps the values.
    let mut argv = argv.to_vec();
    if argv.first().is_some_and(|s| s == "plugins")
        && argv.get(1).is_some_and(|s| s == "add")
        && let Some(config) = argv.get_mut(2)
    {
        *config = "<plugin configuration>".into();
    }
    let mut buf =
        json!({"at": now_ms(), "device": device, "power": power, "argv": argv}).to_string();
    buf.push('\n');
    let _guard = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) {
        let _ = file.write_all(buf.as_bytes());
    }
    if fs::metadata(&path).is_ok_and(|m| m.len() > MOST)
        && let Ok(text) = fs::read_to_string(&path)
    {
        let mut room = MOST / 2;
        let mut kept: Vec<&str> = (text.lines().rev())
            .take_while(|l| {
                let fits = (l.len() as u64) < room;
                room = room.saturating_sub(l.len() as u64 + 1);
                fits
            })
            .collect();
        kept.reverse();
        let kept: String = kept.iter().map(|l| format!("{l}\n")).collect();
        let _ = brigadier_core::write_atomic(&path, kept.as_bytes());
    }
}

/// `remote log <device>`: its uses, newest first, at most 500.
pub(super) fn entries(data: &Path, device: &str) -> Value {
    let text = fs::read_to_string(data.join(LOG)).unwrap_or_default();
    let entries: Vec<Value> = (text.lines().rev())
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .filter(|e| e["device"] == device)
        .take(SHOWN)
        .map(|e| json!({"at": e["at"], "power": e["power"], "argv": e["argv"]}))
        .collect();
    json!({"ok": true, "entries": entries})
}

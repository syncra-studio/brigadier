//! `record start|stop`: the panel's Record, for an agent. The video is kept in the session's own
//! folder, as a screenshot is, and a recording still going when the agent's turn ends is stopped
//! and kept then, so none outlives the turn that started it.

use crate::sim::simctl::Device;
use crate::sim::verbs::Words;
use crate::sim::{control, lock};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// The recordings agents started, by device: the session that started each.
static STARTED: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

pub(in crate::sim) fn record(
    data: &Path,
    me: &str,
    d: &Device,
    w: &Words,
) -> Result<String, String> {
    match w.rest.as_slice() {
        ["start"] => {
            ask(data, &d.udid, true)?;
            lock(&STARTED)
                .get_or_insert_default()
                .insert(d.udid.clone(), me.into());
            Ok(format!(
                "Done: recording {}'s screen. brigadier sim record stop saves it and gives its path; the end of your turn stops and saves it too.",
                d.name
            ))
        }
        ["stop"] => {
            let v = ask(data, &d.udid, false)?;
            lock(&STARTED).get_or_insert_default().remove(&d.udid);
            let file = keep(data, me, &v)?;
            let url = file
                .to_string_lossy()
                .replace('%', "%25")
                .replace(' ', "%20")
                .replace('(', "%28")
                .replace(')', "%29");
            Ok(format!(
                "Saved {} ({} s)\nTo show it to the user, put [Screen recording](file://{url}) in your reply.",
                file.display(),
                v["seconds"]
            ))
        }
        _ => Err("Not sent: brigadier sim record start, then record stop.".into()),
    }
}

/// Starts or stops the device's recording through the panel's own control.
fn ask(data: &Path, udid: &str, on: bool) -> Result<Value, String> {
    let v = control::control(
        data,
        &json!({"device": udid, "control": "record", "value": on}),
    );
    match v["ok"] == true {
        true => Ok(v),
        false => Err(format!(
            "Not sent: {}",
            v["error"].as_str().unwrap_or("the recorder failed.")
        )),
    }
}

/// The finished video, moved from the Desktop into the session's folder, as a screenshot is kept.
fn keep(data: &Path, me: &str, v: &Value) -> Result<PathBuf, String> {
    let from = PathBuf::from(v["path"].as_str().unwrap_or(""));
    let dir = brigadier_core::session_dir(data, me).join("simulator");
    let ext = from.extension().unwrap_or_default().to_string_lossy();
    let to = dir.join(format!(
        "recording-{}.{ext}",
        brigadier_frames::log::now_ms()
    ));
    std::fs::create_dir_all(&dir)
        .and_then(|_| std::fs::rename(&from, &to))
        .map_err(|e| format!("The recording is at {}, not kept: {e}", from.display()))?;
    Ok(to)
}

/// Session `me`'s turn ended: each recording it left going is stopped and kept, off the caller's pass.
pub(in crate::sim) fn turn_ended(data: &Path, me: &str) {
    let mine: Vec<String> = match lock(&STARTED).as_mut() {
        Some(all) => {
            let mine = (all.iter().filter(|(_, s)| *s == me))
                .map(|(u, _)| u.clone())
                .collect();
            all.retain(|_, s| s != me);
            mine
        }
        None => return,
    };
    if mine.is_empty() {
        return;
    }
    let (data, me) = (data.to_path_buf(), me.to_string());
    std::thread::spawn(move || {
        for udid in mine {
            // One the owner stopped already, or whose device went down, was kept by that.
            let Ok(v) = ask(&data, &udid, false) else {
                continue;
            };
            // A session gone meanwhile has no folder: its video goes with it.
            if !brigadier_core::session_dir(&data, &me).exists() {
                let _ = std::fs::remove_file(v["path"].as_str().unwrap_or(""));
            } else if let Err(e) = keep(&data, &me, &v) {
                eprintln!("brigadier: {e}");
            }
        }
    });
}

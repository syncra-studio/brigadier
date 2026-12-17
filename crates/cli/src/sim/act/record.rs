//! `record start|stop`: the panel's Record, for an agent. The video is kept in the session's own
//! folder, as a screenshot is, and a recording still going when the agent's turn ends is stopped
//! and kept then, so none outlives the turn that started it.

use crate::sim::simctl::Device;
use crate::sim::verbs::Words;
use crate::sim::{control, lock};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;

/// The session that started a recording, and its turn then.
type Starter = (String, Option<String>);
/// The recordings agents started, by device.
static STARTED: Mutex<Option<HashMap<String, Starter>>> = Mutex::new(None);

pub(in crate::sim) fn record(
    data: &Path,
    me: &str,
    d: &Device,
    w: &Words,
) -> Result<String, String> {
    match w.rest.as_slice() {
        ["start"] => {
            let dir = brigadier_core::session_dir(data, me).join("simulator");
            std::fs::create_dir_all(&dir).map_err(|e| format!("Not sent: {e}"))?;
            let file = dir.join(format!(
                "recording-{}.mp4",
                brigadier_frames::log::now_ms()
            ));
            ask(data, &d.udid, json!(true), Some(&file))?;
            let turn = crate::sim::asks::turn(data, me);
            lock(&STARTED)
                .get_or_insert_default()
                .insert(d.udid.clone(), (me.into(), turn));
            Ok(format!(
                "Done: recording {}'s screen. brigadier sim record stop saves it and gives its path; the end of your turn stops and saves it too.",
                d.name
            ))
        }
        ["stop"] => stop(data, me, d)?.ok_or(format!(
            "Not sent: this chat isn't recording {}; only the one that started a recording stops it.",
            d.name
        )),
        _ => Err("Not sent: brigadier sim record start, then record stop.".into()),
    }
}

/// `me`'s recording on `d` stopped, with the line giving its path; None if `me` records nothing there.
pub(in crate::sim) fn stop(data: &Path, me: &str, d: &Device) -> Result<Option<String>, String> {
    {
        let mut all = lock(&STARTED);
        let all = all.get_or_insert_default();
        if all.get(&d.udid).is_none_or(|(s, _)| s != me) {
            return Ok(None);
        }
        all.remove(&d.udid);
    }
    let v = ask(data, &d.udid, json!(false), None)?;
    let file = v["path"].as_str().unwrap_or("");
    let url = (file.replace('%', "%25").replace(' ', "%20"))
        .replace('(', "%28")
        .replace(')', "%29");
    Ok(Some(format!(
        "Saved {file} ({} s)\nTo show it to the user, put ![Screen recording](file://{url}) in your reply.",
        v["seconds"]
    )))
}

/// Starts (into `file`, in the session's folder, as a screenshot is kept) or stops the device's
/// recording through the panel's own control.
fn ask(data: &Path, udid: &str, on: Value, file: Option<&Path>) -> Result<Value, String> {
    let v = control::control(
        data,
        &json!({"device": udid, "control": "record", "value": on, "into": file}),
    );
    match v["ok"] == true {
        true => Ok(v),
        false => Err(format!(
            "Not sent: {}",
            v["error"].as_str().unwrap_or("the recorder failed.")
        )),
    }
}

/// A turn of session `me`'s ended: each recording it left going is stopped, off the caller's pass;
/// one started in `keep`, a turn begun since, goes on.
pub(in crate::sim) fn turn_ended(data: &Path, me: &str, keep: Option<&str>) {
    let mine: Vec<String> = match lock(&STARTED).as_mut() {
        Some(all) => {
            let ended = |(s, t): &Starter| s == me && t.as_deref() != keep;
            let mine = (all.iter().filter(|(_, v)| ended(v)))
                .map(|(u, _)| u.clone())
                .collect();
            all.retain(|_, v| !ended(v));
            mine
        }
        None => return,
    };
    if mine.is_empty() {
        return;
    }
    let data = data.to_path_buf();
    std::thread::spawn(move || {
        for udid in mine {
            // One the owner stopped already, or whose device went down, was finished by that.
            let _ = ask(&data, &udid, json!(false), None);
        }
    });
}

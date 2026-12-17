//! `record start|stop`: the panel's Record, for an agent. The video is kept in the session's own
//! folder, as a screenshot is, and a recording still going when the agent's turn ends is stopped
//! and kept then, so none outlives the turn that started it.

use crate::sim::control;
use crate::sim::simctl::Device;
use crate::sim::verbs::Words;
use serde_json::json;
use std::path::Path;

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
            // Started for `me` and its turn now: the recording's own record says whose it is.
            let turn = crate::sim::asks::turn(data, me);
            let v = control::control(
                data,
                &json!({"device": d.udid, "control": "record", "value": true, "into": file,
                    "by": me, "turn": turn}),
            );
            if v["ok"] != true {
                let e = v["error"].as_str().unwrap_or("the recorder failed.");
                return Err(format!("Not sent: {e}"));
            }
            Ok(format!(
                "Done: recording {}'s screen. Run your actions one after another, then brigadier sim record stop only once the last has returned: a stop sent alongside them ends the video before they show. It saves it and gives its path; the end of your turn stops and saves it too.",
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
pub(in crate::sim) fn stop(_data: &Path, me: &str, d: &Device) -> Result<Option<String>, String> {
    let Some(t) = control::end_by(me, |u, _| u == d.udid).pop() else {
        return Ok(None);
    };
    let v = control::save(t, d.serial.as_deref()).map_err(|e| format!("Not sent: {e}"))?;
    let file = v["path"].as_str().unwrap_or("");
    Ok(Some(format!(
        "Saved {file} ({} s)\nTo show it to the user, put {} in your reply.",
        v["seconds"],
        shown("Screen recording", file)
    )))
}

/// The markdown a reply plays a video on disk with.
pub(crate) fn shown(alt: &str, file: &str) -> String {
    let url = (file.replace('%', "%25").replace(' ', "%20"))
        .replace('(', "%28")
        .replace(')', "%29");
    format!("![{alt}](file://{url})")
}

/// For its lead's result, the lines that play each recording worker `me` started since `ms`, its
/// turn's start, that `told` (the result so far) doesn't hold: its own words may leave them out.
/// Each `turn` (or one before) left going is saved first, as that turn's end saves it, and each
/// that end is still saving is waited for; one started in a turn begun since goes on.
pub(crate) fn played(data: &Path, me: &str, turn: &str, ms: Option<u64>, told: &str) -> String {
    let keep = crate::sim::asks::turn(data, me).filter(|t| t != turn);
    for t in control::end_by(me, |_, t| t != keep.as_deref()) {
        let _ = control::save(t, None);
    }
    control::saved(me);
    let (dir, ms) = (
        brigadier_core::session_dir(data, me).join("simulator"),
        ms.unwrap_or(u64::MAX),
    );
    let mut files: Vec<(u64, String)> = (std::fs::read_dir(dir).into_iter().flatten().flatten())
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            let at = name.strip_prefix("recording-")?;
            let at = at.strip_suffix(".mp4").or(at.strip_suffix(".webm"))?;
            let at = at.parse::<u64>().ok().filter(|at| *at >= ms)?;
            Some((at, e.path().to_string_lossy().into_owned()))
        })
        .collect();
    files.sort();
    let lines: Vec<String> = (files.iter())
        .map(|(_, f)| shown("Screen recording", f))
        .filter(|l| !told.contains(l.as_str()))
        .collect();
    match lines.is_empty() {
        true => String::new(),
        false => format!(
            "Its screen recordings: put each line in your reply as it is, and it plays there as a video.\n{}\n",
            lines.join("\n")
        ),
    }
}

/// A turn of session `me`'s ended: each recording it left going is stopped and saved, off the
/// caller's pass, and `played` waits for it; one started in `keep`, a turn begun since, goes on.
pub(in crate::sim) fn turn_ended(_data: &Path, me: &str, keep: Option<&str>) {
    let mine = control::end_by(me, |_, t| t != keep);
    if !mine.is_empty() {
        std::thread::spawn(move || {
            for t in mine {
                let _ = control::save(t, None);
            }
        });
    }
}

use super::{ACTS, El};
use crate::sim::{helper, layout, simctl::Device};
use serde_json::{Value, json};
use std::path::Path;
use std::time::{Duration, Instant};

pub(super) struct Elements {
    pub(super) app: String,
    pub(super) size: (f64, f64),
    pub(super) items: Vec<El>,
    pub(super) keyboard: bool,
    pub(super) cut: bool,
    pub(super) offscreen: usize,
    pub(super) scrollable: bool,
}

/// The helper's words when the simulator names no front app (elements.swift).
const NO_FRONT: &str = "No app is in front";
const NO_FRONT_HELP: &str = "No app is in front on the simulator, or its accessibility didn't answer. On the Home screen, start one with `brigadier sim launch <bundle id>` or `brigadier sim open <url>`. If an app is open, snapshot again; if this keeps happening, shut the device down and boot it again.";
/// How long no app may be in front before the helper is taken for stale: a first launch on a busy
/// Mac took up to 12 s.
const FRONT_WAIT: Duration = Duration::from_secs(15);

/// The front app's visible elements, without changing any agent's refs.
pub(super) fn elements(
    data: &Path,
    here: &dyn Fn() -> bool,
    d: &Device,
    turn: u64,
    by: Option<Instant>,
) -> Result<Elements, String> {
    let udid = d.udid.as_str();
    let ax = || {
        helper::call_until(
            data,
            here,
            json!({"op": "elements", "udid": udid}),
            Duration::from_secs(30),
            &|| by.is_some_and(|by| Instant::now() >= by || !here()),
        )
    };
    let r = match &d.serial {
        Some(s) if d.android() => layout::read(data, s, by)?,
        _ => match ax() {
            // A cold app's slow first launch names no front app for seconds. None for FRONT_WAIT while
            // one shows: the helper's accessibility link went stale (a CoreSimulator restart, an
            // earlier daemon's helper); a fresh helper reads it, but drops every live view.
            Err(e) if e.starts_with(NO_FRONT) && by.is_none() => {
                let until = Instant::now() + FRONT_WAIT;
                loop {
                    std::thread::sleep(Duration::from_millis(250));
                    match ax() {
                        Err(e) if e.starts_with(NO_FRONT) => {
                            if Instant::now() < until {
                                continue;
                            }
                            break if helper::restart_ios() { ax() } else { Err(e) };
                        }
                        got => break got,
                    }
                }
            }
            got => got,
        }
        .map_err(|e| match e.starts_with(NO_FRONT) {
            true => NO_FRONT_HELP.to_string(),
            false => e,
        })?
        .ok_or("Screen probe expired.")?,
    };
    let size = (
        r["screen"][0].as_f64().unwrap_or(0.0),
        r["screen"][1].as_f64().unwrap_or(0.0),
    );
    let text = |e: &Value, k: &str| e[k].as_str().unwrap_or("").to_string();
    let all = r["elements"].as_array().cloned().unwrap_or_default();
    let app = all.first().map(|e| text(e, "label")).unwrap_or_default();
    // SpringBoard prompts have a blank app name and use the framebuffer's axes, even when their
    // root is landscape. Named apps that lay out in landscape already report landscape frames.
    let turn = if d.android() { 0 } else { turn % 4 };
    let turn = if app.trim().is_empty() || (turn % 2 == 1 && size.0 < size.1) {
        turn
    } else {
        0
    };
    let (width, height) = (size.0.min(size.1), size.0.max(size.1));
    // Unturned, a prompt's frames are the framebuffer's, so its size is too: the helper then
    // takes them as they are, and unturns only a landscape app's (hid.swift `ratio`).
    let size = match turn {
        1 | 3 => (height, width),
        2 => (width, height),
        _ if app.trim().is_empty() && !d.android() => (width, height),
        _ => size,
    };
    let mut offscreen = 0;
    let mut els: Vec<El> = all
        .iter()
        .skip(1)
        .filter_map(|e| {
            let f = e["frame"].as_array()?;
            let [x, y, w, h] =
                [0, 1, 2, 3].map(|i| f.get(i).and_then(Value::as_f64).unwrap_or(0.0));
            let frame = match turn {
                1 => [y, width - x - w, h, w],
                2 => [width - x - w, height - y - h, w, h],
                3 => [height - y - h, x, h, w],
                _ => [x, y, w, h],
            };
            let mut state = vec![];
            for (k, word) in [("focused", "focused"), ("selected", "selected")] {
                if e[k] == true {
                    state.push(word);
                }
            }
            if e["enabled"] == false {
                state.push("disabled");
            }
            let el = El {
                role: text(e, "role"),
                label: text(e, "label"),
                // A password field's value never reads back, even with "show password" on.
                value: match e["role"] == "SecureTextField" {
                    true => "•".repeat(text(e, "value").chars().count()),
                    false => text(e, "value"),
                },
                id: text(e, "id"),
                alert: e["alert"] == true,
                frame,
                state,
            };
            // Off the screen, of no size, or a bare container: not the agent's.
            let [x, y, w, h] = frame;
            let seen =
                w >= 1.0 && h >= 1.0 && x < size.0 && y < size.1 && x + w > 0.0 && y + h > 0.0;
            let worded =
                !el.label.is_empty() || !el.value.is_empty() || ACTS.contains(&el.role.as_str());
            if !seen && w >= 1.0 && h >= 1.0 && worded {
                offscreen += 1;
            }
            (seen && worded).then_some(el)
        })
        .collect();
    // The software keyboard's keys are one line: `type` types.
    let keys = |e: &El| e.role == "Button" && e.label.chars().count() == 1;
    let keys_up = els.iter().any(|e| e.role == "Button" && e.label == "shift")
        && els
            .iter()
            .any(|e| e.role == "Button" && e.label == "delete");
    // Android's keyboard is its own window, not in the app's elements.
    let keyboard = r["keyboard"] == true || keys_up;
    if keys_up
        && let Some(top) = els
            .iter()
            .filter(|e| keys(e))
            .map(|e| e.frame[1])
            .reduce(f64::min)
    {
        els.retain(|e| e.frame[1] < top - 1.0);
    }
    Ok(Elements {
        app,
        size,
        items: els,
        keyboard,
        cut: r["cut"] == true,
        offscreen,
        scrollable: r["scrollable"] == true,
    })
}

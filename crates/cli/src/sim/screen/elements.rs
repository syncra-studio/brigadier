use super::{ACTS, El};
use crate::sim::simctl::{self, Device};
use crate::sim::{helper, layout, lock, shape};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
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
/// A front app too busy to answer (Safari loading a page) reads as one element of no size.
const BUSY: &str = "The app in front is too busy to list its elements yet: try again in a moment, or go by brigadier sim screenshot.";
/// How a read starts its words when the simulator's accessibility stays silent.
pub(in crate::sim) const SILENT: &str = "The simulator's elements";
/// How long it may name none before its service is restarted, and that may then take: 8 s was seen
/// on a device still starting.
const WAIT: Duration = Duration::from_secs(2);
const RESTART_WAIT: Duration = Duration::from_secs(15);

/// By device, when its accessibility service was last restarted.
static RESTARTED: Mutex<Option<HashMap<String, Instant>>> = Mutex::new(None);

/// `udid` was booted again: its service may be restarted again.
pub(in crate::sim) fn rebooted(udid: &str) {
    lock(&RESTARTED).get_or_insert_default().remove(udid);
}

/// Asked again till the simulator names its front app. Asked too soon after a boot, its service can
/// go on naming none while an app shows; restarted inside the device, it names it, and the apps
/// and live views stay. Still none: a fresh helper, as its own link may be stale after a CoreSimulator
/// restart, unless that would cut another device's live view. At most once a minute; until then
/// it fails at once.
fn woken(
    data: &Path,
    here: &dyn Fn() -> bool,
    udid: &str,
    ax: &dyn Fn() -> Result<Option<Value>, String>,
) -> Result<Option<Value>, String> {
    let at = Instant::now();
    loop {
        let last = (lock(&RESTARTED).get_or_insert_default().get(udid))
            .map(Instant::elapsed)
            .filter(|t| *t < Duration::from_secs(60));
        match last {
            None if at.elapsed() >= WAIT => {
                (lock(&RESTARTED).get_or_insert_default()).insert(udid.into(), Instant::now());
                eprintln!("sim: {udid} names no front app; restarting its accessibility");
                let service = "user/foreground/com.apple.CoreSimulator.bridge";
                let job = ["spawn", udid, "launchctl", "kickstart", "-k", service];
                if let Err(e) = simctl::run(&job, 20) {
                    eprintln!("sim: {udid}'s accessibility didn't restart: {e}");
                }
            }
            Some(t) if t >= RESTART_WAIT => {
                if helper::restart_ios(udid) {
                    match ax() {
                        Err(e) if e.starts_with(NO_FRONT) => {}
                        got => return got,
                    }
                }
                return Err(silent(data, udid, at.elapsed() >= WAIT));
            }
            _ => {}
        }
        std::thread::sleep(Duration::from_millis(250));
        match ax() {
            Err(e) if e.starts_with(NO_FRONT) && here() => {}
            got => return got,
        }
    }
}

/// What an agent is told: all of it by the read that waited, a line by those that fail at once after.
fn silent(data: &Path, udid: &str, whole: bool) -> String {
    if !whole {
        return format!(
            "{SILENT} still can't be read: go by brigadier sim screenshot and tap x,y."
        );
    }
    let shape = &shape::shape(data, udid)["shape"];
    let points = match (shape["w"].as_f64(), shape["h"].as_f64()) {
        (Some(w), Some(h)) => format!(
            " (this screen is {w} by {h} points, a screenshot has {} pixels to each)",
            shape["scale"]
        ),
        _ => String::new(),
    };
    format!(
        "{SILENT} can't be read: its accessibility doesn't answer, even after Brigadier restarted it. These still work: brigadier sim screenshot, tap x,y{points}, swipe, key, type, open and launch. To read elements again, shut the device down and boot it."
    )
}

/// The front app's visible elements, without changing any agent's refs.
pub(super) fn elements(
    data: &Path,
    here: &dyn Fn() -> bool,
    d: &Device,
    turn: u64,
    by: Option<Instant>,
) -> Result<Elements, String> {
    let udid = d.udid.as_str();
    let ask = || -> Result<Option<Value>, String> {
        let got = helper::call_until(
            data,
            here,
            json!({"op": "elements", "udid": udid}),
            Duration::from_secs(30),
            &|| by.is_some_and(|by| Instant::now() >= by || !here()),
        )?;
        match got {
            Some(v) if v["screen"][0].as_f64().is_none_or(|w| w < 1.0) => Err(BUSY.into()),
            got => Ok(got),
        }
    };
    let at = Instant::now();
    let ax = || loop {
        match ask() {
            Err(e) if e == BUSY && by.is_none() && here() && at.elapsed() < WAIT => {
                std::thread::sleep(Duration::from_millis(250))
            }
            got => return got,
        }
    };
    let r = match &d.serial {
        Some(s) if d.android() => layout::read(data, s, by)?,
        _ => match ax() {
            Err(e) if e.starts_with(NO_FRONT) && by.is_none() => woken(data, here, udid, &ax),
            got => got,
        }?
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

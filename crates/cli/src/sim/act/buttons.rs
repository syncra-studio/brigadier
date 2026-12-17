//! The device's own buttons through `key`: each platform's, the other's refused by name. Home, back,
//! the switcher, iOS's shake and a quarter turn (rotate, rotate-left) change the screen and are
//! proven by it (act.rs `after`); on Android lock, the volume and shake don't, so they answer what
//! the device reads after them, as iOS's lock and Action do.

use crate::sim::simctl::{self, Device};
use crate::sim::{android, droid, helper, shape};
use serde_json::{Value, json};
use std::path::Path;
use std::thread;
use std::time::{Duration, Instant};

const ANDROID: [&str; 9] = [
    "rotate",
    "rotate-left",
    "home",
    "back",
    "switcher",
    "lock",
    "volume-up",
    "volume-down",
    "shake",
];
const IOS: [&str; 10] = [
    "rotate",
    "rotate-left",
    "home",
    "switcher",
    "lock",
    "volume-up",
    "volume-down",
    "shake",
    "action",
    "siri",
];

pub(super) fn is(name: &str) -> bool {
    ANDROID.contains(&name) || IOS.contains(&name)
}

/// A button the device's platform lacks, or its model: Action as its device type has it (shape.rs).
pub(super) fn refuse(data: &Path, d: &Device, name: &str) -> Result<(), String> {
    match d.android() {
        true if !ANDROID.contains(&name) => Err(format!("Not sent: {name} is an iPhone button.")),
        false if !IOS.contains(&name) => Err(format!("Not sent: {name} is an Android button.")),
        false if name == "action" && shape::shape(data, &d.udid)["shape"]["action"] == false => {
            Err(format!("Not sent: {} has no Action button.", d.name))
        }
        _ => Ok(()),
    }
}

/// Android's lock, volume and shake, pressed and read back; None for the buttons the screen proves.
pub(in crate::sim) fn read_back(
    data: &Path,
    here: &dyn Fn() -> bool,
    d: &Device,
    name: &str,
    send: &dyn Fn(Value) -> Result<(), String>,
) -> Option<Result<String, String>> {
    if !d.android() {
        return ios(d, name, send);
    }
    let serial = d.serial.as_deref()?;
    let press = || send(json!({"op": "button", "udid": d.udid, "name": name}));
    Some(match name {
        "lock" => (|| {
            let was = awake(serial)?;
            press()?;
            let now = changed(|| awake(serial), &was);
            Ok(match now == was {
                true => format!("Sent: pressed lock, but the screen still reads {now}."),
                false if now == "Awake" => "Done: pressed lock; the screen is on (Awake).".into(),
                false => format!("Done: pressed lock; the screen is off ({now})."),
            })
        })(),
        "volume-up" | "volume-down" => (|| {
            let was = volume(serial)?;
            press()?;
            let now = changed(|| volume(serial), &was);
            Ok(match now == was {
                true => format!(
                    "Sent: pressed {name}, and the media volume stays {now}: while nothing plays, Android's first press only shows its volume panel (press again), or it's at its end."
                ),
                false => format!("Done: pressed {name}; the media volume is {now}, from {was}."),
            })
        })(),
        "shake" => (|| {
            let mut req = droid::target(data, d)?;
            req["op"] = "button".into();
            req["name"] = "shake".into();
            let got = helper::call(data, here, req, Duration::from_secs(10))?;
            let most = got["most"].as_f64().unwrap_or(0.0);
            let rest: Vec<String> = (got["rest"].as_array().into_iter().flatten())
                .map(|v| format!("{:.1}", v.as_f64().unwrap_or(0.0)))
                .collect();
            Ok(match most >= 20.0 {
                true => format!(
                    "Done: shook the device; its accelerometer read {most:.0} m/s² side to side, and reads ({}) at rest again.",
                    rest.join(", ")
                ),
                false => format!(
                    "Sent: shook the device, but its accelerometer read only {most:.1} m/s²."
                ),
            })
        })(),
        _ => return None,
    })
}

/// iOS's lock and Action, read back from SpringBoard's own notify states; the volume and Siri draw
/// nothing a simulator shows, so they say so.
fn ios(
    d: &Device,
    name: &str,
    send: &dyn Fn(Value) -> Result<(), String>,
) -> Option<Result<String, String>> {
    let press = || send(json!({"op": "button", "udid": d.udid, "name": name}));
    let state = |n: &str| {
        let out = simctl::run(&["spawn", &d.udid, "notifyutil", "-g", n], 10)?;
        Ok::<_, String>(out.split_whitespace().last().unwrap_or("").to_string())
    };
    Some(match name {
        "lock" => (|| {
            // Locked and blank, as "11". A press locks and blanks a screen that's on, or lights a
            // blank one, in two steps a moment apart, in either order: read once both are done.
            let screen = || {
                let locked = state("com.apple.springboard.lockstate")?;
                Ok(locked + &state("com.apple.springboard.hasBlankedScreen")?)
            };
            let was = screen()?;
            let on = was.ends_with('0');
            press()?;
            let now = reads(screen, &was, Duration::from_secs(4), |s| match on {
                true => s == "11",
                false => s.ends_with('0'),
            });
            Ok(match (now == was, &was[..1], now.as_str()) {
                (true, ..) => format!("Sent: pressed lock, but the screen didn't change ({now})."),
                (_, _, "11") => "Done: pressed lock; the device is locked and its screen off.".into(),
                (_, "0", "10") => {
                    "Done: pressed lock; the device is locked, but its display still reads on.".into()
                }
                (_, _, "10") => {
                    "Done: pressed lock; the screen is on, at the lock screen (home unlocks it).".into()
                }
                (_, _, "01") => "Done: pressed lock; the screen is off, not yet locked.".into(),
                _ => "Done: pressed lock; the screen is on, unlocked.".to_string(),
            })
        })(),
        "action" => (|| {
            let ringer = || state("com.apple.springboard.ringerstate");
            let was = ringer()?;
            press()?;
            let now = changed(ringer, &was);
            let mode = if now == "0" { "Silent" } else { "Ring" };
            Ok(match now == was {
                true => format!("Sent: held action 1.2 s, but the ringer still reads {mode}."),
                false => format!("Done: held action 1.2 s; the ringer is on {mode}."),
            })
        })(),
        "volume-up" | "volume-down" => press().map(|_| format!(
            "Sent: pressed {name}: a simulator draws no volume panel and its level can't be read here."
        )),
        "siri" => press().map(|_| {
            "Sent: held siri 0.8 s: whether Siri came up, or heard anything, can't be read here; a snapshot or screenshot shows its orb if it did.".into()
        }),
        _ => return None,
    })
}

/// The read once it differs from `was`, up to 2 s.
fn changed(read: impl Fn() -> Result<String, String>, was: &str) -> String {
    reads(read, was, Duration::from_secs(2), |now| now != was)
}

/// The read once it's `done`, or the last one after `wait`.
fn reads(
    read: impl Fn() -> Result<String, String>,
    was: &str,
    wait: Duration,
    done: impl Fn(&str) -> bool,
) -> String {
    let until = Instant::now() + wait;
    loop {
        thread::sleep(Duration::from_millis(150));
        let now = read().unwrap_or_else(|_| was.into());
        if done(&now) || Instant::now() > until {
            return now;
        }
    }
}

/// Awake, Asleep or Dozing.
fn awake(serial: &str) -> Result<String, String> {
    let out = android::shell(serial, &["dumpsys", "power"], 10)?;
    (out.lines()
        .find_map(|l| l.trim().strip_prefix("mWakefulness=")))
    .map(String::from)
    .ok_or("dumpsys power has no wakefulness.".into())
}

/// The media stream's volume as "5 of 25".
fn volume(serial: &str) -> Result<String, String> {
    let out = android::shell(
        serial,
        &["cmd", "media_session", "volume", "--stream", "3", "--get"],
        10,
    )?;
    // "volume is 5 in range [0..25]"
    let line = out
        .lines()
        .find(|l| l.contains("volume is"))
        .ok_or("The volume didn't read.")?;
    let n: Vec<&str> = line
        .split(|c: char| !c.is_ascii_digit())
        .filter(|s| !s.is_empty())
        .collect();
    match n[..] {
        [v, _, top, ..] => Ok(format!("{v} of {top}")),
        _ => Err("The volume didn't read.".into()),
    }
}

/// Whether verb `w` needs the screen awake and unlocked: input, an open, a launch, a recording.
pub(in crate::sim) fn wakes(w: &crate::sim::verbs::Words) -> bool {
    match w.verb {
        "open" | "launch" | "tap" | "double-tap" | "swipe" | "pinch" | "twist" | "type"
        | "alert" | "fill" => true,
        "key" => w.rest.first() != Some(&"lock"),
        "record" => w.rest.first() == Some(&"start"),
        _ => false,
    }
}

/// The screen woken and unlocked, as a person would: a locked phone refuses to open a page or an
/// app, and records only its lock screen. iOS: home once lights the lock screen, again unlocks it.
pub(in crate::sim) fn wake(data: &Path, here: &dyn Fn() -> bool, d: &Device) -> Result<(), String> {
    if d.android() {
        let Some(s) = d.serial.as_deref() else {
            return Ok(());
        };
        let line = "dumpsys power | grep -q mWakefulness=Awake || { input keyevent KEYCODE_WAKEUP; sleep 0.5; }; wm dismiss-keyguard";
        android::shell(s, &["sh", "-c", line], 15)?;
        return match awake(s)? {
            a if a == "Awake" => Ok(()),
            a => Err(format!(
                "Not sent: {}'s screen stays off ({a}) after a wake key. Run this again; if it still fails, ask the owner to unlock it.",
                d.name
            )),
        };
    }
    simctl::settle(here, &d.udid)?;
    let read = |n: &str| {
        let out = simctl::run(&["spawn", &d.udid, "notifyutil", "-g", n], 10)?;
        Ok::<_, String>(out.split_whitespace().last().unwrap_or("").to_string())
    };
    let screen = || {
        Ok(read("com.apple.springboard.lockstate")?
            + &read("com.apple.springboard.hasBlankedScreen")?)
    };
    for _ in 0..3 {
        let was = screen()?;
        if was.starts_with('0') {
            return Ok(());
        }
        let home = json!({"op": "button", "udid": d.udid, "name": "home"});
        helper::call(data, here, home, Duration::from_secs(15))?;
        changed(screen, &was);
    }
    match screen()?.starts_with('0') {
        true => Ok(()),
        false => Err(format!(
            "Not sent: {} stays locked after pressing home three times, so it may have a passcode. Ask the owner to unlock it, then run this again.",
            d.name
        )),
    }
}

/// `url` opened on an iOS simulator. A locked or still-starting one refuses it, so a refusal is
/// tried once more after waking it.
pub(in crate::sim) fn open_url(
    data: &Path,
    here: &dyn Fn() -> bool,
    d: &Device,
    url: &str,
) -> Result<(), String> {
    if simctl::run(&["openurl", &d.udid, url], 30).is_ok() {
        return Ok(());
    }
    wake(data, here, d)?;
    thread::sleep(Duration::from_secs(1));
    simctl::run(&["openurl", &d.udid, url], 30).map(drop).map_err(|_| format!(
        "Not sent: {} didn't open {url}, twice, the second time awake and unlocked. If it's a custom scheme, its app may not be installed (brigadier sim apps lists them); else take a screenshot to see what's in the way, then run this again.",
        d.name
    ))
}

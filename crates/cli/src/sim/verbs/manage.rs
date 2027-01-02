//! Managing devices and their apps: `create`, `delete`, `erase`, `apps`, `uninstall`, `terminate`,
//! `wait`, `status-bar`, `clipboard` and `add-media`, through the same calls the app's menus use.

use super::{Words, batch, place, refused};
use crate::sim::simctl::{self, Device};
use crate::sim::{android, asks, create, emulator, holder, live, lock, records, screen};
use serde_json::{Value, json};
use std::fs;
use std::path::Path;

/// The verbs `run` answers on a device that's up.
pub(super) const VERBS: [&str; 7] = [
    "apps",
    "uninstall",
    "terminate",
    "wait",
    "status-bar",
    "clipboard",
    "add-media",
];

fn answer(v: Value) -> Result<Value, String> {
    match v["ok"] == true {
        true => Ok(v),
        false => Err(v["error"].as_str().unwrap_or("It failed.").to_string()),
    }
}

/// `create ios|android [--model "<name>"] [--os "<version>"] [--name "<name>"] [--choices]`.
/// Only when the user asked for a new one: else it fills their machine with copies.
pub(super) fn create(data: &Path, chat: &str, w: &Words) -> Result<String, String> {
    let Some(platform @ ("ios" | "android")) = w.rest.first().copied() else {
        return Err("Not sent: brigadier sim create ios|android [--model \"<name>\"] [--os \"<version>\"] [--name \"<name>\"] [--choices].".into());
    };
    let choices = answer(create::create(
        data,
        &json!({"platform": platform, "choices": true}),
    ))?;
    let runtimes = choices["runtimes"].as_array().cloned().unwrap_or_default();
    let kinds = |r: &Value| r["kinds"].as_array().cloned().unwrap_or_default();
    let named = |v: &Value| v["name"].as_str().unwrap_or("").to_string();
    if w.get("--choices").is_some() {
        let lines: Vec<String> = (runtimes.iter())
            .map(|r| {
                let models: Vec<String> = kinds(r).iter().map(named).collect();
                format!("{}: {}", named(r), models.join(", "))
            })
            .collect();
        return Ok(format!(
            "Each OS with its models. When the user asked for a new one: brigadier sim create {platform} --os \"<OS>\" --model \"<model>\" --asked \"<three or more words in a row from their message, or all of a two-word one>\".\n{}",
            lines.join("\n")
        ));
    }
    if w.asked != Some(true) {
        return Err(format!(
            "Not sent: a new simulator or emulator is made only when the user asked for one. Use one they have: brigadier sim list. {}",
            w.unless_asked("a new one")
        ));
    }
    let is = |v: &Value, want: &str| {
        let name = named(v);
        v["id"]
            .as_str()
            .is_some_and(|i| i.eq_ignore_ascii_case(want))
            || name.eq_ignore_ascii_case(want)
            || name
                .rsplit(' ')
                .next()
                .is_some_and(|n| n.eq_ignore_ascii_case(want))
    };
    let (os, model) = (w.get("--os"), w.get("--model"));
    let more = format!("brigadier sim create {platform} --choices lists them");
    let runtime = match (os, model) {
        (Some(o), _) => runtimes.iter().find(|r| is(r, o)),
        (None, Some(m)) => runtimes.iter().find(|r| kinds(r).iter().any(|k| is(k, m))),
        (None, None) => {
            (runtimes.iter().find(|r| r["id"] == choices["runtime"])).or(runtimes.first())
        }
    }
    .ok_or(format!("Not sent: no such OS or model here; {more}."))?;
    let picked = choices["kind"].as_str().unwrap_or("");
    let usual = |k: &&Value| ["iPhone", "Pixel"].iter().any(|p| named(k).starts_with(p));
    let all = kinds(runtime);
    let kind = match model {
        Some(m) => all.iter().find(|k| is(k, m)),
        None => (all.iter().find(|k| k["id"] == picked))
            .or_else(|| all.iter().find(usual))
            .or(all.first()),
    }
    .ok_or(format!(
        "Not sent: {} has no model {}; {more}.",
        named(runtime),
        model.unwrap_or("")
    ))?;
    let made = answer(create::create(
        data,
        &json!({"platform": platform, "runtime": runtime["id"], "kind": kind["id"], "name": w.get("--name")}),
    ))?;
    let id = made["device"].as_str().unwrap_or("");
    records::add(data, &create::made(data), &format!("{chat}\t{id}"));
    Ok(format!(
        "Done: created {} ({}, {id}); brigadier sim boot --device {id} next.",
        named(&made),
        named(runtime)
    ))
}

/// `delete` and `erase`: only a device `chat` made, or one the user asked for it on; refused while
/// another session has the device, asked first at Ask.
pub(super) fn remove(
    data: &Path,
    me: &str,
    chat: &str,
    d: &Device,
    w: &Words,
    rows: &[Value],
    here: &dyn Fn() -> bool,
) -> Result<String, String> {
    let made = format!("{chat}\t{}", d.udid);
    if w.asked != Some(true) && !records::lines(&create::made(data)).contains(&made) {
        return Err(format!(
            "Not sent: this chat didn't make {}, so it's the user's to {}. {}",
            d.name,
            w.verb,
            w.unless_asked("that")
        ));
    }
    let free = || match holder::other(data, me, chat, &d.udid) {
        Some(other) => Err(format!(
            "Not sent: {} is in use by {}; it can be {}d once that session lets it go.",
            d.name,
            place::who(data, rows, me, chat, &other),
            w.verb
        )),
        None => Ok(()),
    };
    free()?;
    asks::ask(data, me, &d.udid, &d.name, here).map_err(|v| refused(&v))?;
    if !here() {
        return Err("Stopped.".into());
    }
    let busy = holder::one_at_a_time(&d.udid);
    let _one = lock(&busy);
    // Another session may have taken it while the user was asked.
    free()?;
    if w.verb == "delete" {
        create::remove(data, d)?;
        return Ok(format!("Done: deleted {} ({}).", d.name, d.udid));
    }
    match &d.serial {
        Some(serial) if d.android() => {
            emulator::shutdown(serial)?;
            wipe(&d.udid)?;
        }
        _ if d.android() => wipe(&d.udid)?,
        _ => {
            if d.booted || d.booting {
                simctl::shutdown(&d.udid)?;
            }
            simctl::run(&["erase", &d.udid], 120)?;
        }
    }
    records::drop_device(data, &d.udid);
    holder::clear_device(&d.udid);
    screen::forget(me, Some(&d.udid));
    super::forget();
    Ok(format!(
        "Done: erased {}; it's shut down: brigadier sim boot --device \"{}\" next.",
        d.name, d.name
    ))
}

/// An AVD's user data goes, as the emulator's Wipe Data: its next boot starts from the system image.
fn wipe(avd: &str) -> Result<(), String> {
    let home = android::avd_home().ok_or("No folder for emulators.")?;
    let ini = fs::read_to_string(home.join(format!("{avd}.ini")))
        .map_err(|e| format!("Not sent: {avd}'s AVD couldn't be read: {e}"))?;
    let at = android::avd_dir(&home, avd, &ini);
    let gone = |r: std::io::Result<()>| match r {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    };
    let files = ["userdata-qemu.img", "cache.img", "encryptionkey.img"];
    (files.iter())
        .flat_map(|f| [f.to_string(), format!("{f}.qcow2")])
        .try_for_each(|f| gone(fs::remove_file(at.join(f))))
        .and(gone(fs::remove_dir_all(at.join("snapshots"))))
        .map_err(|e| format!("Couldn't erase {avd}: {e}"))
}

/// One of `VERBS` on a booted, held device.
pub(super) fn run(
    data: &Path,
    here: &dyn Fn() -> bool,
    me: &str,
    d: &Device,
    w: &Words,
) -> Result<String, String> {
    if !d.android() {
        simctl::settle(here, &d.udid)?;
    }
    let arg = |what: &str| {
        (w.rest.first().copied())
            .ok_or_else(|| crate::sim::wrong(&format!("Not sent: give {what}."), w.verb))
    };
    let u = d.udid.as_str();
    let control = |v: Value| {
        let mut req = v;
        req["device"] = u.into();
        answer(crate::sim::control::run(data, &req))
    };
    match w.verb {
        "set" => conditions(d, &control),
        "wait" => batch::wait(data, here, me, d, w, live::taken(u)),
        "apps" => apps(d),
        "uninstall" => {
            let app = arg("the bundle id or package")?;
            if !super::stop::uninstall(d, app) {
                return Err(format!(
                    "Not sent: {app} couldn't be uninstalled from {}; brigadier sim apps lists what's there.",
                    d.name
                ));
            }
            records::remove_installed(data, u, app);
            Ok(format!("Done: uninstalled {app} from {}.", d.name))
        }
        "terminate" => {
            let app = arg("the bundle id or package")?;
            let done = match &d.serial {
                Some(s) => android::shell(s, &["am", "force-stop", app], 30).map(drop),
                None => simctl::run(&["terminate", u, app], 30).map(drop),
            };
            match done {
                // Newer simctl fails with no word for an app that wasn't running: read it.
                Err(e)
                    if e.contains("found nothing to terminate")
                        || running(d, app) == Some(false) =>
                {
                    Ok(format!("Done: {app} wasn't running."))
                }
                Err(e) => Err(e),
                Ok(()) => Ok(match running(d, app) {
                    Some(false) => format!("Done: {app} is stopped on {}.", d.name),
                    Some(true) => format!(
                        "Sent: asked {app} to stop, and it still runs on {}: snapshot to see it.",
                        d.name
                    ),
                    None => format!(
                        "Sent: asked {app} to stop on {}; its processes couldn't be read back.",
                        d.name
                    ),
                }),
            }
        }
        "status-bar" => {
            let how = arg("live, 941 or full")?;
            if !["live", "941", "full"].contains(&how) {
                return Err("Not sent: status-bar is live, 941 or full.".into());
            }
            control(json!({"control": "statusBar", "value": how}))?;
            Ok(format!(
                "Sent: the status bar is {how}: a screenshot shows it."
            ))
        }
        "clipboard" => match w.rest.as_slice() {
            [] | ["get"] => {
                let v = control(json!({"control": "clipboard"}))?;
                Ok(format!(
                    "The clipboard holds: {}",
                    v["text"].as_str().unwrap_or("")
                ))
            }
            ["set", text] => {
                control(json!({"control": "setClipboard", "text": text}))?;
                let now = control(json!({"control": "clipboard"}));
                Ok(match now.is_ok_and(|v| v["text"].as_str() == Some(*text)) {
                    true => "Done: the clipboard is set.".into(),
                    false => "Sent: the clipboard was set, but it didn't read back the same: clipboard get to see it.".into(),
                })
            }
            _ => Err("Not sent: clipboard [get] or clipboard set \"<text>\".".into()),
        },
        "add-media" => {
            let path = arg("a photo, video or file's absolute path")?;
            if !Path::new(path).is_absolute() || !Path::new(path).is_file() {
                return Err(format!(
                    "Not sent: {path} isn't a file at an absolute path."
                ));
            }
            if path.to_lowercase().ends_with(".apk") {
                return Err(format!(
                    "Not sent: {path} is an app: brigadier sim launch it."
                ));
            }
            // As the panel's drop: a photo or video to the library, any other file to the front
            // app's Documents (iOS) or Download (Android), never over one there.
            let v = crate::sim::dropped::dropped(data, d, path)
                .map_err(|e| e.replace("drop it again", "brigadier sim add-media it again"))?;
            Ok(format!("Done: {}", v["text"].as_str().unwrap_or("")))
        }
        v => Err(format!("No verb `{v}`.")),
    }
}

/// Whether `app` has a process on `d` now; None when that couldn't be read.
fn running(d: &Device, app: &str) -> Option<bool> {
    match &d.serial {
        Some(s) => {
            let line = format!("pidof {} || true", android::quote(app));
            let pids = android::adb(&["-s", s, "shell", &line], 10).ok()?;
            Some(!pids.trim().is_empty())
        }
        // `PID Status Label`, an app's label `UIKitApplication:<bundle>[…]`; a pid of `-` isn't running.
        None => {
            let jobs = simctl::run(&["spawn", &d.udid, "launchctl", "list"], 15).ok()?;
            let label = format!("UIKitApplication:{app}[");
            Some(jobs.lines().any(|l| {
                let f: Vec<&str> = l.split_whitespace().collect();
                f.len() > 2 && f[0] != "-" && f[2].starts_with(&label)
            }))
        }
    }
}

/// A bare `set`: the conditions this device takes, and what its switches read now, as the panel's menu.
fn conditions(
    d: &Device,
    control: &dyn Fn(Value) -> Result<Value, String>,
) -> Result<String, String> {
    let names = control(json!({"control": "conditions"}))?;
    let names: Vec<&str> = (names["names"].as_array().into_iter().flatten())
        .filter_map(Value::as_str)
        .collect();
    let state = control(json!({"control": "toggles"}))?;
    let now: Vec<String> = (state["state"].as_object().into_iter().flatten())
        .map(|(k, v)| match (k.as_str(), v) {
            (_, Value::Bool(on)) if k == "biometric" => {
                format!("biometric enrolled {}", on_off(*on))
            }
            (_, Value::Bool(on)) => format!("{k} {}", on_off(*on)),
            ("battery", b) => format!(
                "battery {}% {}",
                b["level"],
                if b["charging"] == true {
                    "charging"
                } else {
                    "unplugged"
                }
            ),
            (_, v) => format!("{k} {}", v.as_str().unwrap_or("")),
        })
        .collect();
    Ok(format!(
        "{} takes brigadier sim set {}.\nIt reads now: {}. The others read nothing back here.",
        d.name,
        names.join("|"),
        now.join(" · ")
    ))
}

fn on_off(on: bool) -> &'static str {
    if on { "on" } else { "off" }
}

/// The apps the user installed: bundle id and name on iOS, package on Android.
fn apps(d: &Device) -> Result<String, String> {
    let lines: Vec<String> = match &d.serial {
        Some(s) => (android::shell(s, &["pm", "list", "packages", "-3"], 30)?.lines())
            .filter_map(|l| l.trim().strip_prefix("package:").map(String::from))
            .collect(),
        None => (simctl::apps(&d.udid)?.as_object().into_iter().flatten())
            .filter(|(_, a)| a["ApplicationType"] == "User")
            .map(|(id, a)| {
                let name = a["CFBundleDisplayName"]
                    .as_str()
                    .or(a["CFBundleName"].as_str());
                format!("{id} · {}", name.unwrap_or(""))
            })
            .collect(),
    };
    Ok(match lines.is_empty() {
        true => format!(
            "No apps installed on {}; brigadier sim install <path> adds one.",
            d.name
        ),
        false => lines.join("\n"),
    })
}

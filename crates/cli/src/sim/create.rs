//! Add simulator… and Add emulator… (simulator.md "Controls", D58): what can be made, and making it;
//! and which devices are booting now, whoever asked, so every view shows them booting, not booted.

use super::{holder, lock, records, setup, simctl, verbs, views};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// `{"op": "sim_create", "platform", "choices": true}`: what Add simulator… or Add emulator… can make,
/// each OS with its models, and the one picked to start with. With `"runtime"` and `"kind"` it makes
/// that one, named `"name"` if given, else as its model, numbered only when the name's taken (D58):
/// a simulator is the user's like any other; an AVD is Brigadier's, listed so Remove deletes it.
pub fn create(data: &Path, req: &Value) -> Value {
    let platform = req["platform"].as_str();
    if req["choices"] == true {
        let choices = match platform {
            Some("ios") => ios_choices(),
            Some("android") => super::sdk::phone_choices(data),
            _ => Err("iOS or Android.".into()),
        };
        return match choices {
            Ok(mut v) => (v["ok"] = true.into(), v).1,
            Err(e) => json!({"ok": false, "error": e}),
        };
    }
    // One at a time, so two windows adding at once don't both take the same free name.
    static CREATING: Mutex<()> = Mutex::new(());
    let _one = lock(&CREATING);
    let (runtime, kind) = (
        req["runtime"].as_str().unwrap_or(""),
        req["kind"].as_str().unwrap_or(""),
    );
    let name = req["name"]
        .as_str()
        .map(str::trim)
        .filter(|n| !n.is_empty());
    let made = match platform {
        Some("ios") => new_simulator(runtime, kind, name),
        Some("android") if kind == "pixel_10" => super::sdk::add_phone(data, runtime, name)
            .inspect(|(id, _)| records::avd_added(data, id)),
        Some("android") => Err("Pick a model to make.".into()),
        _ => Err("iOS or Android.".into()),
    };
    match made {
        Ok((id, name)) => {
            verbs::forget();
            json!({"ok": true, "device": id, "name": name})
        }
        Err(e) => json!({"ok": false, "error": e}),
    }
}

/// `{"op": "sim_delete", "device"}`: stops the simulator or AVD if running, clears its views and
/// leases, and deletes it from disk.
pub fn delete(data: &Path, req: &Value) -> Value {
    let id = req["device"].as_str().unwrap_or("");
    if id.is_empty() {
        return json!({"ok": false, "error": "Pick a device to delete."});
    }
    let found = verbs::devices().map(|all| all.into_iter().find(|d| d.udid == id));
    let d = match found {
        Ok(Some(d)) => d,
        Ok(None) => return json!({"ok": false, "error": format!("No device {id}.")}),
        Err(e) => return json!({"ok": false, "error": e}),
    };
    let busy = holder::one_at_a_time(id);
    let _one = lock(&busy);
    match remove(data, &d) {
        Ok(()) => json!({"ok": true}),
        Err(e) => json!({"ok": false, "error": e}),
    }
}

/// The devices agents made for a user who asked, each `<chat>\t<device>`: that chat's to delete.
pub(super) fn made(data: &Path) -> PathBuf {
    records::dir(data).join("made")
}

/// `id` was deleted: a later device of its name isn't an agent's.
pub(super) fn unmade(data: &Path, id: &str) {
    let keep = |l: &str| l.split_once('\t').is_none_or(|(_, d)| d != id);
    records::locked(data, || records::strip(&made(data), &keep));
}

/// `delete`'s work, its device's lock held.
pub(super) fn remove(data: &Path, d: &simctl::Device) -> Result<(), String> {
    let id = d.udid.as_str();
    if d.android() {
        setup::remove_avd(data, id)?;
    } else {
        if d.booted {
            let _ = simctl::shutdown(id);
        }
        simctl::run(&["delete", id], 60)?;
        unmade(data, id);
    }
    records::drop_device(data, id);
    holder::clear_device(id);
    views::remove_device(data, id);
    let _ = crate::pins::drop_device(data, id);
    verbs::forget();
    Ok(())
}

/// The next free name for a model: its own, else "<name> (2)", "(3)"…, as Xcode names a second.
pub(super) fn free_name(name: &str, taken: &[String]) -> String {
    (1..)
        .map(|n| match n {
            1 => name.to_string(),
            n => format!("{name} ({n})"),
        })
        .find(|n| !taken.contains(n))
        .unwrap_or_default()
}

/// Each available iOS runtime, newest first, with its iPhones and iPads; picked to start with, the
/// newest regular iPhone on the newest runtime that has one.
fn ios_choices() -> Result<Value, String> {
    let list: Value =
        serde_json::from_str(&simctl::run(&["list", "runtimes", "available", "-j"], 30)?)
            .map_err(|e| format!("simctl's list didn't read: {e}"))?;
    // A regular iPhone; the foldable stays pickable in the list (D79).
    // shortcut: foldables told by name, as simctl marks none; upgrade when a device type says it folds.
    let regular = |t: &Value| {
        let name = t["name"].as_str().unwrap_or("");
        t["productFamily"] == "iPhone" && !["SE", "Duo", "Fold"].iter().any(|w| name.contains(w))
    };
    let mut runtimes = vec![];
    let mut picked = None;
    for r in (list["runtimes"].as_array().into_iter().flatten()).rev() {
        if r["platform"] != "iOS" {
            continue;
        }
        let types: Vec<&Value> = (r["supportedDeviceTypes"].as_array().into_iter().flatten())
            .filter(|t| matches!(t["productFamily"].as_str(), Some("iPhone" | "iPad")))
            .collect();
        if types.is_empty() {
            continue;
        }
        if picked.is_none()
            && let Some(t) = types.iter().find(|t| regular(t))
        {
            picked = Some((r["identifier"].clone(), t["identifier"].clone()));
        }
        // iPhones first, then iPads, each in simctl's own order (newest first).
        let (phones, pads): (Vec<&Value>, Vec<&Value>) = types
            .into_iter()
            .partition(|t| t["productFamily"] == "iPhone");
        runtimes.push(json!({
            "id": r["identifier"], "name": r["name"],
            "kinds": phones.into_iter().chain(pads).map(|t| json!({"id": t["identifier"], "name": t["name"]})).collect::<Vec<_>>(),
        }));
    }
    let (runtime, kind) = picked
        .or_else(|| {
            Some((
                runtimes.first()?["id"].clone(),
                runtimes.first()?["kinds"][0]["id"].clone(),
            ))
        })
        .ok_or("iOS for simulators isn't installed: add it in Xcode › Settings › Components.")?;
    Ok(json!({"runtimes": runtimes, "runtime": runtime, "kind": kind}))
}

/// `simctl create` of model `kind` on `runtime`, named `named` or as its model; its UDID and name.
fn new_simulator(
    runtime: &str,
    kind: &str,
    named: Option<&str>,
) -> Result<(String, String), String> {
    if !runtime.starts_with("com.apple.CoreSimulator.SimRuntime.iOS-") {
        return Err("Pick an iOS version.".into());
    }
    let list: Value = serde_json::from_str(&simctl::run(&["list", "devicetypes", "-j"], 30)?)
        .map_err(|e| format!("simctl's list didn't read: {e}"))?;
    let name = (list["devicetypes"].as_array().into_iter().flatten())
        .find(|t| t["identifier"] == kind)
        .and_then(|t| t["name"].as_str())
        .ok_or("Pick a model to make.")?;
    let name = named.unwrap_or(name).to_string();
    let taken: Vec<String> = simctl::devices()?.into_iter().map(|d| d.name).collect();
    let free = free_name(&name, &taken);
    let id = simctl::run(&["create", &free, kind, runtime], 60)?;
    Ok((id.trim().to_string(), free))
}

/// Devices booting now, whichever view or agent asked: when each started, and whether it's in a first
/// boot's setup (bootstatus's Data Migration), so every picker and view shows it booting, not booted.
static BOOTING: Mutex<Option<HashMap<String, (std::time::Instant, bool)>>> = Mutex::new(None);

/// Marks `udid` booting till dropped.
pub(super) struct Booting(String);
impl Booting {
    pub fn start(udid: &str) -> Booting {
        (lock(&BOOTING).get_or_insert_default())
            .insert(udid.into(), (std::time::Instant::now(), false));
        Booting(udid.into())
    }
}
impl Drop for Booting {
    fn drop(&mut self) {
        lock(&BOOTING).get_or_insert_default().remove(&self.0);
    }
}

/// Whether any device boots now: a helper's slow answer then is no sign it hangs (helper.rs).
pub(super) fn any_booting() -> bool {
    lock(&BOOTING).as_ref().is_some_and(|b| !b.is_empty())
}

/// bootstatus's step for a booting device: `setup` while a first boot migrates its data.
pub(super) fn booting_step(udid: &str, setup: bool) {
    if let Some(at) = lock(&BOOTING).get_or_insert_default().get_mut(udid) {
        at.1 = setup;
    }
}

/// `{"seconds", "setup"}` while `udid` boots.
pub(super) fn booting(udid: &str) -> Option<Value> {
    let all = lock(&BOOTING);
    let (at, setup) = all.as_ref()?.get(udid)?;
    Some(json!({"seconds": at.elapsed().as_secs(), "setup": setup}))
}

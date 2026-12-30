//! Which device a verb is for, when `--device` doesn't say: never a silent guess between two.

use super::Words;
use crate::sim::holder;
use crate::sim::simctl::{self, Device};
use serde_json::Value;
use std::path::Path;

fn names(all: &[&Device]) -> String {
    (all.iter())
        .map(|d| format!("\"{}\" ({})", d.name, d.udid))
        .collect::<Vec<_>>()
        .join(", ")
}

/// The device a verb is for: `--device`'s name or UDID, else the one `me` drives, else the one
/// booted device `chat` leases, else a booted free device (on `boot`, reusing a booted free device
/// before booting a shut-down one).
pub(super) fn device(
    data: &Path,
    me: &str,
    chat: &str,
    w: &Words,
    all: &[Device],
    rows: &[Value],
) -> Result<Device, String> {
    if simctl::NO_IOS && w.verb == "boot" && w.rest.first() == Some(&"ios") {
        return Err(simctl::INTEL.into());
    }
    let named = (w.get("--device")).or_else(|| {
        ["delete", "erase"]
            .contains(&w.verb)
            .then(|| w.rest.first().copied())?
    });
    if w.verb == "delete" && named.is_none() {
        return Err("Not sent: name the device: brigadier sim delete --device <name|udid>.".into());
    }
    if let Some(d) = named {
        let found = (all.iter())
            .find(|x| x.udid.eq_ignore_ascii_case(d))
            .or_else(|| {
                let named = all.iter().filter(|x| x.name.eq_ignore_ascii_case(d));
                named.clone().find(|x| x.booted).or(named.clone().next())
            });
        let known: Vec<&str> = all.iter().map(|x| x.name.as_str()).collect();
        return found.cloned().ok_or(match known.is_empty() {
            true => format!(
                "No simulator {d}, and none on this machine. {}",
                make(if simctl::NO_IOS {
                    "android"
                } else {
                    "ios|android"
                })
            ),
            false => format!("No simulator {d}. There are: {}.", known.join(", ")),
        });
    }
    let held = |x: &&Device| holder::holder(&x.udid).as_deref() == Some(me);
    let leased = |x: &&Device| holder::chat_lease(data, &x.udid).as_deref() == Some(chat);
    let is_free = |x: &&Device| free(data, me, chat, x);
    // `boot android` or `boot ios`; else an iPhone (an iPad where there's none), else an emulator.
    let kind = w.rest.first().copied().unwrap_or("");
    let phones = all.iter().any(|x| family(x) == "iPhone");
    let apple = |x: &Device| family(x) == "iPhone" || (!phones && family(x) == "iPad");
    let fits = |x: &&Device| match kind {
        "android" => x.android(),
        "ios" => apple(x),
        _ => x.android() || apple(x),
    };
    let boot = w.verb == "boot";
    let kinds = |x: &&Device| !boot || kind.is_empty() || fits(x);
    // A boot passes over the chat's device another of its agents drives: it boots another.
    let others = |x: &&Device| boot && holder::blocking_holder(me, chat, &x.udid).is_some();
    let driven: Vec<&Device> = all.iter().filter(|x| held(x) && kinds(x)).collect();
    let mine_all: Vec<&Device> = (all.iter())
        .filter(|x| leased(x) && kinds(x) && !others(x))
        .collect();
    let up: Vec<&Device> = mine_all.iter().copied().filter(|x| x.booted).collect();
    if driven.len() > 1 {
        return Err(format!(
            "You drive more than one device: name one with --device ({}).",
            names(&driven)
        ));
    }
    let two = match up.len() {
        0 => mine_all.len() > 1,
        n => n > 1 && !boot,
    };
    if driven.is_empty() && two {
        let both = if up.is_empty() { &mine_all } else { &up };
        return Err(format!(
            "This chat has more than one device: name one with --device ({}).",
            names(both)
        ));
    }
    let mine = (driven.iter().copied().find(|x| x.booted))
        .or_else(|| driven.first().copied())
        .or_else(|| up.first().copied())
        .or_else(|| mine_all.first().copied());
    let mut free: Vec<&Device> = all.iter().filter(|x| x.booted && is_free(x)).collect();
    // Shutdown refuses naming the one another has; a read never lands on another's busy device.
    if free.is_empty() && w.verb == "shutdown" {
        free = all.iter().filter(|x| x.booted).collect();
    }
    if let (None, true) = (mine, boot) {
        let up = free.iter().copied().find(fits);
        let down = all.iter().filter(fits).find(|x| !x.booted && is_free(x));
        let taken = busy(data, rows, me, chat, all.iter().filter(fits));
        let what = match kind {
            "android" => "Android emulator",
            "ios" => "iPhone simulator",
            _ if simctl::NO_IOS => "Android emulator",
            _ => "simulator or emulator",
        };
        let create = match kind {
            "" if simctl::NO_IOS => "android",
            "" => "ios|android",
            k => k,
        };
        return up.or(down).cloned().ok_or(match taken.is_empty() {
            true => format!(
                "Not sent: there's no {what} on this machine yet. {}",
                make(create)
            ),
            false => format!(
                "Not sent: no {what} is free. In use: {taken}. Wait for that session, or ask the user."
            ),
        });
    }
    match (mine, free.as_slice()) {
        (Some(d), _) => Ok(d.clone()),
        (None, [d]) => Ok((*d).clone()),
        (None, []) => Err("No free device is booted: brigadier sim boot.".into()),
        (None, _) => Err(format!(
            "More than one device is booted: name one with --device ({}).",
            names(&free)
        )),
    }
}

/// Whether `x` is free to `me` in `chat`: no other agent drives it, no other working chat holds it.
fn free(data: &Path, me: &str, chat: &str, x: &Device) -> bool {
    holder::blocking_holder(me, chat, &x.udid).is_none()
        && holder::active_lease(data, &x.udid).is_none_or(|c| c == chat)
}

/// How a first device is made: on the user's yes.
fn make(platform: &str) -> String {
    format!(
        "Ask the user with a question card whether to make one. After their yes: brigadier sim create {platform} --asked \"<your question's words>\"."
    )
}

/// Those of `devices` another agent keeps from `me`, each with who, in words.
fn busy<'a>(
    data: &Path,
    rows: &[Value],
    me: &str,
    chat: &str,
    devices: impl Iterator<Item = &'a Device>,
) -> String {
    let taken = devices.filter_map(|x| {
        let other = holder::blocking_holder(me, chat, &x.udid)
            .or_else(|| holder::active_lease(data, &x.udid).filter(|c| c != chat))?;
        let who = super::place::who(data, rows, me, chat, &other);
        Some(format!("\"{}\" by {who}", x.name))
    });
    taken.collect::<Vec<_>>().join(", ")
}

/// The device a `boot` of `d` brings up: another of its kind when an agent has it. With those
/// passed over, in words, empty for none.
pub(super) fn boot(
    data: &Path,
    me: &str,
    chat: &str,
    w: &Words,
    d: Device,
    all: &[Device],
    rows: &[Value],
) -> (Device, String) {
    if w.get("--device").is_some() {
        let over = busy(data, rows, me, chat, std::iter::once(&d));
        return match other_free(data, me, chat, &d, all) {
            Some(x) if !over.is_empty() && family(x) == family(&d) => (x.clone(), over),
            _ => (d, String::new()),
        };
    }
    if holder::chat_lease(data, &d.udid).as_deref() == Some(chat) {
        return (d, String::new());
    }
    let kin = all.iter().filter(|x| x.android() == d.android());
    let over = busy(data, rows, me, chat, kin);
    (d, over)
}

/// iPhone or iPad, by its model: its name is the user's to change. Empty for Android.
fn family(d: &Device) -> &'static str {
    let is = |f: &&str| d.model.contains(*f);
    ["iPhone", "iPad"].into_iter().find(is).unwrap_or("")
}

/// A device of `d`'s platform free to `me`, of its kind first, then one that's up: what to use
/// when `d` is taken.
pub(super) fn other_free<'a>(
    data: &Path,
    me: &str,
    chat: &str,
    d: &Device,
    all: &'a [Device],
) -> Option<&'a Device> {
    (all.iter())
        .filter(|x| x.udid != d.udid && x.android() == d.android() && free(data, me, chat, x))
        .min_by_key(|x| (family(x) != family(d), !x.booted))
}

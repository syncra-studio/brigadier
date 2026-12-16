//! Which device a verb is for, when `--device` doesn't say: never a silent guess between two.

use super::Words;
use crate::sim::holder;
use crate::sim::simctl::{self, Device};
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
                "No simulator {d}, and none on this machine: brigadier sim create {}.",
                if simctl::NO_IOS {
                    "android"
                } else {
                    "ios|android"
                }
            ),
            false => format!("No simulator {d}. There are: {}.", known.join(", ")),
        });
    }
    let held = |x: &&Device| holder::holder(&x.udid).as_deref() == Some(me);
    let leased = |x: &&Device| holder::active_lease(data, &x.udid).as_deref() == Some(chat);
    let is_free = |x: &&Device| {
        holder::holder(&x.udid).is_none_or(|h| h == me)
            && holder::active_lease(data, &x.udid).is_none_or(|c| c == chat)
    };
    // `boot android` or `boot ios`; else an iPhone (an iPad where there's none), else an emulator.
    let kind = w.rest.first().copied().unwrap_or("");
    let phones = all
        .iter()
        .any(|x| !x.android() && x.name.starts_with("iPhone"));
    let apple = |x: &Device| {
        !x.android() && (x.name.starts_with("iPhone") || (!phones && x.name.starts_with("iPad")))
    };
    let fits = |x: &&Device| match kind {
        "android" => x.android(),
        "ios" => apple(x),
        _ => x.android() || apple(x),
    };
    let boot = w.verb == "boot";
    let kinds = |x: &&Device| !boot || kind.is_empty() || fits(x);
    let driven: Vec<&Device> = all.iter().filter(|x| held(x) && kinds(x)).collect();
    let mine_all: Vec<&Device> = all.iter().filter(|x| leased(x) && kinds(x)).collect();
    let up: Vec<&Device> = mine_all.iter().copied().filter(|x| x.booted).collect();
    if driven.is_empty() && up.len() > 1 && !boot {
        return Err(format!(
            "This chat has more than one device up: name one with --device ({}).",
            names(&up)
        ));
    }
    let mine = (driven.iter().copied().find(|x| x.booted))
        .or_else(|| driven.first().copied())
        .or_else(|| up.first().copied())
        .or_else(|| mine_all.first().copied());
    let mut free: Vec<&Device> = all.iter().filter(|x| x.booted && is_free(x)).collect();
    // Seeing one (show, hide, a screenshot, logs) needs no lease, so another's will do; shutdown refuses naming it.
    if free.is_empty() && (!super::acts(w.verb) || w.verb == "shutdown") {
        free = all.iter().filter(|x| x.booted).collect();
    }
    if let (None, true) = (mine, boot) {
        let up = free.iter().copied().find(fits);
        let down = all.iter().filter(fits).find(|x| !x.booted && is_free(x));
        return up.or(down).cloned().ok_or(format!(
            "No free {} to boot: name one with --device (brigadier sim list), or make one with brigadier sim create {}.",
            match kind {
                "android" => "Android emulator",
                "ios" => "iPhone simulator",
                _ if simctl::NO_IOS => "Android emulator",
                _ => "simulator or emulator",
            },
            if kind == "android" || simctl::NO_IOS {
                "android"
            } else {
                "ios"
            }
        ));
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

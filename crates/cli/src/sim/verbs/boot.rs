//! `boot`: brings a device up, or finds one already up, and attaches it to the chat.

use super::{Words, devices, forget, label, owed, place};
use crate::sim::simctl::{self, Device};
use crate::sim::{emulator, records, screen};
use serde_json::Value;
use std::path::Path;

/// Its hold is taken and approved; `undo` lets go of it on failure. `over`: those passed over for
/// it, as other agents use them.
#[allow(clippy::too_many_arguments)]
pub(super) fn boot(
    data: &Path,
    here: &dyn Fn() -> bool,
    me: &str,
    chat: &str,
    lead: bool,
    w: &Words,
    (d, over): (&Device, &str),
    rows_now: &[Value],
    undo: &dyn Fn(),
) -> Result<String, String> {
    let at = std::time::Instant::now();
    // The owner's boot may have finished while this call waited for the device.
    let d = devices()
        .and_then(|all| {
            (all.into_iter().find(|each| each.udid == d.udid))
                .ok_or("The device is no longer available.".into())
        })
        .inspect_err(|_| undo())?;
    // Started here: Brigadier's to shut down once no live session uses it. One already up
    // is the owner's and stays up.
    let mine = !d.booted && !d.booting;
    if mine {
        let who = |other: &str| place::who(data, rows_now, me, chat, other);
        crate::sim::warm::claim(data, &d, chat, w, &who).inspect_err(|_| undo())?;
    }
    // Only one coming up shows the boot screen, not one already on.
    let _booting = (!d.booted).then(|| crate::sim::create::Booting::start(&d.udid));
    let shown = place::on_boot(data, chat, &d.udid);
    let up = match d.android() {
        true if !d.booted => emulator::boot(data, here, &d.udid).map(drop),
        true => Ok(()),
        false => simctl::up(data, here, &d.udid, mine),
    };
    if mine {
        records::stamp(data, &d.udid);
    }
    if let Err(e) = up {
        // One still coming up past the time limit stays Brigadier's to shut down.
        if mine && !e.timed_out {
            records::unbooted(data, &d.udid);
        }
        if shown {
            place::off_boot(data, chat, &d.udid);
        }
        undo();
        forget();
        return Err(e.into());
    }
    // The chat's, so its archive or delete stops what its workers used.
    records::used(data, chat, &d.udid);
    let mut silent = None;
    if !d.android() {
        let settled = simctl::settle(here, &d.udid);
        crate::sim::control::enroll(data, &d);
        settled?;
        // Its first read: one that finds the accessibility silent puts it right before the agent needs
        // it, or the answer says what still works, as later reads say it only in short.
        screen::rebooted(&d.udid);
        silent = (screen::read(data, here, me, &d).err()).filter(|e| e.starts_with(screen::SILENT));
    }
    owed(data);
    forget();
    let next = place::after_boot(data, lead, me, &d.udid, rows_now);
    // Picked, not named: the user may have meant another.
    let picked = match w.get("--device") {
        None => {
            " Picked for you: if the user named a device, boot it by --device \"<name>\" (brigadier sim list)."
        }
        Some(_) => "",
    };
    let (l, s) = (label(&d), at.elapsed().as_secs());
    let what = match d.booted {
        true => format!("{l} was already on: this uses it rather than booting another"),
        false => format!("{l} is booted and settled ({s} s)"),
    };
    let over = match over {
        "" => String::new(),
        _ => format!(" Passed over, as in use: {over}."),
    };
    let silent = silent.unwrap_or_default();
    let next = format!("{silent}{over}{picked} {next}");
    Ok(crate::sim::helper::booted(
        data,
        here,
        d.android(),
        &what,
        next.trim_start(),
    ))
}

//! Each `brigadier sim` verb. An action says `Done:` only once its asked effect was read back:
//! the ref's element changed state, the typed text is in the field, or `--expect`'s words appeared;
//! else `Sent:` with what changed. A refusal before any input is `Not sent:`. A device is an iOS
//! Simulator or an Android emulator (droid.rs); both read and act through screen.rs and act.rs.

use super::screen::{self, Screen};
use super::simctl::{self, Device};
use super::{act, asks, droid, emulator, helper, holder, lock, records};
use crate::agent::refuse;
mod known;
mod list;
mod manage;
mod pick;
mod place;
mod stop;
use known::known;
pub(super) use known::{devices, forget};
use list::list;
pub(super) use place::who;
use serde_json::{Value, json};
use std::path::Path;
use std::time::Duration;
pub(super) use stop::{owed, stop};

#[path = "run.rs"]
mod batch;

/// Flags that take a value.
const VALUED: &str = "--device --expect --last --app --grep --ms --for --query --edge --at --in --corner --model --os --name --credential --field";
/// Verbs that change the device: they hold it, and at Ask they ask once a turn.
const ACTS: &str = "boot shutdown install launch open tap swipe pinch twist type key set location push appearance record run alert fill permission uninstall terminate status-bar clipboard add-media delete erase";
/// What a lead runs on a device without taking a turn's hold: its workers drive right after.
const LEAD_ACTS: [&str; 6] = [
    "boot",
    "shutdown",
    "install",
    "uninstall",
    "launch",
    "terminate",
];
/// The verbs that send input to the screen the agent last read.
const INPUTS: [&str; 10] = [
    "tap", "swipe", "pinch", "twist", "type", "key", "button", "alert", "run", "fill",
];
/// The verbs that only read, list, create or let go.
const SEES: &str = "list credentials create snapshot screenshot logs show hide release apps wait";

fn acts(verb: &str) -> bool {
    ACTS.split(' ').any(|a| a == verb)
}

fn sees(verb: &str) -> bool {
    SEES.split(' ').any(|a| a == verb)
}

pub(super) struct Words<'a> {
    pub verb: &'a str,
    pub rest: Vec<&'a str>,
    flag: Vec<(&'a str, &'a str)>,
    json: bool,
    pub batch: bool,
}

impl Words<'_> {
    pub fn get(&self, name: &str) -> Option<&str> {
        self.flag.iter().find(|(k, _)| *k == name).map(|(_, v)| *v)
    }
}

fn words(args: &[String]) -> Result<Words<'_>, String> {
    let mut w = Words {
        verb: "",
        rest: vec![],
        flag: vec![],
        json: false,
        batch: false,
    };
    let mut it = args.iter().map(String::as_str);
    while let Some(a) = it.next() {
        match a {
            // `set sms <from> "<text>"`: the text is the text, flag-shaped or not.
            v if w.verb == "set" && w.rest.len() == 2 && w.rest[0] == "sms" => w.rest.push(v),
            "--json" => w.json = true,
            f @ ("--interactive" | "--ids" | "--choices") => w.flag.push((f, "")),
            // After `--`, all is the app's own arguments.
            "--" => w.rest.extend(&mut it),
            f if VALUED.split(' ').any(|v| v == f) => {
                let v = it.next().ok_or(format!("{f} takes a value."))?;
                w.flag.push((f, v));
            }
            // Text to type or put on the clipboard is the text, flag-shaped or not.
            v if w.verb == "type" || w.verb == "clipboard" && w.rest.first() == Some(&"set") => {
                w.rest.push(v)
            }
            f if f.starts_with("--") && f != "--errors" => {
                return Err(format!("No flag {f}: brigadier sim --help."));
            }
            v if w.verb.is_empty() => w.verb = v,
            v => w.rest.push(v),
        }
    }
    if args.iter().any(|a| a == "--errors") {
        w.flag.push(("--errors", ""));
    }
    let snapshot_flags = ["--interactive", "--query", "--ids"];
    if w.verb != "snapshot" && snapshot_flags.iter().any(|f| w.get(f).is_some()) {
        return Err("Only snapshot takes --interactive, --query or --ids.".into());
    }
    if w.verb == "alert" {
        super::alert::action(&w.rest)?;
    }
    Ok(w)
}

pub(super) fn run(
    data: &Path,
    me: &str,
    args: &[String],
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
    (lead, line): (bool, Option<&str>),
) -> Value {
    let w = match words(args) {
        Ok(w) => w,
        Err(e) => return refuse(&e),
    };
    // An unknown verb is answered as one, before a lead is told to hand driving to a worker.
    if !acts(w.verb) && !sees(w.verb) {
        return refuse(&format!("No verb `{}`: brigadier sim --help.", w.verb));
    }
    if let Some(line) = line.filter(|_| !place::LEADS.contains(&w.verb)) {
        return refuse(line);
    }
    let done = verb(data, me, &w, rows, here, lead).map(|text| match helper::unchecked() {
        Some(note) if acts(w.verb) || w.verb == "snapshot" => format!("{text}\n{note}"),
        _ => text,
    });
    match done {
        Ok(text) if w.json => json!({"ok": true, "result": crate::agent::cap(&text)}),
        Ok(text) => json!({"ok": true, "text": crate::agent::cap(&text)}),
        Err(e) => refuse(&e),
    }
}

fn label(d: &Device) -> String {
    format!("{} ({}, {})", d.name, d.os, d.udid)
}

fn verb(
    data: &Path,
    me: &str,
    w: &Words,
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
    lead: bool,
) -> Result<String, String> {
    let steps = (w.verb == "run")
        .then(|| batch::parse(&w.rest))
        .transpose()?;
    let rows_now = rows();
    let chat = place::chat_of(&rows_now, me);
    // The list as it was in the last 10 s, read afresh when it can't name the device or the verb
    // changes it.
    let named =
        |x: &Device, n: &str| x.udid.eq_ignore_ascii_case(n) || x.name.eq_ignore_ascii_case(n);
    if w.verb == "create" {
        return manage::create(data, w);
    }
    if w.verb == "credentials" {
        return act::secrets::credentials(data, w);
    }
    let fresh = ["list", "boot", "shutdown", "delete", "erase"];
    let mut all = match fresh.contains(&w.verb) {
        true => devices()?,
        false => known()?,
    };
    let miss = match w.get("--device") {
        Some(n) => !all.iter().any(|x| named(x, n) && x.booted),
        None => !all.iter().any(|x| {
            x.booted
                && (holder::holder(&x.udid).as_deref() == Some(me)
                    || holder::chat_lease(data, &x.udid).as_deref() == Some(chat.as_str()))
        }),
    };
    if miss && w.verb != "list" {
        all = devices()?;
    }
    if w.verb == "list" {
        return Ok(list(data, me, &chat, &all, &rows_now));
    }
    let d = pick::device(data, me, &chat, w, &all, &rows_now)?;
    if ["delete", "erase"].contains(&w.verb) {
        return manage::remove(data, me, &chat, &d, w, &rows_now, here);
    }
    if w.verb == "release" {
        return place::release(data, &chat, me, &d);
    }
    if ["show", "hide"].contains(&w.verb) {
        return place::run(data, &chat, &d, w);
    }
    // Refused before anything is held, recorded or shown.
    if w.verb == "shutdown" && !d.booted && !d.booting {
        return Ok(format!("Done: {} is already shut down.", d.name));
    }
    if !d.booted && w.verb != "boot" && w.verb != "shutdown" {
        return Err(format!(
            "Not sent: {} isn't booted: brigadier sim boot --device \"{}\".",
            d.name, d.name
        ));
    }
    let had = holder::holder(&d.udid).as_deref() == Some(me);
    let leased = holder::chat_lease(data, &d.udid).as_deref() == Some(chat.as_str());
    let undo = || {
        if acts(w.verb) {
            holder::undo(me, &chat, &d.udid, had, leased)
        }
    };
    let mut took = false;
    // Who has it is asked before waiting on the device, so another's call is refused at once.
    if acts(w.verb) {
        // A lead's lifecycle and app verbs hold no turn lock so its worker can drive right away,
        // while respecting other sessions' leases and taking its chat's lease where it starts something.
        let held = match lead && LEAD_ACTS.contains(&w.verb) {
            true => {
                let other_lease = holder::active_lease(data, &d.udid).filter(|c| c != &chat);
                let other_drive = holder::holder(&d.udid).filter(|h| h != me);
                match (w.verb, other_lease.or(other_drive)) {
                    (_, Some(other)) => Some(other),
                    ("boot" | "install" | "launch", None) => {
                        let taken = holder::take_lease(data, &chat, &d.udid);
                        took = taken.is_ok();
                        holder::busy(&chat, me);
                        taken.err()
                    }
                    _ => None,
                }
            }
            false => match holder::take(data, me, &chat, &d.udid) {
                Ok(new) => {
                    took = new;
                    None
                }
                Err(other) => Some(other),
            },
        };
        if let Some(other) = held {
            let who = place::who(data, &rows_now, me, &chat, &other);
            if w.verb == "shutdown" {
                return Err(format!(
                    "Not sent: {} is in use by {who}; that session can shut it down.",
                    d.name
                ));
            }
            let free = pick::other_free(data, me, &chat, &d, &all)
                .unwrap_or("No other is free: wait for that session, or ask the owner.".into());
            return Err(format!("Not sent: {} is in use by {who}. {free}", d.name));
        }
        // One Brigadier didn't start is the owner's: let go of, never shut down.
        if w.verb == "shutdown"
            && (d.booted || d.booting)
            && !records::all_booted(data).contains(&d.udid)
        {
            return Ok(place::leave_running(data, &chat, me, &d));
        }
    }
    let busy = holder::one_at_a_time(&d.udid);
    let _one = acts(w.verb).then(|| lock(&busy));
    if acts(w.verb) {
        asks::ask(data, me, &d.udid, &d.name, here)
            .map_err(|v| refused(&v))
            .inspect_err(|_| undo())?;
        // The owner had it meanwhile: what the agent last read may not be the screen now.
        if super::live::wait_for_owner(&d.udid).inspect_err(|_| undo())? {
            screen::drop_kept(me, &d.udid);
            if INPUTS.contains(&w.verb) {
                undo();
                return Err("Not sent: the owner had this device while this call waited, so the screen may have changed. Snapshot again, then send it again.".into());
            }
        }
    }
    if !here() {
        undo();
        return Err("Stopped.".into());
    }
    // A snapshot starts the reader; logs and screenshots don't. Not on another chat's device,
    // whose reader is that chat's.
    if matches!(w.verb, "snapshot" | "wait")
        && (leased || holder::chat_lease(data, &d.udid).is_none())
    {
        holder::read(me, &d.udid);
    }
    if w.verb == "boot" {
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
            records::booted(data, &d.udid);
        }
        // Only one coming up shows the boot screen, not one already on.
        let _booting = (!d.booted).then(|| super::create::Booting::start(&d.udid));
        let shown = place::on_boot(data, &chat, &d.udid);
        let up = match d.android() {
            true if !d.booted => emulator::boot(data, &d.udid).map(drop),
            true => Ok(()),
            false => simctl::up(data, &d.udid, mine),
        };
        if let Err(e) = up {
            // One still coming up past the time limit stays Brigadier's to shut down.
            if mine && !e.timed_out {
                records::unbooted(data, &d.udid);
            }
            if shown {
                place::off_boot(data, &chat, &d.udid);
            }
            undo();
            forget();
            return Err(e.into());
        }
        // The chat's, so its archive or delete stops what its workers used.
        records::used(data, &chat, &d.udid);
        if !d.android() {
            let settled = simctl::settle(&d.udid);
            super::control::enroll(data, &d);
            settled?;
        }
        owed(data);
        forget();
        let next = place::after_boot(data, lead, me, &d.udid, &rows_now);
        // Picked, not named: the user may have meant another.
        let picked = match w.get("--device") {
            None => {
                " Picked for you: if the user named a device, boot it by --device \"<name>\" (brigadier sim list)."
            }
            Some(_) => "",
        };
        return Ok(format!(
            "Done: {} is booted and settled ({} s).{picked} {next}",
            label(&d),
            at.elapsed().as_secs()
        ));
    }
    // One still starting is up enough to stop.
    if w.verb == "shutdown" && d.booting {
        match d.android() {
            true => emulator::end_starting(&d.udid)?,
            false => simctl::shutdown(&d.udid)?,
        }
        forget();
        records::unbooted(data, &d.udid);
        holder::put_down(me, &d.udid);
        return Ok(format!("Done: {} is shut down.", d.name));
    }
    if d.android() {
        droid::verify(&d).inspect_err(|_| undo())?;
    }
    // Taking hold of a device to drive it brings it in sight (a boot already did), once nothing
    // refused the call.
    if took && w.verb != "shutdown" {
        holder::follow(data, &chat, &d.udid);
    }
    let done = match steps {
        Some(steps) => batch::run(data, here, me, &d, &steps),
        None => on_device(data, here, me, &d, w),
    };
    // It went down, or was shut down: the next call lists afresh.
    if w.verb == "shutdown" || done.as_ref().is_err_and(|e| e.contains("booted")) {
        forget();
    }
    match (&done, w.verb) {
        (Err(_), "shutdown") => {}
        (Err(_), _) => undo(),
        (Ok(_), "shutdown") => records::unbooted(data, &d.udid),
        // The chat's, so its archive or delete stops what its workers used; not a read's.
        (Ok(_), v) if acts(v) => records::used(data, &chat, &d.udid),
        _ => {}
    }
    done
}

/// The device is held and approved for the whole call, including every step of a run.
fn on_device(
    data: &Path,
    here: &dyn Fn() -> bool,
    me: &str,
    d: &Device,
    w: &Words,
) -> Result<String, String> {
    // The owner has it: the last read may not be the screen once they give it back.
    if super::live::taken(&d.udid) {
        screen::drop_kept(me, &d.udid);
    }
    super::live::wait_for_owner(&d.udid)?;
    if !here() {
        return Err("Not sent: stopped.".into());
    }
    if w.verb == "permission" {
        return super::tools::permission(d, &w.rest);
    }
    if w.verb == "record" {
        return act::record(data, me, d, w);
    }
    if manage::VERBS.contains(&w.verb) || w.verb == "set" && w.rest.is_empty() {
        return manage::run(data, here, me, d, w);
    }
    if w.verb == "fill" {
        return act::secrets::fill(data, here, me, d, w);
    }
    if d.android() {
        return droid::verb(data, here, me, d, w);
    }
    simctl::settle(&d.udid)?;
    let u = d.udid.as_str();
    let arg = |i: usize, what: &str| {
        w.rest
            .get(i)
            .copied()
            .ok_or(format!("Not sent: give {what}: brigadier sim --help."))
    };
    match w.verb {
        "shutdown" => {
            simctl::shutdown(u)?;
            holder::put_down(me, u);
            screen::forget(me, Some(u));
            Ok(format!("Done: {} is shut down.", d.name))
        }
        "install" => {
            let app = arg(0, "the built .app's path")?;
            match records::install(data, me, d, app)? {
                Some(id) => Ok(format!(
                    "Done: installed {id} on {}; brigadier sim launch {id} next.",
                    d.name
                )),
                _ => Ok(format!(
                    "Sent: simctl installed {app}, but its bundle id couldn't be read back."
                )),
            }
        }
        "launch" => {
            let id = records::launch_id(data, here, me, d, arg(0, "the bundle id or .app path")?)?;
            let bundle = id.as_ref();
            let rest: Vec<String> = w.rest[1..].iter().map(|s| s.to_string()).collect();
            let name = (simctl::app_key(u, bundle, "CFBundleDisplayName"))
                .or_else(|| simctl::app_key(u, bundle, "CFBundleName"));
            let armed = screen::arm(data, here, d).slow();
            if let std::borrow::Cow::Owned(id) = &id {
                records::installed_launch_ready(here, d, id)?;
            }
            let pid = simctl::launch(u, bundle, &rest)?;
            super::tail::launched(data, d, bundle);
            // Its own screen, not the one it came up over.
            let front =
                |s: &Screen| !s.items.is_empty() && name.as_ref().is_none_or(|n| &s.app == n);
            let most = Duration::from_secs(10);
            let s = screen::settled(data, here, me, d, most, armed, Some(&front))?;
            let shown = if w.batch {
                String::new()
            } else {
                screen::shown(&d.name, &s)
            };
            let owner = screen::OWNER;
            Ok(match s.settled && front(&s) {
                _ if s.owner => format!("Sent: launched {bundle} (pid {pid}), {owner}.\n{shown}"),
                true => format!("Done: launched {bundle} (pid {pid}).\n{shown}"),
                false => format!(
                    "Sent: launched {bundle} (pid {pid}), but its screen isn't up yet: snapshot again.\n{shown}"
                ),
            })
        }
        "open" => {
            let url = arg(0, "a URL")?;
            let before = screen::before(data, here, me, d, w.batch).ok();
            simctl::approve_url(u, url, w.get("--app"))?;
            let armed = screen::arm(data, here, d).slow();
            simctl::run(&["openurl", u, url], 30)?;
            act::after(
                data,
                here,
                me,
                d,
                before,
                w,
                &format!("opened {url}"),
                None,
                armed,
            )
        }
        "snapshot" => screen::snapshot(
            &d.name,
            &screen::read(data, here, me, d)?,
            w.get("--interactive").is_some(),
            w.get("--query"),
            w.get("--ids").is_some(),
        ),
        "tap" | "swipe" | "pinch" | "twist" | "type" | "key" | "alert" => {
            act::act(data, here, me, d, w)
        }
        "set" => super::control::set(data, here, d, &w.rest),
        "screenshot" => {
            let file = act::screenshot_file(data, me)?;
            simctl::run(&["io", u, "screenshot", &file], 30)?;
            Ok(act::saved(&file))
        }
        "logs" => act::logs(u, w),
        // A bad place is refused before a replaying route stops (simctl::location stops it).
        "location" => match arg(0, "lat,lon or clear")? {
            at if at == "clear" || super::control::place(at).is_some() => simctl::location(u, at),
            at => Err(format!(
                "Not sent: {at} isn't lat,lon (each a number on Earth) or clear."
            )),
        },
        "push" => {
            let (bundle, file) = (
                arg(0, "the app's bundle id")?,
                arg(1, "a .json payload file")?,
            );
            simctl::run(&["push", u, bundle, file], 30)?;
            Ok(format!("Sent: the push to {bundle}; snapshot to see it."))
        }
        "appearance" => {
            let mode = arg(0, "light or dark")?;
            simctl::run(&["ui", u, "appearance", mode], 30)?;
            match simctl::run(&["ui", u, "appearance"], 30)?.trim() == mode {
                true => Ok(format!("Done: the appearance is {mode}.")),
                false => Ok(format!(
                    "Sent: asked for {mode}, and it doesn't read so yet."
                )),
            }
        }
        v => Err(format!("No verb `{v}`.")),
    }
}

/// A card's words as plain text: its waiting words are no failure, a refusal is.
fn refused(v: &Value) -> String {
    v["text"]
        .as_str()
        .or(v["error"].as_str())
        .unwrap_or("Not sent.")
        .into()
}

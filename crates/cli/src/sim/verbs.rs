//! Each `brigadier sim` verb. An action says `Done:` only once its asked effect was read back:
//! the ref's element changed state, the typed text is in the field, or `--expect`'s words appeared;
//! else `Sent:` with what changed. A refusal before any input is `Not sent:`. A device is an iOS
//! Simulator or an Android emulator (droid.rs); both read and act through screen.rs and act.rs.

use super::screen::{self, Screen};
use super::simctl::{self, Device};
use super::{act, asks, droid, emulator, helper, holder, lock, records};
use crate::agent::{cap, refuse};
use crate::relay::guides;
mod boot;
mod known;
mod list;
mod manage;
mod pick;
mod place;
mod stop;
use known::known;
pub(super) use known::{cached, devices, forget};
use list::list;
use serde_json::{Value, json};
use std::path::Path;
use std::time::Duration;
pub(super) use stop::{owed, stop};

#[path = "run.rs"]
mod batch;

/// Flags that take a value.
const VALUED: &str = "--device --expect --last --app --grep --ms --for --query --edge --at --in --corner --model --os --name --credential --field";
/// Verbs that change the device: they hold it, and at Ask they ask once a turn.
const ACTS: &str = "boot shutdown install launch open tap double-tap swipe pinch twist type key set location push appearance record run alert fill permission uninstall terminate status-bar clipboard add-media delete erase";
/// What a lead runs on a device with at most a soft hold: its workers drive right after.
const LEAD_ACTS: &str = "boot shutdown install uninstall launch terminate";
/// The verbs that send input to the screen the agent last read.
const INPUTS: &str = "tap double-tap swipe pinch twist type key button alert run fill";
/// The verbs that only read, list, create or let go.
const SEES: &str = "list credentials create snapshot screenshot logs show hide release apps wait";

fn acts(verb: &str) -> bool {
    ACTS.split(' ').any(|a| a == verb)
}

fn sees(verb: &str) -> bool {
    SEES.split(' ').any(|a| a == verb)
}

/// A verb there isn't, or none: the ones there are.
pub(super) fn unknown(verb: &str) -> String {
    let why = format!("There's no `{verb}`. ");
    let why = if verb.is_empty() { "" } else { &why };
    let all = format!("{ACTS} {SEES}").replace(' ', ", ");
    format!("{why}`brigadier sim` takes {all}; `brigadier sim <verb> --help` shows one.")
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
            // Text to type or put on the clipboard is the text, flag-shaped or not: only its verb's own flags are flags.
            v if (w.verb == "type" || w.verb == "clipboard" && w.rest.first() == Some(&"set"))
                && !matches!(v, "--json" | "--device" | "--expect") =>
            {
                w.rest.push(v)
            }
            "--json" => w.json = true,
            f @ ("--interactive" | "--ids" | "--choices") => w.flag.push((f, "")),
            // After `--`, all is the app's own arguments.
            "--" => w.rest.extend(&mut it),
            f if VALUED.split(' ').any(|v| v == f) => {
                let v = it.next().ok_or(format!("{f} takes a value."))?;
                w.flag.push((f, v));
            }
            f if f.starts_with("--") && f != "--errors" => {
                let why = format!("Not sent: there's no flag {f}.");
                return Err(super::wrong(&why, w.verb));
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
        return refuse(&unknown(w.verb));
    }
    if let Some(line) = line.filter(|_| !place::LEADS.contains(&w.verb)) {
        return refuse(line);
    }
    let done = verb(data, me, &w, rows, here, lead).map(|text| match helper::unchecked() {
        Some(note) if acts(w.verb) || w.verb == "snapshot" => format!("{text}\n{note}"),
        _ => text,
    });
    match done {
        Ok(text) if w.json => json!({"ok": true, "result": cap(&text)}),
        Ok(text) => guides::append(data, me, "sim", json!({"ok": true, "text": cap(&text)})),
        Err(e) => refuse(&act::plain(e)),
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
    let refuse = |other: String| {
        let who = place::who(data, &rows_now, me, &chat, &other);
        let next = match w.verb {
            "shutdown" => "; that session can shut it down.".into(),
            _ => format!(
                "; an agent can't take it from them. {}",
                pick::other_free(data, me, &chat, &d, &all)
            ),
        };
        Err(format!("Not sent: {} is in use by {who}{next}", d.name))
    };
    // Who has it is asked before waiting on the device, so another's call is refused at once.
    let other = || holder::other(data, me, &chat, &d.udid);
    if let Some(other) = acts(w.verb).then(other).flatten() {
        return refuse(other);
    }
    let busy = holder::one_at_a_time(&d.udid);
    let _one = acts(w.verb).then(|| lock(&busy));
    super::warm::touch(&d.udid);
    let had = holder::holder(&d.udid).as_deref() == Some(me);
    let leased = holder::chat_lease(data, &d.udid).as_deref() == Some(chat.as_str());
    let was = holder::works(&chat, me);
    let undo = || {
        if acts(w.verb) {
            holder::undo(me, &chat, &d.udid, had, leased, was)
        }
    };
    let mut took = false;
    if acts(w.verb) {
        // A lead's boot, install or launch holds softly till its turn ends, so its workers can take
        // the device over at once; its other lifecycle and app verbs hold nothing.
        let lead_acts = lead && LEAD_ACTS.split(' ').any(|a| a == w.verb);
        let held = match (lead_acts, w.verb) {
            (true, "boot" | "install" | "launch") | (false, _) => {
                holder::take(data, me, &chat, &d.udid, lead_acts)
                    .map(|new| took = new)
                    .err()
            }
            (true, _) => other(),
        };
        if let Some(other) = held {
            return refuse(other);
        }
        // One Brigadier didn't start, on this boot, is the owner's: let go of, never shut down.
        if w.verb == "shutdown" && (d.booted || d.booting) && !records::ours(data, &d) {
            return Ok(place::leave_running(data, &chat, me, &d));
        }
    }
    if acts(w.verb) {
        asks::ask(data, me, &d.udid, &d.name, here)
            .map_err(|v| refused(&v))
            .inspect_err(|_| undo())?;
        // The owner had it meanwhile: what the agent last read may not be the screen now.
        if super::live::wait_for_owner(&d.udid).inspect_err(|_| undo())? {
            screen::drop_kept(me, &d.udid);
            if INPUTS.split(' ').any(|v| v == w.verb) {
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
        return boot::boot(data, here, me, &chat, lead, w, &d, &rows_now, &undo);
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
        super::views::close(data, &d.udid);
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
    if done.is_ok() && w.verb == "set" {
        super::control::route_by(&chat, &d.udid, &w.rest);
    }
    match (&done, w.verb) {
        (Err(_), "shutdown") => {}
        (Err(_), _) => undo(),
        (Ok(_), "shutdown") => {
            records::unbooted(data, &d.udid);
            super::views::close(data, &d.udid);
        }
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
    if !w.batch && act::wakes(w) {
        act::wake(data, here, d)?;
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
    simctl::settle(here, &d.udid)?;
    let u = d.udid.as_str();
    let arg = |i: usize, what: &str| {
        w.rest
            .get(i)
            .copied()
            .ok_or_else(|| super::wrong(&format!("Not sent: give {what}."), w.verb))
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
            let s = screen::settled(data, here, me, d, most, armed, Some(&front));
            if let Some(sent) = s.blind(&format!("launched {bundle} (pid {pid})")) {
                return Ok(sent);
            }
            let shown = match w.batch {
                true => String::new(),
                false => screen::shown(&d.name, &s),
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
            let before = screen::before_any(data, here, me, d, w.batch);
            simctl::approve_url(u, url, w.get("--app"))?;
            let armed = screen::arm(data, here, d).slow();
            act::open_url(data, here, d, url)?;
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
        "tap" | "double-tap" | "swipe" | "pinch" | "twist" | "type" | "key" | "alert" => {
            act::act(data, here, me, d, w)
        }
        "set" => super::control::set(data, here, d, &w.rest),
        "screenshot" => {
            let file = act::screenshot_file(data, me)?;
            simctl::run(&["io", u, "screenshot", &file], 30)?;
            brigadier_core::images::fit(Path::new(&file));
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

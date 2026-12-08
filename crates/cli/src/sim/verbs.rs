//! Each `brigadier sim` verb. An action says `Done:` only once its asked effect was read back:
//! the ref's element changed state, the typed text is in the field, or `--expect`'s words appeared;
//! else `Sent:` with what changed. A refusal before any input is `Not sent:`. A device is an iOS
//! Simulator or an Android emulator (droid.rs); both read and act through screen.rs and act.rs.

use super::screen::{self, Screen};
use super::simctl::{self, Device};
use super::{act, android, asks, droid, emulator, helper, holder, lock, owners, records};
use crate::agent::refuse;
mod known;
mod list;
mod place;
use known::known;
pub(super) use known::{devices, forget};
use list::list;
use serde_json::{Value, json};
use std::path::Path;
use std::time::Duration;

#[path = "run.rs"]
mod batch;

/// Flags that take a value.
const VALUED: [&str; 12] = [
    "--device", "--expect", "--last", "--app", "--grep", "--ms", "--for", "--query", "--edge",
    "--at", "--in", "--corner",
];
/// Verbs that change the device: they hold it, and at Ask they ask once a turn.
const ACTS: &str = "boot shutdown install launch open tap swipe pinch twist type key set location push appearance button run alert permission";

fn acts(verb: &str) -> bool {
    ACTS.split(' ').any(|a| a == verb)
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
            f @ ("--interactive" | "--ids") => w.flag.push((f, "")),
            // After `--`, all is the app's own arguments.
            "--" => w.rest.extend(&mut it),
            f if VALUED.contains(&f) => {
                let v = it.next().ok_or(format!("{f} takes a value."))?;
                w.flag.push((f, v));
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
    lead: Option<&str>,
) -> Value {
    let w = match words(args) {
        Ok(w) => w,
        Err(e) => return refuse(&e),
    };
    if let Some(job) = lead.filter(|_| !place::LEADS.contains(&w.verb)) {
        return refuse(&place::lead_refusal(job));
    }
    let done =
        verb(data, me, &w, rows, here, lead.is_some()).map(|text| match helper::unchecked() {
            Some(note) if acts(w.verb) || w.verb == "snapshot" => format!("{text}\n{note}"),
            _ => text,
        });
    match done {
        Ok(text) if w.json => json!({"ok": true, "result": crate::agent::cap(&text)}),
        Ok(text) => json!({"ok": true, "text": crate::agent::cap(&text)}),
        Err(e) => refuse(&e),
    }
}

/// The device a verb is for: `--device`'s name or UDID, else the one `me` holds, else the one
/// booted device no other session holds.
fn device(me: &str, w: &Words, all: &[Device]) -> Result<Device, String> {
    if simctl::NO_IOS && w.verb == "boot" && w.rest.first() == Some(&"ios") {
        return Err(simctl::INTEL.into());
    }
    if let Some(d) = w.get("--device") {
        let found = (all.iter())
            .find(|x| x.udid.eq_ignore_ascii_case(d))
            .or_else(|| {
                let named = all.iter().filter(|x| x.name.eq_ignore_ascii_case(d));
                named.clone().find(|x| x.booted).or(named.clone().next())
            });
        return found
            .cloned()
            .ok_or(format!("No simulator {d}: brigadier sim list."));
    }
    let mine = all
        .iter()
        .find(|x| holder::holder(&x.udid).as_deref() == Some(me));
    let mut free: Vec<&Device> = (all.iter())
        .filter(|x| x.booted && holder::holder(&x.udid).is_none_or(|h| h == me))
        .collect();
    // Seeing one (show, hide, a screenshot, logs) needs no hold, so another's will do; a shutdown's is refused naming it.
    if free.is_empty() && (!acts(w.verb) || w.verb == "shutdown") {
        free = all.iter().filter(|x| x.booted).collect();
    }
    // `boot android` or `boot ios`; else an iPhone, else an emulator: one that's down first.
    let kind = w.rest.first().copied().unwrap_or("");
    let fits = |x: &&Device| match kind {
        "android" => x.android(),
        "ios" => !x.android() && x.name.starts_with("iPhone"),
        _ => x.android() || x.name.starts_with("iPhone"),
    };
    // One held that isn't the platform named isn't the one asked for.
    let mine = mine.filter(|m| w.verb != "boot" || kind.is_empty() || fits(m));
    if let (None, "boot") = (mine, w.verb) {
        let down = (all.iter())
            .filter(fits)
            .find(|x| !x.booted && holder::holder(&x.udid).is_none());
        return (down.or(free.iter().copied().find(fits))).cloned().ok_or(format!(
            "No free {} to boot: name one with --device (brigadier sim list), or install one in Settings › Simulators.",
            match kind {
                "android" => "Android emulator",
                "ios" => "iPhone simulator",
                _ => "simulator or emulator",
            }
        ));
    }
    match (mine, free.as_slice()) {
        (Some(d), _) => Ok(d.clone()),
        (None, [d]) => Ok((*d).clone()),
        (None, []) => Err("No device of yours is booted: brigadier sim boot.".into()),
        (None, _) => Err(format!(
            "More than one device is booted: name one with --device ({}).",
            free.iter()
                .map(|d| format!("\"{}\"", d.name))
                .collect::<Vec<_>>()
                .join(", ")
        )),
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
    // Only this project's devices and those no project has (owner, 2026-12-06).
    let project = brigadier_core::load(data, me)
        .ok()
        .and_then(|s| s.project)
        .unwrap_or_default();
    // The list as it was in the last 10 s, read afresh when it can't name the device or the verb
    // changes it.
    let named =
        |x: &Device, n: &str| x.udid.eq_ignore_ascii_case(n) || x.name.eq_ignore_ascii_case(n);
    let mut listed = match ["list", "boot", "shutdown"].contains(&w.verb) {
        true => devices()?,
        false => known()?,
    };
    // Unnamed, the device is the one `me` holds, else the one booted: a device booted since the
    // list was read would make that two, so only one held lets the list stand.
    let miss = match w.get("--device") {
        Some(n) => !listed.iter().any(|x| named(x, n) && x.booted),
        None => {
            !(listed.iter()).any(|x| x.booted && holder::holder(&x.udid).as_deref() == Some(me))
        }
    };
    if miss && w.verb != "list" {
        listed = devices()?;
    }
    let (all, others) = owners::visible(data, &project, listed);
    if w.verb == "list" {
        return Ok(list(me, &all, rows));
    }
    if let Some(name) = w.get("--device") {
        let is = |x: &Device| named(x, name);
        if !all.iter().any(is)
            && let Some((d, p)) = others.iter().find(|(x, _)| is(x))
        {
            return Err(owners::refusal(data, p, &d.name));
        }
    }
    let sees = ["snapshot", "screenshot", "logs", "show", "hide"];
    if !acts(w.verb) && !sees.contains(&w.verb) {
        return Err(format!("No verb `{}`: brigadier sim --help.", w.verb));
    }
    let d = device(me, w, &all)?;
    let busy = holder::one_at_a_time(&d.udid);
    let _one = acts(w.verb).then(|| lock(&busy));
    owners::check(data, &project, &d.udid)?;
    if ["show", "hide"].contains(&w.verb) {
        return place::run(data, me, &project, &d, w, rows);
    }
    if acts(w.verb) {
        // A lead's boot and shutdown hold nothing, so its worker's first tap finds the device free.
        let held = match lead && ["boot", "shutdown"].contains(&w.verb) {
            true => holder::holder(&d.udid).filter(|h| h != me && w.verb == "shutdown"),
            false => holder::take(me, &d.udid).err(),
        };
        if let Some(other) = held {
            let title = place::title(&rows(), &other);
            if w.verb == "shutdown" {
                return Err(format!(
                    "Not sent: {} is held by the session \"{title}\" till its turn ends; it can shut it down itself.",
                    d.name
                ));
            }
            return Err(format!(
                "Not sent: the {} simulator is in use by the session \"{title}\". Boot another with brigadier sim boot --device \"<name>\" (brigadier sim list).",
                d.name
            ));
        }
        asks::ask(data, me, &d.udid, &d.name, here).map_err(|v| refused(&v))?;
        super::live::wait_for_owner(&d.udid)?;
    }
    if !here() {
        return Err("Stopped.".into());
    }
    records::used(data, me, &d.udid);
    // A snapshot starts the reader; logs and screenshots don't.
    if w.verb == "snapshot" {
        holder::read(me, &d.udid);
    }
    if w.verb == "boot" || d.booted {
        owners::claim(data, &project, &d.udid)?;
    }
    if w.verb == "boot" {
        let at = std::time::Instant::now();
        // The owner's boot may have finished while this call waited for the device.
        let d = devices()?
            .into_iter()
            .find(|each| each.udid == d.udid)
            .ok_or("The device is no longer available.")?;
        if !d.booted {
            records::booted(data, &d.udid);
        }
        let _booting = super::create::Booting::start(&d.udid);
        match d.android() {
            true if !d.booted => drop(emulator::boot(data, &d.udid)?),
            true => {}
            false => simctl::boot(&d.udid)?,
        }
        owed(data);
        forget();
        let next = place::after_boot(lead, me, &d.udid, &rows());
        return Ok(format!(
            "Done: {} is booted and settled ({} s). {next}",
            label(&d),
            at.elapsed().as_secs()
        ));
    }
    if !d.booted {
        return Err(format!(
            "Not sent: {} isn't booted: brigadier sim boot --device \"{}\".",
            d.name, d.name
        ));
    }
    if d.android() {
        droid::verify(&d)?;
    }
    let done = match steps {
        Some(steps) => batch::run(data, here, me, &d, &steps),
        None => on_device(data, here, me, &d, w),
    };
    // It went down, or was shut down: the next call lists afresh.
    if w.verb == "shutdown" || done.as_ref().is_err_and(|e| e.contains("booted")) {
        forget();
    }
    if w.verb == "shutdown" && done.is_ok() {
        records::unbooted(data, &d.udid);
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
        "tap" | "swipe" | "pinch" | "twist" | "type" | "key" | "button" | "alert" => {
            act::act(data, here, me, d, w)
        }
        "set" => super::control::set(data, here, d, &w.rest),
        "screenshot" => {
            let file = act::screenshot_file(data, me)?;
            simctl::run(&["io", u, "screenshot", &file], 30)?;
            Ok(format!("Saved {file}"))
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

/// Takes `app` off `device` if it's up; whether it's gone.
fn uninstall(d: &Device, app: &str) -> bool {
    match (&d.serial, d.booted) {
        (Some(s), true) => android::uninstall(s, app),
        (None, true) => simctl::run(&["uninstall", &d.udid, app], 60).is_ok(),
        _ => false,
    }
}

/// Each of `names` this feature booted shuts down and leaves its record; one that didn't stays in it.
/// `unused`: one a session uses meanwhile stays, checked under its lock so no action starts between.
pub(super) fn stop(data: &Path, names: Vec<String>, unused: bool) -> Result<(), String> {
    if names.is_empty() {
        return Ok(());
    }
    let all = devices().unwrap_or_default();
    let mut failed = Ok(());
    for name in names {
        let busy = holder::one_at_a_time(&name);
        let _one = lock(&busy);
        if unused && records::in_use(data, &name) {
            continue;
        }
        let stopped = match all.iter().find(|d| d.udid == name && d.booted) {
            Some(d) if d.android() => emulator::shutdown(d.serial.as_deref().unwrap_or("")),
            Some(d) => simctl::shutdown(&d.udid),
            None => Ok(()),
        };
        match stopped {
            Ok(()) => records::unbooted(data, &name),
            Err(e) => failed = failed.and(Err(e)),
        }
    }
    failed
}

/// The apps deleted sessions left, off every device that's up.
pub(super) fn owed(data: &Path) {
    if !records::owes(data) {
        return;
    }
    let all = devices().unwrap_or_default();
    records::settle_owed(data, &|device, app| {
        (all.iter()).any(|d| d.udid == device && uninstall(d, app))
    });
}

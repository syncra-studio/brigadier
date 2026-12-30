//! Setup and suggestion cards: an agent's `brigadier offer`, the user's press on one, and what a
//! restart picks up. The catalog is `brigadier_core::offer`; a card's steps are `setup`'s, or one
//! `add`; `go` runs them and `log` keeps them in the chat.

mod add;
mod go;
mod guide;
mod log;
mod press;
mod reason;
mod setup;
mod signs;

use crate::agent::form::taught;
use crate::agent::refuse;
use crate::routing::asked;
use brigadier_core::offer::{self, Feature, Field, find};
use brigadier_core::{self as core, archive};
use go::{At, Job};
pub(crate) use guide::{features, help};
use log::Card;
pub use press::{app, started};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::path::Path;
use std::time::{Duration, Instant};

/// A lead's `brigadier browser` verbs that drive a page rather than look at it [D22].
const DRIVES: [&str; 9] = [
    "click", "type", "select", "press", "hover", "drag", "upload", "run", "eval",
];

/// An agent's `brigadier browser|sim …`.
pub fn run(
    data: &Path,
    me: &str,
    args: &[String],
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
) -> Value {
    if args[0] != "browser" {
        return crate::sim::agent(data, me, args, rows, here);
    }
    // Driving a page goes to a worker; a look stays the lead's, no card [D22, archived-bench D95].
    let page = ("Driving a page", &["browser", "computer"][..]);
    // Its own on a tab the user handed back, or one it opened on a local address.
    let drives = |v: &str| DRIVES.contains(&v) && !crate::browser::drivable(me, args);
    match asked::lead(data, me, page, args, &drives) {
        Ok(args) => crate::browser::agent(data, me, &args, here),
        Err(no) => no,
    }
}

/// Its fields with the values given, checked: only its own, and a choice only one it has.
fn fill(
    f: &Feature,
    given: &Map<String, Value>,
    mut now: Map<String, Value>,
) -> Result<Map<String, Value>, String> {
    let keys = || {
        f.fields
            .iter()
            .map(|x| x.key)
            .collect::<Vec<_>>()
            .join(", ")
    };
    for (key, value) in given {
        let Some(field) = f.fields.iter().find(|x| x.key == key) else {
            return Err(match f.fields.is_empty() {
                true => format!("{} takes no fields.", f.id),
                false => format!("`{key}` isn't one of {}'s fields: {}.", f.id, keys()),
            });
        };
        let value = match value {
            Value::String(s) => s.trim().to_string(),
            Value::Number(n) => n.to_string(),
            Value::Array(all) => all
                .iter()
                .map(Value::to_string)
                .collect::<Vec<_>>()
                .join(","),
            _ => return Err(format!("`{key}` must be text.")),
        };
        if field.kind == "choice" && !field.options.iter().any(|o| o.0 == value) {
            let all: Vec<&str> = field.options.iter().map(|o| o.0).collect();
            return Err(format!("`{key}` is one of {}.", all.join(", ")));
        }
        now.insert(key.clone(), value.into());
    }
    Ok(now)
}

/// The first thing its details still lack, in words.
fn lacks(f: &Feature, values: &Map<String, Value>) -> Option<String> {
    let empty = |x: &&Field| {
        !x.optional
            && x.asked(values)
            && values
                .get(x.key)
                .and_then(Value::as_str)
                .unwrap_or("")
                .is_empty()
    };
    if let Some(x) = f.fields.iter().find(empty) {
        return Some(format!("{} is still empty.", x.label));
    }
    let schedule = (f.id == "schedule").then(|| crate::schedules::card::check(values));
    schedule.and_then(Result::err).map(|e| e.to_string())
}

fn starts(f: &Feature) -> Map<String, Value> {
    f.fields
        .iter()
        .map(|x| (x.key.into(), x.value.into()))
        .collect()
}

/// The steps still missing, each looked at until it's known, for at most eight seconds.
fn missing(job: &Job) -> Vec<&'static (&'static str, &'static str)> {
    let until = Instant::now() + Duration::from_secs(8);
    let left = |step: &&(&str, &str)| {
        setup::applies(step.0, &job.target)
            && loop {
                match setup::check(job, step.0, false) {
                    At::Done => break false,
                    At::Unsure if Instant::now() < until => {
                        std::thread::sleep(Duration::from_millis(400))
                    }
                    _ => break true,
                }
            }
    };
    job.feature.steps.iter().filter(left).collect()
}

/// What a card is about, checked: the target it runs on, and its name in the title.
fn aim(data: &Path, f: &Feature, target: &str) -> Result<(String, String), String> {
    if f.target.is_empty() {
        return match target.is_empty() {
            true => Ok(Default::default()),
            false => Err(format!(
                "`brigadier offer {}` takes nothing after it.",
                f.id
            )),
        };
    }
    if target.is_empty() {
        return Err(format!(
            "Say which: `brigadier offer {} {} --why \"…\"`.",
            f.id, f.target
        ));
    }
    let name = |v: &Value| v.as_str().unwrap_or(target).to_string();
    match f.id {
        "sim" => match target {
            "ios" => Ok((target.into(), "iPhone simulators".into())),
            "android" => Ok((target.into(), "Android emulators".into())),
            _ => Err("Say ios or android.".into()),
        },
        "mcp" => {
            let item = setup::server(data, target).ok_or_else(|| {
                format!("There's no server named {target}. `brigadier mcp list` shows them; one from the catalog is `brigadier offer extension {target}`.")
            })?;
            let label = crate::plugins::label(&item);
            if item["sign_in"] == "cli" {
                let app = setup::entry(data, &label).filter(|e| e["app"].is_object());
                return Err(match app {
                    Some(e) => format!("{label} signs in through an app of the user's own: `brigadier offer extension {}` asks them to set it up.", name(&e["id"])),
                    None => crate::signin::ONLY_AGENTS.into(),
                });
            }
            Ok((name(&item["key"]), label))
        }
        "extension" => {
            let e = setup::entry(data, target)
                .ok_or_else(|| format!("Brigadier's catalog has no {target}."))?;
            Ok((name(&e["id"]), name(&e["name"])))
        }
        _ if !add::is_page(target) => Err("Give the page's whole address, with https://.".into()),
        _ => {
            let host = target.split("://").nth(1).unwrap_or(target);
            let host = host.split(['/', '?', '#']).next().unwrap_or(host);
            Ok((target.into(), host.trim_start_matches("www.").into()))
        }
    }
}

/// `brigadier offer <feature> [target] --why "…" [--fields '<json>'] [--asked "…"]`.
pub(crate) fn agent(data: &Path, me: &str, args: &[String]) -> Value {
    offered(data, me, args).unwrap_or_else(|why| refuse(&why))
}

fn offered(data: &Path, me: &str, args: &[String]) -> Result<Value, String> {
    let (mut words, mut why, mut fields, mut quote) = (vec![], "", "{}", "");
    let mut each = args[1..].iter();
    while let Some(a) = each.next() {
        let into = match a.as_str() {
            "--why" => &mut why,
            "--fields" => &mut fields,
            "--asked" => &mut quote,
            "--json" => continue,
            a if a.starts_with("--") => {
                let why = format!("`brigadier offer` doesn't take `{a}`.");
                return Err(taught(&why, guide::help(), args));
            }
            a => {
                words.push(a);
                continue;
            }
        };
        let why = format!("{a} needs a value.");
        *into = (each.next()).ok_or_else(|| taught(&why, guide::help(), args))?;
    }
    let (id, target) = match words[..] {
        [id] => (id, ""),
        [id, target] => (id, target),
        _ => return Err("Use `brigadier offer <feature> [target] --why \"<one line>\"`. `brigadier help features` lists them.".into()),
    };
    let f = find(id)
        .filter(|f| !off(data, f.id))
        .ok_or_else(|| format!("There's no feature {id}. `brigadier help features` lists them."))?;
    let say = |text: &str| Ok(json!({"ok": true, "text": text}));
    if let Some(why) = (f.cannot)(target) {
        return Err(format!("{why} Do without it."));
    }
    let (target, name) = aim(data, f, target)?;
    if f.id == "browser-import" && elsewhere(data) {
        return Err("Agents don't use Brigadier's browser here, so sign-ins there help nothing yet. If the task needs a page read, clicked or checked, `brigadier offer browser` first.".into());
    }
    // A worker has no chat of its own with the user: what its task needs shows in its lead's.
    let chat = crate::workers::place(data, me).0;
    if chat != me && !f.setup {
        return Err("Only a lead suggests things to the user. Go on with your task.".into());
    }
    let card = Card::new(
        data,
        &chat,
        &format!("offer-{}", brigadier_frames::system::uuid()),
    );
    let spec = core::load(data, &chat).map_err(|e| e.to_string())?;
    let mut values = starts(f);
    if f.id == "schedule"
        && let Some(task) = crate::schedules::card::task(data, &chat)
    {
        values.insert("task".into(), task.into());
    }
    let given = serde_json::from_str(fields)
        .map_err(|_| "--fields takes one JSON object, like '{\"name\":\"…\"}'.".to_string())?;
    let values = fill(f, &given, values)?;
    if let Some(x) = f
        .fields
        .iter()
        .find(|x| x.kind == "secret" && given.contains_key(x.key))
    {
        return Err(format!(
            "Never pass {}: the user types it on the card.",
            x.key
        ));
    }
    let job = Job::of(
        &card,
        f,
        &json!({"offer": {"target": target}}),
        values.clone(),
    );
    let steps = missing(&job);
    if f.setup && steps.is_empty() {
        return say("It's ready, use it now.");
    }
    if add::there(&job) {
        return Err("The user has it already. Don't offer it.".into());
    }
    if crate::schedules::unattended(data, &chat) || core::overnight::load(&spec.dir).night() {
        return Err(
            "Nobody is there to answer a card now. Do without it, and say so in your report."
                .into(),
        );
    }
    let why = core::draw::line(why, 200);
    if why.is_empty() {
        return Err("Say in one line why it helps now: --why \"…\".".into());
    }
    let fold = core::fold(&spec.dir, true).map_err(|e| e.to_string())?.fold;
    if standing(&fold.offers, f, &target, &UP).next().is_some() {
        return say(
            "That card is already up in the chat. Go on with other work; what the user chooses comes to you as a message.",
        );
    }
    // After a Not now, only the user's own words since bring it back.
    let no_here = standing(&fold.offers, f, &target, &["declined"])
        .filter_map(|n| n["made"]["said"].as_u64())
        .max();
    if no_here.is_some() || offer::declined(data, f.id) {
        let said = archive::user_said(&spec.dir);
        let since = said.get(no_here.unwrap_or(0) as usize..).unwrap_or(&[]);
        if !archive::quoted(since, quote) {
            return Err("The user said Not now to this. Go on without it and don't offer it again. Only if they ask for it since: add --asked \"<their words>\".".into());
        }
    }
    if !f.setup
        && let Some(lack) = lacks(f, &values)
    {
        return Err(format!("{lack} Give it in --fields: {}.", guide::fields(f)));
    }
    put(
        &card,
        me,
        shown(f, &card.id, &target, &name, &why, &values, &steps),
    )?;
    say(
        "The card is up in the chat. Go on with other work; what the user chooses comes to you as a message.",
    )
}

/// A card the user still has to finish with.
const UP: [&str; 3] = ["open", "running", "failed"];

/// The chat's cards for this feature and target that stand at one of `states`.
fn standing<'a>(
    all: &'a BTreeMap<String, Value>,
    f: &'a Feature,
    target: &'a str,
    states: &'a [&str],
) -> impl Iterator<Item = &'a Value> {
    all.values().filter(move |n| {
        let o = &n["offer"];
        o["feature"] == f.id
            && o["target"].as_str().unwrap_or("") == target
            && o["state"].as_str().is_some_and(|s| states.contains(&s))
    })
}

/// The card with its server's or extension's own logo, and in the words of what it does when that's here
/// already: turns it on or signs in to it, not adds it.
fn here(data: &Path, mut offer: Value) -> Value {
    let target = offer["target"].as_str().unwrap_or("");
    let entry = (offer["feature"] == "extension")
        .then(|| setup::entry(data, target))
        .flatten();
    let item = match offer["feature"].as_str() {
        Some("mcp") => setup::server(data, target),
        _ => (entry.as_ref()).and_then(|e| setup::held(data, &e["installed"])),
    };
    if let Some(it) = entry.as_ref().or(item.as_ref()) {
        offer["mark"] = crate::plugins::mark(data, it);
    }
    let (Some(item), Some(sign_in)) = (item, find("mcp")) else {
        return offer;
    };
    let name = crate::plugins::label(&item);
    let first = &mut offer["steps"][0];
    if first["id"] == "mcp-on" || first["id"] == "install" {
        first["label"] = "Turn it on".into();
        offer["title"] = format!("Turn on {name}").into();
        offer["explain"] =
            "It's here already, only turned off. It's turned on for every chat.".into();
        offer["accept"] = "Turn on".into();
    } else {
        offer["title"] = sign_in.title.replace("{}", &name).into();
        offer["explain"] = sign_in.explain.into();
        offer["accept"] = sign_in.accept.into();
    }
    offer
}

/// Whether feature `id` is a built-in extension that isn't on: agents hear nothing of it.
fn off(data: &Path, id: &str) -> bool {
    !match id {
        "computer" => crate::computer::on(data),
        "sim" => crate::mods::simulators_on(data),
        "mockups" => core::mods::mockups_on(data),
        "dictation" => crate::voice::is_on(data),
        "phone" => data.join("remote/on").exists(),
        _ => true,
    }
}

/// Whether agents browse outside Brigadier's browser.
fn elsewhere(data: &Path) -> bool {
    crate::settings::get(data, "agent_browser") != "brigadier"
}

fn put(card: &Card, by: &str, offer: Value) -> Result<(), String> {
    let offer = here(&card.data, offer);
    // A done card's next step is this one now.
    let fold = core::fold(&card.dir(), true).map_err(|e| e.to_string())?;
    for (id, n) in &fold.fold.offers {
        if n["offer"]["next"]["feature"] == offer["feature"] {
            let done = Card::new(&card.data, &card.chat, id);
            let _ = done.change(|n| {
                n["offer"]["next"] = Value::Null;
                true
            });
        }
    }
    let up = card.change(|n| {
        *n = json!({"offer": offer, "made": {"by": by}});
        true
    });
    up.map(drop).map_err(|e| e.to_string())
}

/// `offer <session> raise <feature> [target] [--accept]`: the user's press on a red step puts up
/// the setup card it lacks, and with `--accept` starts it right away when nothing must be typed.
/// They asked for it, so an earlier Not now doesn't count.
fn raise(data: &Path, chat: &str, id: &str, target: &str, accept: bool) -> Result<Value, String> {
    // Sign-ins help once agents use the browser they're brought into.
    let id = match id {
        "browser-import" if elsewhere(data) => "browser",
        id => id,
    };
    let f = find(id)
        .filter(|f| f.setup)
        .ok_or("There's no such setup.")?;
    if let Some(why) = (f.cannot)(target) {
        return Err(why.into());
    }
    let (target, name) =
        aim(data, f, target).map_err(|_| "Brigadier can't set that up from here.")?;
    let card = Card::new(
        data,
        chat,
        &format!("offer-{}", brigadier_frames::system::uuid()),
    );
    let values = starts(f);
    let steps = missing(&Job::of(
        &card,
        f,
        &json!({"offer": {"target": target}}),
        values.clone(),
    ));
    if steps.is_empty() {
        return Ok(json!({"ok": true, "ready": true}));
    }
    let fold = core::fold(&card.dir(), true)
        .map_err(|e| e.to_string())?
        .fold;
    if let Some(n) = standing(&fold.offers, f, &target, &UP).next() {
        let existing = n["offer"]["id"].as_str().unwrap_or("");
        if accept && n["offer"]["state"] == "open" && !existing.is_empty() {
            let vals = press::kept(f, n);
            if lacks(f, &vals).is_none() {
                let up = Card::new(data, chat, existing);
                press::begin(&up, f, "open", Map::new(), vals).map_err(|e| e.to_string())?;
            }
        }
        return Ok(json!({"ok": true, "id": n["offer"]["id"]}));
    }
    let why = reason::needed(data, chat, f, &target, &name);
    put(
        &card,
        chat,
        shown(f, &card.id, &target, &name, &why, &values, &steps),
    )?;
    if accept && lacks(f, &values).is_none() {
        press::begin(&card, f, "open", Map::new(), values).map_err(|e| e.to_string())?;
    }
    Ok(json!({"ok": true, "id": card.id}))
}

/// A new card as the app shows it.
fn shown(
    f: &Feature,
    id: &str,
    target: &str,
    name: &str,
    why: &str,
    values: &Map<String, Value>,
    steps: &[&(&str, &str)],
) -> Value {
    let some = |s: &str| (!s.is_empty()).then(|| s.to_string());
    let fields: Vec<Value> = (f.fields.iter())
        .map(|x| {
            let options: Vec<Value> = (x.options.iter()).map(|(value, label)| json!({"value": value, "label": label})).collect();
            json!({"key": x.key, "label": x.label, "type": x.kind, "value": values.get(x.key), "hint": some(x.hint), "options": options, "optional": x.optional, "only": (!x.only.1.is_empty()).then(|| json!({"key": x.only.0, "values": x.only.1}))})
        })
        .collect();
    let steps: Vec<Value> = (steps.iter())
        .map(|(id, label)| json!({"id": id, "label": label, "state": "todo"}))
        .collect();
    // Said even with it there now: it may be gone, and be got again, by the time they accept.
    let terms = (f.id == "sim" && target == "android")
        .then_some("Accepts Google's licence: https://developer.android.com/studio/terms");
    json!({
        "id": id,
        "feature": f.id,
        "target": some(target),
        "need": if f.setup { "setup" } else { "suggestion" },
        "title": f.title.replace("{}", name),
        "why": why,
        "explain": f.explain,
        "terms": terms,
        "fields": fields,
        "steps": steps,
        "state": "open",
        "accept": f.accept,
        "keeps": some(f.keeps),
    })
}

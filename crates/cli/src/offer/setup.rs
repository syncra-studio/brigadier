//! What each setup step of the catalog (`brigadier_core::offer::FEATURES`) reads, does and undoes,
//! through the very commands Settings uses.

use super::go::{At, Job, RESTARTED};
use super::signs::{connects, sign_in, signed, signs};
use brigadier_core::{self as core, adapters, host, library};
use serde_json::{Value, json};
use std::io;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// What a sign-in under way says: its page and code, or why it ended.
pub(super) type Live = Arc<Mutex<Value>>;

const XCODE: &str = "https://apps.apple.com/app/xcode/id497799835";

pub(super) fn no(why: impl Into<String>) -> io::Error {
    io::Error::other(why.into())
}

pub(super) fn words(all: &[&str]) -> Vec<String> {
    all.iter().map(|a| a.to_string()).collect()
}

/// A command's answer, its refusal as an error.
pub(super) fn said(reply: io::Result<Value>) -> io::Result<Value> {
    let reply = reply?;
    match reply["ok"] == false {
        true => Err(no(reply["error"].as_str().unwrap_or("It didn't work."))),
        false => Ok(reply),
    }
}

fn mods(data: &Path, id: &str, on: bool) -> io::Result<Value> {
    said(crate::mods::run(
        data,
        &match on {
            true => words(&["mods", "install", id]),
            false => words(&["mods", "set", id, r#"{"on":false}"#]),
        },
    ))
}

fn setting(data: &Path, key: &str, value: &str) -> io::Result<Value> {
    said(crate::settings::run(
        data,
        &words(&["settings", key, value]),
    ))
}

fn yes(is: bool) -> At {
    if is { At::Done } else { At::Todo }
}

pub(super) fn waits(detail: &str, kind: &str, target: &str, label: &str) -> At {
    At::Going(json!({
        "state": "waiting",
        "detail": detail,
        "open": {"kind": kind, "target": target, "label": label},
    }))
}

/// A download's share so far, to 5%: a finer one would only fill the log.
fn loads(done: &Value, size: &Value) -> At {
    let (done, size) = (done.as_f64().unwrap_or(0.0), size.as_f64().unwrap_or(0.0));
    let share = (size > 0.0).then(|| (done / size * 20.0).floor().min(20.0) / 20.0);
    At::Going(json!({"state": "running", "progress": share}))
}

/// The setting a browser step turns to Brigadier's.
fn browse(id: &str) -> &'static str {
    match id {
        "links-on" => "web_links_in",
        "local-on" => "local_links_in",
        _ => "agent_browser",
    }
}

/// Whether step `id` of a card on `target` is one of its own.
pub(super) fn applies(id: &str, target: &str) -> bool {
    match id {
        "xcode" | "ios" => target == "ios",
        "jdk" | "android" => target == "android",
        "accessibility" | "screenRecording" => cfg!(target_os = "macos"),
        _ => true,
    }
}

/// The longest between two looks: an agent's own check of a server starts its CLI.
pub(super) fn pace(id: &str) -> Duration {
    Duration::from_secs(if matches!(id, "mcp" | "extension-sign-in") {
        3
    } else {
        1
    })
}

/// The library's server a card names by its key, its name or the name Settings shows.
pub(super) fn server(data: &Path, target: &str) -> Option<Value> {
    let is = |v: &str| v.eq_ignore_ascii_case(target);
    library::items(data).into_iter().find(|i| {
        i["kind"] == "server"
            && (is(i["key"].as_str().unwrap_or(""))
                || is(i["name"].as_str().unwrap_or(""))
                || is(&crate::plugins::label(i)))
    })
}

/// The catalog's entry a card names by its id or name, with the key it's installed under.
pub(super) fn entry(data: &Path, target: &str) -> Option<Value> {
    let page = crate::plugins::run(data, &words(&["plugins"])).ok()?;
    let all = page["catalog"]["entries"].as_array()?;
    let is = |v: &Value| v.as_str().is_some_and(|v| v.eq_ignore_ascii_case(target));
    (all.iter().find(|e| is(&e["id"])))
        .or_else(|| all.iter().find(|e| is(&e["name"])))
        .cloned()
}

/// The library's item of this key.
pub(super) fn held(data: &Path, key: &Value) -> Option<Value> {
    library::items(data).into_iter().find(|i| i["key"] == *key)
}

fn switch(data: &Path, key: &Value, to: &Value) -> io::Result<Value> {
    let (key, to) = (key.as_str().unwrap_or(""), to.to_string());
    said(crate::plugins::run(
        data,
        &words(&["plugins", "set", key, &to]),
    ))
}

/// Whether it's on for the card's chat.
fn is_on(job: &Job, item: &Value) -> At {
    let spec = core::load(&job.card.data, &job.card.chat).ok();
    let agent = spec.as_ref().map(core::rebirth::agent);
    yes(library::on(
        item,
        library::Place {
            project: spec.as_ref().and_then(|s| library::scope(s).project),
            agent: agent.as_deref(),
        },
    ))
}

/// One that's here, turned on for every chat; how its switch was, for Undo.
fn turn_on(data: &Path, item: &Value) -> io::Result<Value> {
    let to = json!({"on": true, "scope": {"all": true}, "agents": null});
    switch(data, &item["key"], &to)?;
    Ok(
        json!({"key": item["key"], "was": {"on": item["on"], "scope": item["scope"], "agents": item["agents"]}}),
    )
}

fn forge(data: &Path, name: &str) -> Value {
    let page = crate::setup::run(data, &words(&["forges"])).unwrap_or_default();
    (page["forges"].as_array().into_iter().flatten())
        .find(|f| f["name"] == name)
        .cloned()
        .unwrap_or_default()
}

/// How step `id` stands now, read from the thing itself; `acted`: this try started it.
pub(super) fn check(job: &Job, id: &str, acted: bool) -> At {
    let data = job.card.data.as_path();
    match id {
        "computer-on" => yes(crate::computer::on(data)),
        "computer-helper" | "accessibility" | "screenRecording" => {
            let s = crate::computer::run(data, &words(&["computer", "status"])).unwrap_or_default();
            computer(&s, id, acted)
        }
        "sim-on" => yes(crate::mods::simulators_on(data)),
        "sim-helper" | "xcode" | "ios" | "jdk" | "android" => {
            let s = crate::sim::run(data, &words(&["sim", "status"])).unwrap_or_default();
            sim(&s, id)
        }
        "browser-on" | "links-on" | "local-on" => {
            yes(crate::settings::get(data, browse(id)) == "brigadier")
        }
        "browser-import" if crate::browser::imported(data) > job.since && job.since > 0 => At::Done,
        "browser-import" => waits("Pick a browser and what to bring.", "dialog", id, "Choose"),
        "github" | "gitlab" => connects(&forge(data, id), acted),
        // Its own CLI's sign-in counts too, while that CLI is here to use it.
        "bitbucket" => yes(!host::bitbucket_accounts(data).is_empty()
            || host::bitbucket_has_bkt() && !host::bitbucket_logins(data).is_empty()),
        "extension-sign-in" if entry(data, &job.target).is_some_and(|e| e["kind"] == "skill") => {
            At::Done
        }
        "mcp-on" => match server(data, &job.target) {
            Some(item) => is_on(job, &item),
            None => At::Failed("It's no longer there.".into()),
        },
        "mcp" | "extension-sign-in" => match signs(job, id) {
            Some(item) => signed(job, &item, acted),
            None => At::Failed("It's no longer there.".into()),
        },
        "install" => match entry(data, &job.target) {
            // One held without the app it signs in through still needs it.
            Some(e)
                if !e["installed"].is_null()
                    && !(e["app"].is_object()
                        && held(data, &e["installed"]).is_some_and(|i| i["sign_in"] == "cli")) =>
            {
                held(data, &e["installed"]).map_or(At::Todo, |i| is_on(job, &i))
            }
            Some(e) if e["app"].is_object() => waits(
                "It signs in through an app of your own. Set it up, then this goes on by itself.",
                "dialog",
                &format!("extension:{}", e["id"].as_str().unwrap_or("")),
                "Set it up",
            ),
            Some(_) => At::Todo,
            None => At::Failed("Brigadier doesn't offer that one.".into()),
        },
        "connectors-on" => yes(adapters::account_connectors(data)),
        "awake-on" => {
            let now = core::awake_mode(data);
            let want = job.value("mode");
            yes(now == "always" || now == want || want.is_empty() && now != "off")
        }
        "dictation-on" => yes(crate::voice::is_on(data)),
        "dictation-model" => {
            let s = crate::voice::status(data);
            match s["state"].as_str() {
                Some("ready") => At::Done,
                Some("downloading") => loads(&s["done"], &s["size"]),
                Some("failed") => At::Failed(why(&s["error"])),
                _ => At::Todo,
            }
        }
        "mockups-on" => yes(core::mods::mockups_on(data)),
        "phone-on" => yes(data.join("remote/on").exists()),
        "phone-pair" => match paired(data) {
            true => At::Done,
            false => waits(
                "Scan the code with your phone's camera.",
                "dialog",
                "phone",
                "Show the code",
            ),
        },
        "overnight-on" => yes(core::overnight::load(&job.card.dir()).on()),
        _ => At::Failed("Brigadier doesn't know this step.".into()),
    }
}

pub(super) fn why(error: &Value) -> String {
    error.as_str().unwrap_or("It didn't work.").into()
}

fn paired(data: &Path) -> bool {
    (std::fs::read(data.join("remote/devices.json")).ok())
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .is_some_and(|v| v.as_array().is_some_and(|l| !l.is_empty()))
}

fn computer(s: &Value, id: &str, acted: bool) -> At {
    let helper = s["helper"].as_str().unwrap_or("");
    if id == "computer-helper" {
        return match helper {
            "ready" => At::Done,
            "downloading" => loads(&s["done"], &s["size"]),
            "starting" => At::Unsure,
            "failed" => At::Failed(why(&s["error"])),
            _ => At::Todo,
        };
    }
    let name = match id {
        "accessibility" => "Accessibility",
        _ => "Screen Recording",
    };
    match s[id].as_str() {
        Some("granted") => At::Done,
        Some("notGranted") if acted => waits(
            &format!("Turn on Brigadier Computer Use under {name}."),
            "system",
            id,
            "Open System Settings",
        ),
        Some("notGranted") => At::Todo,
        _ if helper == "off" => At::Todo,
        _ => At::Unsure,
    }
}

fn sim(s: &Value, id: &str) -> At {
    let row = &s[match id {
        "sim-helper" => "helper",
        "ios" => "runtime",
        id => id,
    }];
    match row["kind"].as_str() {
        Some("ready") => At::Done,
        // A build that comes with it has nothing to get.
        None if id == "sim-helper" => At::Done,
        Some("going") => loads(&row["done"], &row["size"]),
        Some("failed") => At::Failed(why(&row["reason"])),
        Some("absent") if id == "xcode" => waits(
            "Get it from the App Store, then open it once. This goes on by itself.",
            "url",
            XCODE,
            "Open the App Store",
        ),
        Some("absent") => At::Todo,
        _ => At::Unsure,
    }
}

/// Starts step `id`; what Undo needs to know of it, null when there's nothing to take back.
pub(super) fn act(job: &Job, id: &str) -> Result<Value, At> {
    let data = job.card.data.as_path();
    let one = Value::Bool(true);
    Ok(match id {
        "computer-on" => mods(data, "computer-use", true).map(|_| one)?,
        "sim-on" => mods(data, "simulators", true).map(|_| one)?,
        "mockups-on" => mods(data, "mockups", true).map(|_| one)?,
        "dictation-on" => mods(data, "voice", true).map(|_| one)?,
        "phone-on" => mods(data, "connections", true).map(|_| one)?,
        "computer-helper" => {
            said(crate::computer::run(data, &words(&["computer", "on"])))?;
            Value::Null
        }
        "accessibility" | "screenRecording" => {
            said(crate::computer::run(
                data,
                &words(&["computer", "grant", id]),
            ))?;
            Value::Null
        }
        "sim-helper" => {
            said(crate::sim::run(data, &words(&["sim", "download"])))?;
            Value::Null
        }
        "ios" | "jdk" => {
            said(crate::sim::run(data, &words(&["sim", "install", id])))?;
            Value::Null
        }
        // The card says that setting it up accepts Google's licence.
        "android" => {
            let args = ["sim", "install", "android", "--accept-licence"];
            said(crate::sim::run(data, &words(&args)))?;
            Value::Null
        }
        "dictation-model" => {
            crate::voice::install(data)?;
            Value::Null
        }
        "browser-on" | "links-on" | "local-on" => {
            let was = crate::settings::get(data, browse(id));
            setting(data, browse(id), "brigadier")?;
            json!({"was": was})
        }
        "connectors-on" => setting(data, "account_connectors", "true").map(|_| one)?,
        "awake-on" => {
            let was = core::awake_mode(data);
            setting(data, "awake", job.value("mode"))?;
            json!({"was": was, "set": job.value("mode")})
        }
        "overnight-on" => {
            crate::overnight::run(data, &words(&["overnight", &job.card.chat, "on"]))?;
            json!({"on": core::overnight::load(&job.card.dir()).on})
        }
        "github" | "gitlab" => {
            said(crate::setup::run(data, &words(&["forges", id, "sign-in"])))?;
            Value::Null
        }
        "bitbucket" if job.value("token").is_empty() => {
            return Err(At::Wrong(format!("{RESTARTED} Type the token once more.")));
        }
        "bitbucket" => {
            match host::bitbucket_sign_in(data, job.value("email"), job.value("token")) {
                Ok(info) => json!({"login": info["login"]}),
                Err(e) => return Err(At::Wrong(e.to_string())),
            }
        }
        "install" => {
            let e =
                entry(data, &job.target).ok_or_else(|| no("Brigadier doesn't offer that one."))?;
            // There already, but off or not for this chat.
            if let Some(i) = held(data, &e["installed"]) {
                return Ok(turn_on(data, &i)?);
            }
            let id = e["id"].as_str().unwrap_or("");
            said(crate::plugins::run(
                data,
                &words(&["plugins", "install", id, r#"{"all":true}"#]),
            ))?;
            let key = entry(data, id).map_or(Value::Null, |e| e["installed"].clone());
            json!({"key": key})
        }
        "mcp-on" => {
            let item = server(data, &job.target).ok_or_else(|| no("It's no longer there."))?;
            turn_on(data, &item)?
        }
        "mcp" | "extension-sign-in" => sign_in(
            job,
            &signs(job, id).ok_or_else(|| no("It's no longer there."))?,
        )?,
        _ => Value::Null,
    })
}

/// Stops what a cancelled card had going outside it. A download goes on, as from Settings.
pub(super) fn cancel(job: &Job, id: &str) {
    let data = job.card.data.as_path();
    match id {
        "github" | "gitlab" => {
            let _ = crate::setup::run(data, &words(&["forges", id, "close"]));
        }
        "mcp" | "extension-sign-in" => {
            let Some(item) = signs(job, id) else { return };
            crate::signin::run(data, &["cancel", item["key"].as_str().unwrap_or("")]);
        }
        _ => {}
    }
}

/// Takes back what step `id` did, as `did` has it, unless it was changed since.
pub(super) fn undo(job: &Job, id: &str, did: &Value) -> io::Result<()> {
    let data = job.card.data.as_path();
    let changed = || Err(no("It was changed since, so Brigadier left it as it is."));
    let word = |k: &str| did[k].as_str().unwrap_or("");
    match id {
        "computer-on" => mods(data, "computer-use", false).map(drop),
        "sim-on" => mods(data, "simulators", false).map(drop),
        "mockups-on" => mods(data, "mockups", false).map(drop),
        "dictation-on" => crate::voice::set_on(data, false),
        "browser-on" | "links-on" | "local-on" => {
            match crate::settings::get(data, browse(id)) == "brigadier" {
                true => setting(data, browse(id), word("was")).map(drop),
                false => changed(),
            }
        }
        "connectors-on" => setting(data, "account_connectors", "false").map(drop),
        "awake-on" if core::awake_mode(data) != word("set") => changed(),
        "awake-on" => setting(data, "awake", word("was")).map(drop),
        "overnight-on" => {
            let now = core::overnight::load(&job.card.dir());
            if !now.on() {
                return Ok(());
            }
            if now.night() || did["on"] != now.on {
                return Err(no(
                    "The night has begun. Turn it off from the chat's own bar.",
                ));
            }
            crate::overnight::run(data, &words(&["overnight", &job.card.chat, "off"])).map(drop)
        }
        "bitbucket" => host::bitbucket_sign_out(data, Some(word("login"))).map(drop),
        "mcp" | "extension-sign-in" => {
            said(Ok(crate::signin::run(data, &["signout", word("key")]))).map(drop)
        }
        "mcp-on" | "install" => {
            let Some(i) = held(data, &did["key"]) else {
                return Ok(());
            };
            if did["was"].is_object() {
                return match i["on"] == true && i["scope"]["all"] == true {
                    true => switch(data, &did["key"], &did["was"]).map(drop),
                    false => changed(),
                };
            }
            said(crate::plugins::run(
                data,
                &words(&["plugins", "remove", word("key")]),
            ))
            .map(drop)
        }
        _ => Ok(()),
    }
}

/// The catalog's extensions not added yet, and the servers here that need a sign-in, by name.
pub(super) fn named(data: &Path) -> (Vec<String>, Vec<String>) {
    let page = crate::plugins::run(data, &words(&["plugins"])).unwrap_or_default();
    let extensions = (page["catalog"]["entries"].as_array().into_iter().flatten())
        .filter(|e| e["installed"].is_null())
        .filter_map(|e| e["id"].as_str().map(String::from))
        .collect();
    let signed = |i: &Value| match i["sign_in"].as_str() {
        None => true,
        // Not one Brigadier can offer to sign in to.
        Some("cli") => true,
        _ => crate::signin::signed_in(data, i["key"].as_str().unwrap_or("")),
    };
    let servers = (library::items(data).iter())
        .filter(|i| i["kind"] == "server" && !signed(i))
        .map(crate::plugins::label)
        .collect();
    (extensions, servers)
}

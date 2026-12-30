//! The commands a session's agent runs as `brigadier …` [D2025, D2026, D3023]. The daemon runs
//! them for a caller it knows as a session's agent, and refuses every other command and flag, so
//! approving `brigadier` is always safe: no command here runs a program past the session's
//! level, changes a session or prints a secret. Every wait has a timeout, and every reply is
//! capped with a hint to read less.

mod call;
pub(crate) mod form;
mod keep;
pub(crate) mod list;
pub(crate) mod new;
pub(crate) mod read;
mod sessions;
mod spaces;
pub(crate) mod wait;
use crate::{models, peers, relay::mockup, workers};
use brigadier_core::{self as core, standing::extensions};
use call::{Call, parse};
use serde_json::{Value, json};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

/// Proposed: the most any reply prints.
pub(crate) const CAP: usize = 16 << 10;
/// Proposed: the longest `--timeout`, in seconds.
const WAIT_MAX: u64 = 600;
/// The most `read --last`/`--around` and `sessions --limit` take.
pub(crate) const LAST_MOST: u64 = 1000;
const LIMIT_MOST: u64 = 100;

use core::agent::HELP;

/// Each command's help, its value flags and its plain flags.
fn spec(cmd: &str) -> Option<crate::relay::Spec> {
    Some(match cmd {
        "sessions" => (
            "brigadier sessions [--limit N] [--space <space>] [--json]\n\nFirst your own state in one line: agent, model, effort, account, level, context used, compactions, cards waiting on the user, subagents running, your space and folder. Then how many workers you started and how many run, then the sessions, newest first: yours, marked (you); each of your workers with where it stands (one in review is not delivered to you yet), its outcome (Failed, Merged into main, Finished · not merged…), its model and why, and its review; then every other one, with its id, title, agent and model, state and last change. A worker can read and message only its lead and the lead's workers. 20 by default, at most 100. With more than one space, each says its space; --space lists only that one's, by id or name (`brigadier spaces` lists them).",
            &["--limit", "--space"],
            &[],
        ),
        "read" => (
            include_str!("agent/read.txt"),
            &["--last", "--limit", "--around", "--to"],
            &["--user", "--raw", "--note"],
        ),
        "send" => (
            include_str!("agent/send.txt"),
            &["--timeout", "--deny", "--reply"],
            &["--wait", "--allow", "--user"],
        ),
        "wait" => (include_str!("agent/wait.txt"), &["--timeout"], &[]),
        "start" => (
            include_str!("agent/start.txt"),
            &[
                "--job",
                "--agent",
                "--model",
                "--effort",
                "--title",
                "--retry",
                "--reviewing",
                "--brief",
                "--asked",
            ],
            &["--images", "--again"],
        ),
        "new" => (
            include_str!("agent/new.txt"),
            &["--title", "--model", "--agent", "--effort", "--space"],
            &["--fork", "--branch"],
        ),
        "stop" => (
            "brigadier stop <id> [--json]\n\nStops a worker or a skill's run you started. You can't stop any other session.",
            &[],
            &[],
        ),
        "models" => (
            "brigadier models [--json]\n\nThe agents, models and efforts the user lets you use; the default effort is marked *.\n[on] Then the user's jobs and rules, which `start --job` follows.",
            &[],
            &[],
        ),
        "keep" => (keep::HELP, &["--replace", "--drop"], &[]),
        "spaces" => (spaces::HELP, &[], &[]),
        "preview" => (crate::preview::HELP, &[], &[]),
        "check" => (crate::check::HELP, &[], &[]),
        "suggest" => (crate::suggest::HELP, &[], &[]),
        "offer" => (crate::offer::help(), &[], &[]),
        "help" => (
            "brigadier help [command]\n\nLists your tools, or shows one command's help.",
            &[],
            &[],
        ),
        _ => return crate::relay::spec(cmd),
    })
}

pub(crate) fn refuse(message: &str) -> Value {
    json!({"ok": false, "error": message})
}

/// What a worker hears of a command that is its lead's, in place of its guide.
fn leads(cmd: &str) -> Option<&'static str> {
    Some(match cmd {
        "new" => "Only a lead starts a session for the user.",
        "suggest" => "Only a lead suggests replies. Go on without.",
        "mockup" => {
            "Only your lead draws, continues and builds mockups. Your brief has any mockup command that is yours."
        }
        "overnight" => "Overnight is your lead's: report to it as you do.",
        _ => return None,
    })
}

fn unknown(cmd: &str) -> Value {
    refuse(&format!(
        "`brigadier {cmd}` isn't a command you can run. `brigadier help` lists yours."
    ))
}

/// An extension's command while it isn't on: its help says so, any other call is refused as one there
/// isn't, in `parse`'s words.
pub fn off_help(data: &Path, args: &[String]) -> Option<Value> {
    let at = |i: usize| args.get(i).map_or("", String::as_str);
    let asks = args.len() == 1
        || at(0) == "help"
        || at(1) == "help"
        || args.iter().any(|a| a == "--help" || a == "-h");
    let command = if at(0) == "help" { at(1) } else { at(0) };
    extensions::off(data, command).then(|| match asks {
        true => json!({"ok": true, "text": format!("`brigadier {command}` isn't on here.")}),
        false => unknown(command),
    })
}

pub fn run(
    data: &Path,
    me: &str,
    args: &[String],
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
) -> Value {
    let help = args.iter().any(|a| a == "--help");
    let at = |i: usize| args.get(i).map_or("", String::as_str);
    let topic = if at(0) == "help" { at(1) } else { at(0) };
    let asks = help || at(0) == "help";
    if let Some(no) = leads(topic)
        && (asks || matches!(topic, "new" | "suggest"))
        && workers::link(data, me).is_some()
    {
        return match asks {
            true => json!({"ok": true, "text": no}),
            false => refuse(no),
        };
    }
    match args.first().map(String::as_str) {
        Some("mockup") if !help => return mockup::agent(data, me, args),
        Some("a2ui" | "draw") => return crate::answers::agent(data, me, args),
        Some("skill") if args.get(1).is_some_and(|a| a == "run") && !help => {
            return workers::skill::run(data, me, &args[2..], rows, here);
        }
        // What follows its name is its arguments, dashes and all.
        Some("skill") if args.len() > 2 && !args[1].starts_with('-') && !help => {
            let given: Vec<&str> = (args[2..].iter().map(String::as_str))
                .filter(|a| *a != "--json")
                .collect();
            let given = core::library::skill::joined(&given);
            return crate::relay::skill(data, me, Some(&args[1]), &given);
        }
        Some("mcp") => {
            if let Some(no) = device_tool(data, me, args) {
                return no;
            }
            let args = &crate::routing::asked::without_asked(args);
            if let Some(reply) = crate::mcp::connectors::run(data, me, args, rows, here) {
                return reply;
            }
            return crate::relay::worded(data, me, args);
        }
        Some("terminal" | "notes") => return crate::relay::worded(data, me, args),
        Some("suggest") => return crate::suggest::agent(data, me, &args[1..]),
        Some("overnight") => return crate::overnight::agent::run(data, me, args),
        Some("schedule") => return crate::schedules::agent::run(data, me, args),
        Some("spaces") => return spaces::run(data, me, args, &rows()),
        Some("browser") if help => {
            crate::relay::guides::mark(data, me, "browser");
            return json!({"ok": true, "text": crate::browser::HELP});
        }
        Some("offer") if !help => return crate::offer::agent(data, me, args),
        Some("browser") => {
            return crate::browser::agent(
                data,
                me,
                &crate::routing::asked::without_asked(args),
                here,
            );
        }
        Some("sim") => return crate::sim::agent(data, me, args, rows, here),
        // Its snapshot and results; the command itself runs in the caller's shell [D45].
        Some("check") if !help => return crate::check::daemon(me, args, rows, here),
        Some("preview") if !help => return crate::preview::daemon(data, me, args),
        _ => {}
    }
    let on = crate::routing::on(data);
    let call = match parse(args, on) {
        Ok(c) => c,
        // Every form of `start` is its lead's.
        Err(e) if at(0) == "start" => {
            let no = workers::lead::help(data, me, None, "start");
            return no.map_or(e, |no| refuse(&no));
        }
        Err(e) => return e,
    };
    if call.has("--help") || call.cmd == "help" {
        let commits = core::writer::style(core::agent::COMMITS);
        // A folder chat's rule with its map; any other chat's, the rule alone and why [D16].
        let repos = (call.id == Some("repos")).then(|| {
            let spec = core::load(data, me).ok();
            (spec.as_ref().and_then(core::folder::standing)).unwrap_or_else(|| {
                format!(
                    "{}\nThis chat isn't on a folder of repos, so it has no map.",
                    core::folder::RULE.trim()
                )
            })
        });
        let mine = workers::lead::help(data, me, call.id, call.cmd);
        let full_help = (call.id.is_none() && call.cmd == "help" && mine.is_none())
            .then(|| list::text(data, false));
        let features = (call.id == Some("features")).then(|| crate::offer::features(data, me));
        let lead = core::standing::styled(core::agent::LEAD);
        let text: &str = match call.id {
            _ if mine.is_some() => mine.as_deref().unwrap_or(HELP),
            Some("commits" | "commit") => &commits,
            Some("reviews") => include_str!("agent/reviews.txt"),
            Some("checks") => crate::check::HELP,
            Some("lead") => &lead,
            Some("repos") => repos.as_deref().unwrap_or(""),
            Some("browser") => crate::browser::HELP,
            Some("overnight") => crate::overnight::agent::HELP,
            Some("schedule") => crate::schedules::agent::HELP,
            Some("features") => features.as_deref().unwrap_or(""),
            Some("computer") => crate::computer::HELP,
            Some("sim") => crate::sim::HELP,
            Some("a2ui" | "draw") if !core::answer::enabled(data) => core::answer::OFF,
            Some("a2ui") => crate::answers::GONE,
            Some("draw") => crate::draw::HELP,
            Some(c) => match spec(c) {
                Some((h, ..)) => h,
                None => return refuse(&format!("No command `{c}`. `brigadier help` lists yours.")),
            },
            None if call.cmd == "help" => full_help.as_deref().unwrap_or(HELP),
            None => spec(call.cmd).map_or(HELP, |(h, ..)| h),
        };
        if let Some(k) = call.id {
            crate::relay::guides::mark(data, me, k);
        }
        let text = crate::routing::worded(text, on);
        let text = extensions::render(&text, &extensions::on(data));
        return json!({"ok": true, "text": text});
    }
    // A plain flag reads as an empty value; a repeated one, as its values one a line (`--ref`).
    let value = |name: &str| {
        let all: Vec<&str> = (call.values.iter())
            .filter_map(|&(k, v)| (k == name).then_some(v))
            .collect();
        (!all.is_empty()).then(|| all.join("\n"))
    };
    let wrong = |why: &str| {
        let guide = spec(call.cmd).map_or("", |s| s.0);
        refuse(&form::taught(why, &crate::routing::worded(guide, on), args))
    };
    let without = |flags: &[&str]| call.id.is_none() && flags.iter().all(|f| value(f).is_none());
    match call.cmd {
        "search" if without(&["--file"]) => return wrong("Say what to search for."),
        "repo" if without(&[]) => return wrong("Name the repo."),
        "start" if without(&["--retry", "--reviewing", "--brief"]) => {
            let no = workers::lead::help(data, me, None, "start");
            let no = no.map(|no| refuse(&no));
            return no.unwrap_or_else(|| wrong("It needs a brief: what to do, in quotes."));
        }
        _ => {}
    }
    if call.cmd == "start" {
        let mut reply = workers::start(data, me, call.id.unwrap_or(""), &value);
        // No email in what the agent reads, as its context goes to its provider [D46].
        if let Some(r) = reply["receipt"].as_str().map(String::from) {
            let bare = crate::routing::no_email(&r);
            reply["text"] = reply["text"].as_str().map(|t| t.replace(&r, &bare)).into();
            reply["receipt"] = bare.into();
        }
        if reply["ran"]["label"]
            .as_str()
            .is_some_and(|l| l.contains('@'))
        {
            reply["ran"]["label"] = Value::Null;
        }
        return finish(&call, reply);
    }
    if call.cmd == "new" {
        let reply = new::new(data, me, call.id.unwrap_or(""), &value, &|f| call.has(f));
        return finish(&call, reply);
    }
    if call.cmd == "keep" {
        return finish(&call, keep::run(data, me, call.id, &value));
    }
    if let Some(reply) = crate::relay::run(data, me, call.cmd, call.id, &value, &rows(), here) {
        return finish(&call, reply);
    }
    let takes_id = matches!(call.cmd, "read" | "send" | "wait" | "stop");
    let id = match (takes_id, call.id) {
        (true, None) if call.cmd != "wait" => {
            return wrong(&format!("`brigadier {}` needs a session id.", call.cmd));
        }
        (false, Some(extra)) => {
            return wrong(&format!("`brigadier {}` takes no {extra:?}.", call.cmd));
        }
        (_, id) => id.unwrap_or(""),
    };
    // `read` opens a reference: `<id>#<at>`; `send` answers a worker's request: `<id>#<request>`.
    let (id, at) = match id.split_once('#') {
        Some((id, at)) if matches!(call.cmd, "read" | "send") => (id, Some(at)),
        _ => (id, None),
    };
    if !id.is_empty()
        && (core::check_id(id).is_err() || !wait::listed(data, id, rows))
        && !(call.cmd == "wait" && core::check_id(id).is_ok() && wait::making(data, me, id))
    {
        if core::check_id(id).is_ok() && core::load(data, id).is_ok() {
            return refuse(&format!(
                "{id} isn't in Brigadier's list yet. Try again in a moment."
            ));
        }
        return refuse(&format!(
            "No session {id:?}. `brigadier sessions` lists them."
        ));
    }
    let (text, user) = (call.text.unwrap_or(""), call.has("--user"));
    // None given: as long as each kind of wait holds by itself.
    let secs = (call.value("--timeout"))
        .map(|_| call.number("--timeout", 0, WAIT_MAX))
        .transpose();
    let reply = match call.cmd {
        "sessions" => call
            .number("--limit", 20, LIMIT_MOST)
            .map(|n| sessions::sessions(data, me, n, &rows(), call.value("--space"))),
        "read" => {
            let row = rows().into_iter().find(|r| r["id"] == id);
            read::run(data, me, id, at, &call, &row.unwrap_or_default())
        }
        "wait" if id == me => Err(refuse("You can't wait for yourself.")),
        "wait" => workers::waited(data, me, id)
            .and_then(|ids| secs.map(|s| wait::wait(data, me, &ids, s, rows, here))),
        "stop" => Ok(workers::stop(data, me, id)),
        "send" if crate::routing::held(data, id) => {
            Err(refuse(&workers::for_user(data, me, id).unwrap_or_default()))
        }
        "send"
            if at.is_some()
                || call.has("--allow")
                || call.value("--deny").is_some()
                || workers::asks_parent(data, me, id, user) =>
        {
            let (allow, deny) = (call.has("--allow"), call.value("--deny"));
            Ok(workers::answer(data, me, (id, at), allow, deny, text, user))
        }
        // A worker talks only within its own family [D65 Q6].
        "send" if let Some(no) = workers::outside(data, me, id) => Err(no),
        "send" => {
            let row = rows()
                .into_iter()
                .find(|r| r["id"] == id)
                .unwrap_or_default();
            let re = call.value("--reply");
            let text = workers::relay(data, me, id, None, text, user);
            text.and_then(|text| {
                let wait = secs?.or(Some(0)).filter(|_| call.has("--wait"));
                Ok(peers::send_as(data, me, &row, &text, wait, re, here))
            })
        }
        _ => Ok(self::models(data, me)),
    };
    finish(&call, reply.unwrap_or_else(|e| e))
}

/// A reply as asked: JSON without its text, unless words are all it says, or its text capped.
fn finish(call: &Call, mut reply: Value) -> Value {
    let words = (reply.as_object()).is_some_and(|o| o.keys().all(|k| k == "ok" || k == "text"));
    if call.has("--json") {
        if let Some(o) = reply.as_object_mut().filter(|_| !words) {
            o.remove("text");
        }
    } else if reply["ok"] == true {
        reply = json!({"ok": true, "text": cap(reply["text"].as_str().unwrap_or(""))});
    }
    reply
}

/// Cuts text to the cap from its start, so the newest lines stay.
pub(crate) fn cap(text: &str) -> String {
    if text.len() <= CAP {
        return text.to_string();
    }
    let from = text.ceil_char_boundary(text.len() - CAP);
    format!(
        "[cut: the first {from} bytes; ask for less]\n{}",
        &text[from..]
    )
}

/// `ms` as its local time and its age: "21:13 (16h ago)", "29 Nov 19:47 (2d ago)".
pub(crate) fn ago(ms: u64) -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64);
    let age = match now.saturating_sub(ms) / 1000 {
        s if s < 60 => "just now".into(),
        s if s < 3600 => format!("{}m ago", s / 60),
        s if s < 86_400 => format!("{}h ago", s / 3600),
        s => format!("{}d ago", s / 86_400),
    };
    format!("{} ({age})", read::when(ms))
}

fn str_of<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}

fn models(data: &Path, me: &str) -> Value {
    let args = ["models", "--session", me].map(String::from);
    let groups = match models::run(data, &args) {
        Ok(r) => r["groups"].as_array().cloned().unwrap_or_default(),
        Err(e) => return refuse(&e.to_string()),
    };
    let agents: Vec<Value> = (groups.iter())
        .filter(|g| g["unavailable"].is_null())
        .map(|g| {
            let models: Vec<Value> = (g["models"].as_array().into_iter().flatten())
                .map(|m| json!({"id": m["id"], "efforts": m["efforts"], "default_effort": m["default_effort"], "draws": m["draws"]}))
                .collect();
            json!({"agent": g["provider"], "label": g["label"], "models": models, "levels": g["levels"], "from": g["from"]})
        })
        .collect();
    let mut text = String::new();
    for a in &agents {
        text += &format!("{} ({})\n", str_of(a, "label"), str_of(a, "agent"));
        let levels = a["levels"].as_array().into_iter().flatten();
        let levels: Vec<&str> = levels.filter_map(Value::as_str).collect();
        if !levels.is_empty() {
            text += &format!("  Levels: {}\n", levels.join(", "));
        }
        // (proposed) Home's list stands in until this folder is checked [C27].
        if a["from"] == "home" {
            text += "  This folder hasn't been checked yet; these are your home folder's models.\n";
        }
        if a["models"].as_array().is_none_or(Vec::is_empty) {
            text += "  No models listed.\n";
        }
        for m in a["models"].as_array().into_iter().flatten() {
            let efforts: Vec<String> = (m["efforts"].as_array().into_iter().flatten())
                .filter_map(Value::as_str)
                .map(|e| {
                    if m["default_effort"] == e {
                        format!("{e}*")
                    } else {
                        e.into()
                    }
                })
                .collect();
            let efforts = Some(efforts.join(", ")).filter(|e| !e.is_empty());
            let mut efforts = efforts.map_or(String::new(), |e| format!(": {e}"));
            if m["draws"] == true && m["images"] != false {
                efforts += " (makes images)";
            }
            text += &format!("  {}{efforts}\n", str_of(m, "id"));
        }
    }
    if agents.is_empty() {
        text += "No agents are available.\n";
    }
    let routing = match crate::routing::on(data) {
        true => crate::routing::current_now(data),
        false => json!({"on": false}),
    };
    text += &crate::routing::said(data, &routing);
    json!({"ok": true, "agents": agents, "routing": routing, "text": text})
}

/// `mcp call <server> <tool>` of a tool that boots, opens, shuts down, creates or erases a
/// device is `brigadier sim`'s, unless the user asked for it [D21].
fn device_tool(data: &Path, me: &str, args: &[String]) -> Option<Value> {
    let named = crate::routing::asked::without_asked(args);
    let words: Vec<&str> = (named.iter().skip(1).map(String::as_str))
        .filter(|a| *a != "--json")
        .collect();
    let ["call", _, tool, ..] = words[..] else {
        return None;
    };
    use brigadier_core::adapters::guard;
    let why = guard::device::mcp(tool).filter(|_| crate::mods::simulators_on(data))?;
    let quote = crate::routing::asked::quote(args);
    let dir = brigadier_core::session_dir(data, me);
    guard::asked::unless(&why, quote.as_slice(), guard::asked::FLAG, Some(&dir)).map(|w| refuse(&w))
}

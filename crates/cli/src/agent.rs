//! The commands a session's agent runs as `brigadier …` [D2025, D2026, D3023]. The daemon runs
//! them for a caller it knows as a session's agent, and refuses every other command and flag, so
//! approving `brigadier` is always safe: no command here runs a program past the session's
//! level, changes a session or prints a secret. Every wait has a timeout, and every reply is
//! capped with a hint to read less.

mod keep;
pub(crate) mod new;
pub(crate) mod read;
mod sessions;
mod spaces;
pub(crate) mod wait;
use crate::{models, mods, peers, relay::mockup, workers};
use brigadier_core::{self as core, agent::COMMANDS};
use serde_json::{Value, json};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

/// Proposed: the most any reply prints.
pub(crate) const CAP: usize = 16 << 10;
/// Proposed: `wait`'s default and longest timeout, in seconds.
pub(crate) const WAIT: u64 = 60;
const WAIT_MAX: u64 = 600;
/// The most `read --last`/`--around` and `sessions --limit` take.
pub(crate) const LAST_MOST: u64 = 1000;
const LIMIT_MOST: u64 = 100;

use core::agent::HELP;

/// Each command's help, its value flags and its plain flags.
fn spec(cmd: &str) -> Option<crate::relay::Spec> {
    Some(match cmd {
        "sessions" => (
            "brigadier sessions [--limit N] [--space <space>] [--json]\n\nFirst your own state in one line: agent, model, effort, account, level, context used, compactions, cards waiting on the user, subagents running, your space and folder. Then how many workers you started and how many run, then the sessions: yours, marked (you), then each of your workers with where it stands (one in review is not delivered to you yet), its outcome (Failed, Merged into main, Finished · not merged…), the model it ran on and why, and its review, then the rest, each newest first: id, title, agent and model, state, last change. 20 by default, at most 100. With more than one space, each says its space; --space lists only that space's, by id or name (`brigadier spaces` lists them).",
            &["--limit", "--space"],
            &[],
        ),
        "read" => (
            include_str!("agent/read.txt"),
            &["--last", "--limit", "--around", "--to"],
            &["--user", "--raw", "--note"],
        ),
        "send" => (
            "brigadier send <id> \"<message>\" [--wait] [--timeout S] [--json]
brigadier send <worker> --allow | --deny \"<reason>\" [--user] | --user \"<the user's answer>\"

Sends another session a message. It shows in both threads as from you, never as its user, and can't
approve anything there. A busy session gets it after its turn, or in it where its user lets messages
steer. --wait waits for the end of the turn that takes it and prints that turn's last message, giving
up after S seconds (60 by default, at most 600). Without --wait, its answer comes only if it sends one.
A back-and-forth between sessions stops after 8 hops, and a session after 20 messages a minute; only
the user can let a stopped message through. Batch what you have to say into one message.
Your worker's prompt or question waits on you alone: --allow or --deny answers the prompt, a message
the question as yours, --user as the user's, once they gave it to you after your worker asked. With
--allow or --deny, --user passes the user's own yes or no to its card, also one that waits on them.",
            &["--timeout", "--deny"],
            &["--wait", "--allow", "--user"],
        ),
        "wait" => (
            "brigadier wait [<id>] [--timeout S] [--json]\n\nWaits until the session stops working or needs its user, then prints its state and last message; with no id, the first of your workers to. Gives up after S seconds (60 by default, at most 600) and says it is still working. On your own workers it looks once and returns, since their results and questions come to you by themselves. Keep S under your own shell tool's time limit.",
            &["--timeout"],
            &[],
        ),
        "start" => (
            include_str!("agent/start.txt"),
            &["--job", "--agent", "--model", "--effort", "--title", "--retry", "--reviewing", "--brief", "--asked"],
            &["--images", "--again"],
        ),
        "new" => (
            include_str!("agent/new.txt"),
            &["--title", "--model", "--agent", "--effort", "--space"],
            &["--fork", "--branch"],
        ),
        "stop" => (
            "brigadier stop <id> [--json]\n\nStops a worker you started. Other sessions are the user's: you can't stop them.",
            &[],
            &[],
        ),
        "models" => (
            "brigadier models [--json]\n\nThe agents, models and efforts the user lets you use; the default effort is marked *. Then the user's jobs and rules, which `start --job` follows.",
            &[],
            &[],
        ),
        "keep" => (keep::HELP, &["--replace", "--drop"], &[]),
        "spaces" => (spaces::HELP, &[], &[]),
        "preview" => (crate::preview::HELP, &[], &[]),
        "check" => (crate::check::HELP, &[], &[]),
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

/// The checked call: the command, its id if it takes one, its flags' values, and its plain flags.
struct Call<'a> {
    cmd: &'a str,
    id: Option<&'a str>,
    /// `send`'s message, after its id.
    text: Option<&'a str>,
    values: Vec<(&'a str, &'a str)>,
    flags: Vec<&'a str>,
}

impl Call<'_> {
    fn value(&self, name: &str) -> Option<&str> {
        self.values
            .iter()
            .find_map(|&(k, v)| (k == name).then_some(v))
    }
    fn has(&self, name: &str) -> bool {
        self.flags.contains(&name)
    }
    fn number(&self, name: &str, default: u64, max: u64) -> Result<u64, Value> {
        // `--around 0` opens the one reference alone.
        let min = u64::from(name != "--around");
        match self.value(name).map(str::parse::<u64>) {
            None => Ok(default),
            Some(Ok(n)) if n >= min => Ok(n.min(max)),
            _ => Err(refuse(&format!(
                "{name} takes a whole number from {min} to {max}."
            ))),
        }
    }
}

/// Checks a call against the allowlist: a known command, only its own flags, at most one id.
fn parse(args: &[String]) -> Result<Call<'_>, Value> {
    let cmd = args.first().map_or("help", String::as_str);
    let Some((_, values, plain)) = spec(cmd).filter(|_| COMMANDS.contains(&cmd)) else {
        return Err(refuse(&format!(
            "`brigadier {cmd}` isn't a command you can run. `brigadier help` lists yours."
        )));
    };
    let mut call = Call {
        cmd,
        id: None,
        text: None,
        values: vec![],
        flags: vec![],
    };
    let mut rest = args.iter().skip(1).map(String::as_str);
    while let Some(a) = rest.next() {
        if values.contains(&a) {
            let v = rest
                .next()
                .ok_or_else(|| refuse(&format!("{a} needs a value.")))?;
            call.values.push((a, v));
        } else if plain.contains(&a) || matches!(a, "--json" | "--help") {
            call.flags.push(a);
            call.values.push((a, ""));
        } else if cmd == "start" && a == "--row" {
            // Rows became jobs [D388 Q8].
            return Err(refuse(
                "--row is gone: name a job with --job \"<job>\". brigadier models lists them.",
            ));
        } else if cmd == "send" && call.id.is_some() && call.text.is_none() {
            // A message may start with a dash.
            call.text = Some(a);
        } else if a.starts_with('-') || call.id.is_some() {
            return Err(refuse(&format!(
                "`{a}` isn't an option of `brigadier {cmd}`. `brigadier {cmd} --help` shows its options."
            )));
        } else {
            call.id = Some(a);
        }
    }
    Ok(call)
}

pub fn run(
    data: &Path,
    me: &str,
    args: &[String],
    rows: &dyn Fn() -> Vec<Value>,
    here: &dyn Fn() -> bool,
) -> Value {
    let help = args.iter().any(|a| a == "--help");
    if let Some(no) = (!help).then(|| mockup::no_tab(data, me, args)).flatten() {
        return refuse(no);
    }
    match args.first().map(String::as_str) {
        Some("mockup") if !help => return mockup::agent(data, me, args),
        Some("a2ui") => return crate::a2ui::agent(data, me, &args[1..]),
        Some("skill") if args.get(1).is_some_and(|a| a == "run") && !help => {
            return workers::skill::run(data, me, &args[2..], rows, here);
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
        Some("overnight") => return crate::overnight::agent::run(data, me, args),
        Some("schedule") => return crate::schedules::agent::run(data, me, args),
        Some("spaces") => return spaces::run(data, me, args, &rows()),
        Some("browser") if help => return json!({"ok": true, "text": crate::browser::HELP}),
        Some("browser" | "sim") => return crate::offer::run(data, me, args, rows, here),
        // Its snapshot and results; the command itself runs in the caller's shell [D45].
        Some("check") if !help => return crate::check::daemon(me, args, rows, here),
        Some("preview") if !help => return crate::preview::daemon(data, me, args),
        Some(verb) if !COMMANDS.contains(&verb) => {
            if let Some(reply) = crate::mods::exec::run_agent(data, me, args, here) {
                return reply;
            }
        }
        _ => {}
    }
    let call = match parse(args) {
        Ok(c) => c,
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
        let mod_help = call
            .id
            .and_then(|c| crate::mods::exec::help_for(data, me, c));
        let full_help = (call.id.is_none() && call.cmd == "help" && mine.is_none()).then(|| {
            // The board's line only while Mockups is on.
            let on = |l: &&str| mods::mockups_on(data) || !l.starts_with("  brigadier mockup ");
            let help: String = HELP.split_inclusive('\n').filter(on).collect();
            help + &crate::mods::exec::help_footer(data, me)
        });
        let text: &str = match call.id {
            _ if mine.is_some() => mine.as_deref().unwrap_or(HELP),
            Some("commits" | "commit") => &commits,
            Some("reviews") => include_str!("agent/reviews.txt"),
            Some("checks") => crate::check::HELP,
            Some("lead") => core::agent::LEAD,
            Some("repos") => repos.as_deref().unwrap_or(""),
            Some("browser") => crate::browser::HELP,
            Some("overnight") => crate::overnight::agent::HELP,
            Some("schedule") => crate::schedules::agent::HELP,
            Some("computer") => crate::computer::HELP,
            Some("sim") => crate::sim::HELP,
            Some("a2ui") => crate::a2ui::HELP,
            Some(c) => match spec(c) {
                Some((h, ..)) => h,
                None if mod_help.is_some() => mod_help.as_deref().unwrap_or(""),
                None => return refuse(&format!("No command `{c}`. `brigadier help` lists yours.")),
            },
            None if call.cmd == "help" => full_help.as_deref().unwrap_or(HELP),
            None => spec(call.cmd).map_or(HELP, |(h, ..)| h),
        };
        return json!({"ok": true, "text": text});
    }
    // A plain flag reads as an empty value; a repeated one, as its values one a line (`--ref`).
    let value = |name: &str| {
        let all: Vec<&str> = (call.values.iter())
            .filter_map(|&(k, v)| (k == name).then_some(v))
            .collect();
        (!all.is_empty()).then(|| all.join("\n"))
    };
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
            return refuse(&format!("`brigadier {}` needs a session id.", call.cmd));
        }
        (false, Some(extra)) => {
            return refuse(&format!("`brigadier {}` takes no {extra:?}.", call.cmd));
        }
        (_, id) => id.unwrap_or(""),
    };
    // `read` opens a reference: `<id>#<at>`.
    let (id, at) = match id.split_once('#') {
        Some((id, at)) if call.cmd == "read" => (id, Some(at)),
        _ => (id, None),
    };
    if !id.is_empty()
        && (core::check_id(id).is_err() || !rows().iter().any(|r| r["id"] == id))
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
    let reply = match call.cmd {
        "sessions" => call
            .number("--limit", 20, LIMIT_MOST)
            .map(|n| sessions::sessions(data, me, n, &rows(), call.value("--space"))),
        "read" => {
            let row = rows().into_iter().find(|r| r["id"] == id);
            read::run(data, me, id, at, &call, &row.unwrap_or_default())
        }
        "wait" if id == me => Err(refuse("You can't wait for yourself.")),
        "wait" => workers::waited(data, me, id).and_then(|ids| {
            call.number("--timeout", WAIT, WAIT_MAX)
                .map(|s| wait::wait(data, me, &ids, s, rows, here))
        }),
        "stop" => Ok(workers::stop(data, me, id)),
        "send" if crate::routing::held(data, id) => {
            Err(refuse(&workers::for_user(data, me, id).unwrap_or_default()))
        }
        "send"
            if call.has("--allow")
                || call.value("--deny").is_some()
                || workers::asks_parent(data, me, id, call.has("--user")) =>
        {
            let text = call.text.unwrap_or("");
            Ok(workers::answer(
                data,
                me,
                id,
                call.has("--allow"),
                call.value("--deny"),
                text,
                call.has("--user"),
            ))
        }
        // A worker talks only within its own family [D65 Q6].
        "send" if let Some(no) = workers::outside(data, me, id) => Err(no),
        "send" => {
            let row = rows()
                .into_iter()
                .find(|r| r["id"] == id)
                .unwrap_or_default();
            let wait = call
                .has("--wait")
                .then(|| call.number("--timeout", WAIT, WAIT_MAX));
            let text = workers::relay(data, me, id, call.text.unwrap_or(""), call.has("--user"));
            match (wait.transpose(), text) {
                (Ok(wait), Ok(text)) => Ok(peers::send(data, me, &row, &text, wait, here)),
                (Err(e), _) | (_, Err(e)) => Err(e),
            }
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
    let mut from = text.len() - CAP;
    while !text.is_char_boundary(from) {
        from += 1;
    }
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
    let routing = crate::routing::current_now(data);
    text += &crate::routing::said(&routing);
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
    let why = brigadier_core::adapters::guard::device::mcp(tool, "add --asked")?;
    let asked = crate::routing::asked::user_asked(&brigadier_core::session_dir(data, me), args);
    (crate::mods::simulators_on(data) && !asked).then(|| refuse(&why))
}

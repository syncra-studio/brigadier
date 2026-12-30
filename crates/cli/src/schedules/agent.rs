//! `brigadier schedule …` for a session's agent: the user's schedules in words, and a change when
//! the user asks, through the app's own `schedule` command, so every check stays in one place.

use super::{Run, Schedule, When, local, read};
use crate::agent::form::{listed, taught};
use crate::agent::refuse;
use brigadier_core as core;
use brigadier_frames::log;
use serde_json::{Value, json};
use std::io;
use std::path::Path;

pub(crate) const HELP: &str = include_str!("help.txt");

const DAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
pub(crate) const MONTHS: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

pub(crate) fn run(data: &Path, me: &str, args: &[String]) -> Value {
    if args.iter().any(|a| a == "--help") {
        return json!({"ok": true, "text": HELP});
    }
    let words: Vec<&String> = args[1..].iter().filter(|a| *a != "--json").collect();
    let verb = words.first().map_or("list", |v| v.as_str());
    if verb == "list" && words.len() <= 1 {
        return match read(data) {
            Ok(saved) => {
                let lines: Vec<String> = saved.schedules.iter().map(|s| line(s, me)).collect();
                let text = match lines.is_empty() {
                    true => "No schedules.".to_string(),
                    false => lines.join("\n"),
                };
                match args.iter().any(|a| a == "--json") {
                    true => json!({"ok": true, "schedules": saved.schedules}),
                    false => json!({"ok": true, "text": crate::agent::cap(&text)}),
                }
            }
            Err(e) => refuse(&e.to_string()),
        };
    }
    let takes = match verb {
        "edit" => 3,
        "add" | "on" | "off" | "run" | "delete" => 2,
        _ => return refuse(&listed("Not a schedule command.", HELP, "schedule")),
    };
    if words.len() != takes {
        let takes = match verb {
            "edit" => "an id and JSON",
            "add" => "JSON",
            _ => "an id",
        };
        let why = format!("`brigadier schedule {verb}` takes {takes}.");
        return refuse(&taught(&why, HELP, args));
    }
    if crate::workers::link(data, me).is_some() {
        return refuse("Only a lead changes schedules, and only when the user asks.");
    }
    let mut call: Vec<String> = ["schedule"]
        .into_iter()
        .chain(words.iter().map(|w| w.as_str()))
        .map(String::from)
        .collect();
    let mut from_setup = false;
    if verb == "edit" || verb == "add" {
        let mut given: Value = match serde_json::from_str(words[takes - 1]) {
            Ok(v @ Value::Object(_)) => v,
            _ => {
                let such = match verb {
                    "add" => {
                        r#"{"name":"Morning check-in","when":{"kind":"weekdays","time":"09:00"},"message":"Summarize my inbox"}"#
                    }
                    _ => r#"{"name":"Morning check-in"}"#,
                };
                return refuse(&format!("{verb} takes one JSON object, such as '{such}'."));
            }
        };
        let known: &[&str] = match verb {
            "add" => &["name", "when", "message", "same", "limit", "decide"],
            _ => &["name", "when", "limit", "decide"],
        };
        if let Some(k) = given
            .as_object()
            .into_iter()
            .flatten()
            .map(|(k, _)| k)
            .find(|k| !known.contains(&k.as_str()))
        {
            return refuse(&format!(
                "`{k}` isn't one {verb} takes: {}.",
                known.join(", ")
            ));
        }
        // New schedule's chat keeps its own start; any other lead chat takes its place, model and
        // effort from this chat, and the message each run sends from the JSON.
        if verb == "add" {
            let spec = match core::load(data, me) {
                Ok(s) => s,
                Err(e) => return refuse(&e.to_string()),
            };
            let message = given
                .as_object_mut()
                .and_then(|o| o.remove("message"))
                .map(|v| {
                    v.as_str()
                        .filter(|s| !s.trim().is_empty())
                        .map(String::from)
                        .ok_or_else(|| refuse("\"message\" must be a non-empty string."))
                })
                .transpose();
            let message = match message {
                Ok(m) => m,
                Err(e) => return e,
            };
            let kept = (spec.opts.get("scheduling"))
                .and_then(|s| serde_json::from_str::<Vec<String>>(s).ok());
            let start = match kept {
                Some(mut start) => {
                    from_setup = true;
                    if let Some(msg) = message {
                        set_text(&mut start, msg);
                    }
                    start
                }
                None => {
                    let Some(msg) = message else {
                        return refuse(
                            "`add` needs \"message\": '{\"name\":\"…\",\"when\":{…},\"message\":\"<what each run sends>\"}'.",
                        );
                    };
                    match start_from(data, &spec, &msg) {
                        Ok(s) => s,
                        Err(e) => return refuse(&e.to_string()),
                    }
                }
            };
            given["start"] = json!(start);
            call[2] = given.to_string();
        }
    }
    if verb == "delete" {
        call.extend(["--by".into(), me.into()]);
    }
    match super::run(data, &call) {
        Ok(_) if verb == "delete" => json!({"ok": true, "text": format!("Deleted {}.", words[1])}),
        Ok(r) => {
            let mut all = r["schedules"].as_array().into_iter().flatten();
            // A new one is the list's first.
            let s: Option<Schedule> = match verb {
                "add" => all.next(),
                _ => all.find(|s| s["id"] == words[1].as_str()),
            }
            .and_then(|s| serde_json::from_value(s.clone()).ok());
            if let Some(s) = s.as_ref().filter(|_| verb == "add" && from_setup)
                && let Err(e) = adopt(data, me, &s.id)
            {
                eprintln!(
                    "schedule {}: its setup chat {me} stays under Setting up: {e}",
                    s.id
                );
            }
            json!({"ok": true, "text": s.map_or(String::new(), |s| line(&s, me))})
        }
        Err(e) => refuse(&e.to_string()),
    }
}

/// Replaces `--text`'s value in `start`, or appends it if missing; the old message's `--parts`
/// go, for a run sends those over its text. The new ones say an agent wrote it, so no run's
/// `--asked` takes its words for the user's.
pub(super) fn set_text(start: &mut Vec<String>, message: String) {
    if let Some(i) = start.iter().position(|a| a == "--parts") {
        start.drain(i..start.len().min(i + 2));
    }
    let parts = json!({"parts": [&message], "by": "agent"}).to_string();
    if let Some(i) = start.iter().position(|a| a == "--text") {
        if i + 1 < start.len() {
            start[i + 1] = message;
        } else {
            start.push(message);
        }
    } else {
        start.extend(["--text".into(), message]);
    }
    start.extend(["--parts".into(), parts]);
}

/// `start` options for a schedule added from an ordinary lead chat: this chat's place, current
/// agent, account, model, effort and permission level, and the given message. In a project's own
/// folder one chat works at a time [D306], so from there each run gets a new worktree.
pub(super) fn start_from(data: &Path, spec: &core::Spec, message: &str) -> io::Result<Vec<String>> {
    let f = core::fold(&spec.dir, true)?.fold;
    let run = crate::side::next_run(spec, &f);
    // Only one the user chose: with none, each run starts where there's room.
    let picked = (f.picked.as_ref())
        .filter(|p| p.backend == run.backend)
        .and_then(|p| p.account.clone());
    let account = picked.or_else(|| {
        (spec.start_account.is_some() && spec.backend == run.backend)
            .then(|| f.accounts.get(&run.backend).cloned().unwrap_or_default())
    });
    let mut start = vec!["--backend".into(), run.backend.clone()];
    if let Some(project) = &spec.project {
        start.extend(["--project".into(), project.clone()]);
        if core::share::apart(spec) {
            start.push("--scratch".into());
        } else if let Some(base) = core::share::base(data, spec) {
            start.extend(["--base".into(), base]);
        }
    } else if !spec.cwd.is_empty()
        && Path::new(&spec.cwd) != spec.dir.join("scratch")
        && Path::new(&spec.cwd).is_dir()
    {
        start.extend(["--cwd".into(), spec.cwd.clone()]);
    } else {
        start.push("--scratch".into());
    }
    if let Some(account) = account {
        start.extend(["--account".into(), account]);
    }
    if let Some(model) = run.model.clone() {
        start.extend(["--model".into(), model]);
    }
    if let Some(effort) = run.effort.clone() {
        start.extend(["--effort".into(), effort]);
    }
    if run.fast {
        start.push("--fast".into());
    }
    if let Some(level) = core::overnight::own_level(&spec.dir, &spec.level) {
        start.extend(["--level".into(), level]);
    }
    set_text(&mut start, message.into());
    Ok(start)
}

/// The chat that set schedule `id` up is its first run from here on: it did the task once, and it
/// leaves its space for Scheduled as every run does. With one chat for all runs, it's that chat.
pub(super) fn adopt(data: &Path, me: &str, id: &str) -> io::Result<()> {
    super::change(data, |saved| {
        let now = log::now_ms();
        let s = super::find(saved, id)?;
        s.chat = s.same.then(|| me.into());
        s.record(Run {
            due: now,
            ran: Some(now),
            session: Some(me.into()),
            how: Some("done".into()),
            ..Default::default()
        });
        Ok((true, ()))
    })?;
    mark(data, me, "scheduling", "schedule", id)
}

/// Takes `adopt` back once its schedule is gone: the chat sets one up again, from `start`.
pub(super) fn unadopt(data: &Path, me: &str, start: &str) -> io::Result<()> {
    mark(data, me, "schedule", "scheduling", start)
}

fn mark(data: &Path, me: &str, from: &str, to: &str, value: &str) -> io::Result<()> {
    let mut spec = core::load(data, me)?;
    spec.opts.remove(from);
    spec.opts.insert(to.into(), value.into());
    core::write_atomic(
        &spec.dir.join("session.json"),
        serde_json::to_string_pretty(&spec)?.as_bytes(),
    )
}

/// One schedule in words; this chat's marked.
fn line(s: &Schedule, me: &str) -> String {
    let mine =
        s.chat.as_deref() == Some(me) || s.runs.iter().any(|r| r.session.as_deref() == Some(me));
    let state = match (s.on && !s.archived, s.next) {
        (true, Some(n)) => format!("on, next {}", date(n)),
        _ => "off".into(),
    };
    let mut out = format!("{} \"{}\": {}, {state}", s.id, s.name, when(&s.when));
    if let Some(l) = s.limit {
        out += &format!(", stops after {l} min");
    }
    if let Some(d) = s.decide {
        out += &format!(", decides a question itself after {d} min");
    }
    if mine {
        out += " (this chat)";
    }
    out
}

pub(super) fn when(w: &When) -> String {
    match w {
        When::Once { at } => format!("once, {}", date(*at)),
        When::Hourly { minute } => format!("hourly at :{minute:02}"),
        When::Every { hours, minute } => {
            format!("every {hours} hours at :{minute:02} from midnight")
        }
        When::Daily { time } => format!("daily at {time}"),
        When::Weekdays { time } => format!("weekdays at {time}"),
        When::Weekly { days, time } => {
            let days: Vec<&str> = days.iter().map(|d| DAYS[*d as usize % 7]).collect();
            format!("weekly on {} at {time}", days.join(", "))
        }
        When::Monthly { day, time } => format!("monthly on day {day} at {time}"),
    }
}

fn date(ms: u64) -> String {
    let t = local(ms);
    format!(
        "{} {} {} {:02}:{:02}",
        DAYS[t.tm_wday as usize % 7],
        t.tm_mday,
        MONTHS[t.tm_mon as usize % 12],
        t.tm_hour,
        t.tm_min
    )
}

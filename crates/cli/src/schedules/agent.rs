//! `brigadier schedule …` for a session's agent: the user's schedules in words, and a change when
//! the user asks, through the app's own `schedule` command, so every check stays in one place.

use super::{Schedule, When, local, read};
use crate::agent::refuse;
use serde_json::{Value, json};
use std::path::Path;

pub(crate) const HELP: &str = include_str!("help.txt");

const DAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS: [&str; 12] = [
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
        "on" | "off" | "run" | "delete" => 2,
        _ => return refuse("Not a schedule command. `brigadier schedule --help` shows them."),
    };
    if words.len() != takes {
        return refuse(&format!(
            "`brigadier schedule {verb}` takes {}. `brigadier schedule --help` shows how.",
            if takes == 3 {
                "an id and JSON"
            } else {
                "an id"
            }
        ));
    }
    if crate::workers::link(data, me).is_some() {
        return refuse("Only a lead changes schedules, and only when the user asks.");
    }
    if verb == "edit" {
        let given: Value = match serde_json::from_str(words[2]) {
            Ok(v @ Value::Object(_)) => v,
            _ => {
                return refuse(
                    "edit's JSON must be an object, as `brigadier schedule --help` shows.",
                );
            }
        };
        let known = ["name", "when", "limit", "decide"];
        if let Some(k) = given
            .as_object()
            .into_iter()
            .flatten()
            .map(|(k, _)| k)
            .find(|k| !known.contains(&k.as_str()))
        {
            return refuse(&format!(
                "`{k}` can't be changed here: name, when, limit and decide can."
            ));
        }
    }
    let call: Vec<String> = ["schedule"]
        .into_iter()
        .chain(words.iter().map(|w| w.as_str()))
        .map(String::from)
        .collect();
    match super::run(data, &call) {
        Ok(_) if verb == "delete" => json!({"ok": true, "text": format!("Deleted {}.", words[1])}),
        Ok(r) => {
            let s: Option<Schedule> = (r["schedules"].as_array().into_iter().flatten())
                .find(|s| s["id"] == words[1].as_str())
                .and_then(|s| serde_json::from_value(s.clone()).ok());
            json!({"ok": true, "text": s.map_or(String::new(), |s| line(&s, me))})
        }
        Err(e) => refuse(&e.to_string()),
    }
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

fn when(w: &When) -> String {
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

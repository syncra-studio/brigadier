//! A schedule offered on a card in the chat: its details as a schedule, added once by its id, and
//! taken back only while nobody changed it.

use super::when::{When, check_when, local};
use super::{Schedule, agent, read};
use crate::attach::book::opt;
use brigadier_core as core;
use serde_json::{Map, Value, json};
use std::io;
use std::path::Path;

fn no(why: &str) -> io::Error {
    io::Error::other(why)
}

/// Local `date` "2026-01-31" at `time` "HH:MM", as unix ms.
fn at(date: &str, time: &str) -> Option<u64> {
    let mut ymd = date.trim().split('-').map(|n| n.parse::<i64>().ok());
    let (y, m, d) = (ymd.next()??, ymd.next()??, ymd.next()??);
    let (h, min) = time.split_once(':')?;
    let (h, min): (i64, i64) = (h.parse().ok()?, min.parse().ok()?);
    // Days since 1970 of a civil date, its year from March so a leap day comes last.
    let minutes = |y: i64, m: i64, d: i64, h: i64, min: i64| {
        let y = if m <= 2 { y - 1 } else { y };
        let of_year = (153 * ((m + 9) % 12) + 2) / 5 + d - 1;
        let days = 365 * y + y.div_euclid(4) - y.div_euclid(100) + y.div_euclid(400) + of_year;
        ((days - 719_468) * 24 + h) * 60 + min
    };
    let want = minutes(y, m, d, h, min);
    let seen = |guess: i64| {
        let t = local((guess.max(0) * 60_000) as u64);
        (
            i64::from(t.tm_year) + 1900,
            i64::from(t.tm_mon) + 1,
            i64::from(t.tm_mday),
            i64::from(t.tm_hour),
            i64::from(t.tm_min),
        )
    };
    // The zone's offset there, looked up twice as the clocks may change between the guesses.
    let mut guess = want;
    for _ in 0..2 {
        let (y, m, d, h, min) = seen(guess);
        guess += want - minutes(y, m, d, h, min);
    }
    // Its own parts again, so the 31st of February isn't taken for a day in March.
    (seen(guess) == (y, m, d, h, min)).then(|| (guess * 60_000) as u64)
}

fn when(values: &Map<String, Value>) -> io::Result<When> {
    let v = |k: &str| values.get(k).and_then(Value::as_str).unwrap_or("");
    let time = v("time").to_string();
    check_when(match v("repeat") {
        "daily" => When::Daily { time },
        "weekdays" => When::Weekdays { time },
        "weekly" => When::Weekly {
            days: v("days")
                .split(',')
                .filter_map(|d| d.trim().parse().ok())
                .collect(),
            time,
        },
        "monthly" => When::Monthly {
            day: v("date").trim().parse().unwrap_or(0),
            time,
        },
        "hourly" => When::Hourly {
            minute: (time.split_once(':'))
                .and_then(|(_, m)| m.parse().ok())
                .ok_or_else(|| no("Pick a time."))?,
        },
        _ => When::Once {
            at: at(v("date"), &time).ok_or_else(|| no("Write the date like 2026-01-31."))?,
        },
    })
}

/// Whether its details make a schedule.
pub(crate) fn check(values: &Map<String, Value>) -> io::Result<()> {
    when(values).map(drop)
}

fn start_of(data: &Path, me: &str) -> io::Result<Option<Vec<String>>> {
    let spec = core::load(data, me)?;
    let kept = spec.opts.get("scheduling");
    Ok(kept.and_then(|s| serde_json::from_str(s).ok()))
}

/// The task a New schedule chat was opened with.
pub(crate) fn task(data: &Path, me: &str) -> Option<String> {
    let start = start_of(data, me).ok()??;
    opt(&start, "--text").map(String::from)
}

/// What a change by the user since would differ in.
fn made(s: &Schedule) -> Value {
    json!({"id": s.id, "name": s.name, "when": s.when, "start": s.start, "same": s.same, "limit": s.limit, "decide": s.decide})
}

/// Adds it as `id` from chat `me`, as `brigadier schedule add` does; what Undo needs, and its time.
pub(crate) fn add(
    data: &Path,
    me: &str,
    id: &str,
    values: &Map<String, Value>,
) -> io::Result<(Value, String)> {
    let v = |k: &str| values.get(k).and_then(Value::as_str).unwrap_or("");
    let when = when(values)?;
    let kept = start_of(data, me)?;
    let setup = kept.as_ref().map(|start| json!(start).to_string());
    let start = match kept {
        // Untouched, it keeps its files and tags.
        Some(start) if opt(&start, "--text") == Some(v("task")) => start,
        Some(mut start) => {
            agent::set_text(&mut start, v("task").into());
            start
        }
        None => agent::start_from(data, &core::load(data, me)?, v("task"))?,
    };
    let new = json!({"id": id, "name": v("name"), "when": when, "start": start}).to_string();
    super::run(data, &["schedule".into(), "add".into(), new])?;
    if setup.is_some() {
        agent::adopt(data, me, id)?;
    }
    let saved = read(data)?;
    let s = (saved.schedules.iter().find(|s| s.id == id))
        .ok_or_else(|| no("The schedule couldn't be saved."))?;
    let mut words = agent::when(&s.when);
    if let Some(first) = words.get_mut(..1) {
        first.make_ascii_uppercase();
    }
    let mut did = made(s);
    if let Some(start) = setup {
        did["scheduling"] = start.into();
    }
    Ok((did, words))
}

/// Deletes what `add` made, and a New schedule chat `me` sets one up again; false when it was
/// changed since.
pub(crate) fn undo(data: &Path, me: &str, did: &Value) -> io::Result<bool> {
    let mut was = did.clone();
    let start = was.as_object_mut().and_then(|o| o.remove("scheduling"));
    let saved = read(data)?;
    if let Some(s) = saved.schedules.iter().find(|s| was["id"] == s.id.as_str()) {
        if made(s) != was {
            return Ok(false);
        }
        super::run(data, &["schedule".into(), "delete".into(), s.id.clone()])?;
    }
    if let Some(start) = start.as_ref().and_then(Value::as_str) {
        agent::unadopt(data, me, start)?;
    }
    Ok(true)
}

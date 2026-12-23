//! When a schedule runs: its due times, in the computer's local time.

use super::{DAY, MIN};
use brigadier_core as core;
use brigadier_frames::log;
use serde::{Deserialize, Serialize};
use std::io;

/// When it runs, in local time: `time` "HH:MM", `days` 0 (Sunday) to 6, `at` unix ms; `every`
/// each `hours` hours from midnight, `monthly` on `day` 1 to 28.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub(super) enum When {
    Once { at: u64 },
    Hourly { minute: u32 },
    Every { hours: u32, minute: u32 },
    Daily { time: String },
    Weekdays { time: String },
    Weekly { days: Vec<u8>, time: String },
    Monthly { day: u32, time: String },
}

pub(super) fn local(ms: u64) -> libc::tm {
    core::os::local_time((ms / 1000) as i64)
}

/// "HH:MM" as minutes into the day.
fn minutes(time: &str) -> Option<u32> {
    let (h, m) = time.split_once(':')?;
    let (h, m): (u32, u32) = (h.parse().ok()?, m.parse().ok()?);
    (h < 24 && m < 60).then_some(h * 60 + m)
}

/// The first due time after `from` (ms). A day's time the clocks skip runs at the first minute
/// after it; one they pass twice runs the first time only.
pub(super) fn next_after(when: &When, from: u64) -> Option<u64> {
    let first = from / MIN * MIN + MIN;
    let all = [true; 7];
    let (targets, days, month, look) = match when {
        When::Once { at } => return (*at > from).then_some(*at),
        When::Hourly { minute } => {
            return (0..3 * 60)
                .map(|i| first + i * MIN)
                .find(|m| local(*m).tm_min as u32 == *minute);
        }
        When::Every { hours, minute } => {
            let each = (0..24).step_by((*hours).max(1) as usize);
            (each.map(|h| h * 60 + minute).collect(), all, None, 2)
        }
        When::Daily { time } => (vec![minutes(time)?], all, None, 9),
        When::Weekdays { time } => {
            let on = [false, true, true, true, true, true, false];
            (vec![minutes(time)?], on, None, 9)
        }
        When::Weekly { days, time } => {
            let mut on = [false; 7];
            days.iter().for_each(|d| on[*d as usize % 7] = true);
            (vec![minutes(time)?], on, None, 9)
        }
        When::Monthly { day, time } => (vec![minutes(time)?], all, Some(*day as i32), 32),
    };
    let hm = |t: &libc::tm| (t.tm_hour * 60 + t.tm_min) as u32;
    let day = |t: &libc::tm| (t.tm_year, t.tm_yday);
    let start = local(from);
    let mut prev = local(first - MIN);
    for i in 0..look * 24 * 60 {
        let m = first + i * MIN;
        let now = local(m);
        let reached = |t: u32| hm(&now) >= t && (day(&prev) != day(&now) || hm(&prev) < t);
        let had = |t: u32| day(&now) == day(&start) && hm(&start) >= t;
        let on = days[now.tm_wday as usize % 7] && month.is_none_or(|d| d == now.tm_mday);
        if on && targets.iter().any(|t| reached(*t) && !had(*t)) {
            return Some(m);
        }
        prev = now;
    }
    None
}

/// The newest due time at or before `now`, from `next`, the first one missed.
pub(super) fn newest(when: &When, next: u64, now: u64) -> u64 {
    let mut due = next;
    if now.saturating_sub(due) > 8 * DAY {
        due = next_after(when, now - 8 * DAY)
            .filter(|d| *d <= now)
            .unwrap_or(due);
    }
    while let Some(n) = next_after(when, due).filter(|n| *n <= now) {
        due = n;
    }
    due
}

pub(super) fn check_when(when: When) -> io::Result<When> {
    let bad = |what: &str| io::Error::other(format!("Pick a {what}."));
    let time = |t: &String| minutes(t).map(|_| ()).ok_or_else(|| bad("time as HH:MM"));
    match when {
        When::Once { at } if at <= log::now_ms() => {
            return Err(io::Error::other("Pick a time that's still to come."));
        }
        When::Hourly { minute } | When::Every { minute, .. } if minute >= 60 => {
            return Err(bad("minute from 0 to 59"));
        }
        When::Every { hours, .. } if !(2..=12).contains(&hours) => {
            return Err(bad("number of hours from 2 to 12"));
        }
        When::Monthly { day, .. } if !(1..=28).contains(&day) => {
            return Err(bad("day of the month from 1 to 28"));
        }
        When::Daily { time: ref t }
        | When::Weekdays { time: ref t }
        | When::Monthly { time: ref t, .. } => time(t)?,
        When::Weekly { mut days, time: t } => {
            time(&t)?;
            days.sort_unstable();
            days.dedup();
            if days.is_empty() || days.iter().any(|d| *d > 6) {
                return Err(bad("day or more"));
            }
            return Ok(When::Weekly { days, time: t });
        }
        _ => {}
    }
    Ok(when)
}

//! A page as the agent reads it: what of it is on screen where it's long, what changed since its
//! last read, and the lines a search finds. The page's script hands over the whole page's text.

use super::super::{HUB, Words, lock};
use crate::agent::refuse;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::ops::Range;
use std::sync::{LazyLock, Mutex};

/// The most of a page one answer shows, in bytes: `cap` cuts a longer answer's start off.
const SHOWN: usize = 14_500;
/// The most of one line, and of what changed.
const HALF: usize = SHOWN / 2;
/// How many lines before and after the one at the middle of the screen count as on it.
const NEAR: usize = 20;

/// Of each tab's last read (`HUB.reads`): the lines its agent was given, those to show of it now, and
/// the one at the middle of the screen.
struct Told {
    given: Range<usize>,
    on: Range<usize>,
    mid: usize,
}
/// By `(driver, tab)`.
static TOLD: LazyLock<Mutex<HashMap<(String, String), Told>>> = LazyLock::new(Mutex::default);

/// What `snapshot` and `find` ask of the app: the page read, or one part of it.
pub(in super::super) fn op(w: &Words, tab: String) -> Result<Value, Value> {
    let target = w.values.get("--ref");
    if w.action == "find" {
        let asked = ["--text", "--role", "--label"]
            .iter()
            .any(|k| w.values.contains_key(k));
        if w.rest.is_empty() && !asked {
            return Err(refuse(
                "`brigadier browser find` takes words to look for, --role or --label.",
            ));
        }
    } else if !w.rest.is_empty() && (target.is_some() || from_line(w).is_none()) {
        return Err(refuse(
            "`brigadier browser snapshot` takes nothing, the number of a line to read on from, or --ref.",
        ));
    }
    Ok(json!({"op": "read", "tab": tab, "target": target}))
}

/// The line `snapshot` is to read on from, counted from 1.
fn from_line(w: &Words) -> Option<usize> {
    match w.rest.as_slice() {
        [line] if w.action == "snapshot" => line.parse().ok(),
        _ => None,
    }
}

/// The lines of `these` that `those` lacks, one that is there twice counted twice.
fn beyond<'a>(these: &[&'a str], those: &[&str]) -> Vec<&'a str> {
    let mut left: HashMap<&str, usize> = HashMap::new();
    for line in those {
        *left.entry(line).or_default() += 1;
    }
    let mut lacks = |line: &&str| match left.get_mut(*line) {
        Some(n) if *n > 0 => {
            *n -= 1;
            false
        }
        _ => true,
    };
    these.iter().copied().filter(|line| lacks(line)).collect()
}

/// How many lines two reads have in common at their start and, past those, at their end.
fn common(old: &[&str], new: &[&str]) -> (usize, usize) {
    let start = old.iter().zip(new).take_while(|(a, b)| a == b).count();
    let end = (old[start..].iter().rev().zip(new[start..].iter().rev()))
        .take_while(|(a, b)| a == b)
        .count();
    (start, end)
}

/// What changed between two reads of one page: its lines gone and its lines new, in order, or
/// where only their order changed, that part as it reads now.
fn changes(old: &[&str], new: &[&str]) -> String {
    let gone = beyond(old, new).into_iter().map(|l| format!("- {l}"));
    let added = beyond(new, old).into_iter().map(|l| format!("+ {l}"));
    let lines: Vec<String> = gone.chain(added).collect();
    match lines.is_empty() {
        // The same lines in another order: what lies between the parts that stayed, as it reads now.
        true if old != new => {
            let (start, end) = common(old, new);
            let moved = new[start..new.len() - end].join("\n");
            format!("Lines moved on the page; there it reads now:\n{moved}")
        }
        true => "No change on the page.".into(),
        false => format!("Changed since your last read:\n{}", lines.join("\n")),
    }
}

/// As many whole lines from `start` on as `room` holds, one at least.
fn from(lines: &[&str], start: usize, room: usize) -> Range<usize> {
    let mut size = 0;
    let fit = lines[start..].iter().take_while(|l| {
        size += l.len().min(HALF) + 1;
        size <= room
    });
    let end = start + fit.count();
    start..end.max(lines.len().min(start + 1))
}

/// The line at the middle of the screen, as the page's script says it.
fn middle(lines: &[&str], page: &Value) -> usize {
    let at = page["at"].as_u64().unwrap_or(0) as usize;
    at.min(lines.len().saturating_sub(1))
}

/// The lines one answer shows of a page: from the one asked for, else all where they fit, the top of
/// a page not scrolled, or what lies around the middle of the screen, a little of it above.
fn part(w: &Words, lines: &[&str], page: &Value) -> Range<usize> {
    if let Some(line) = from_line(w) {
        let start = line.saturating_sub(1).min(lines.len().saturating_sub(1));
        return from(lines, start, SHOWN);
    }
    let top = from(lines, 0, SHOWN);
    let at = middle(lines, page);
    if top.end == lines.len() || (page["scrolled"] != true && at < top.end * 3 / 4) {
        return top;
    }
    let mut size = 0;
    let above = lines[..at].iter().rev().take_while(|l| {
        size += l.len() + 1;
        size <= SHOWN / 4
    });
    from(lines, at - above.count(), SHOWN)
}

/// Those lines, with how much of the page lies above and below them. `of_part`: the lines are only a
/// control's, which `snapshot LINE` doesn't go on in.
fn shown(lines: &[&str], part: &Range<usize>, of_part: bool) -> String {
    let much = |some: &[&str]| {
        let controls = some.iter().filter(|l| control(l).is_some()).count();
        format!("{} lines, {controls} controls", some.len())
    };
    let whole = |l: &&str| match l.len() > HALF {
        true => format!(
            "{}… (this line goes on: `find` shows what lies around words in it)",
            &l[..l.floor_char_boundary(HALF)]
        ),
        false => l.to_string(),
    };
    let mut text = lines[part.clone()]
        .iter()
        .map(whole)
        .collect::<Vec<_>>()
        .join("\n");
    if part.start > 0 {
        let above = much(&lines[..part.start]);
        text = format!(
            "(Above this: {above}. `scroll up`, `find` or `snapshot 1` shows them.)\n{text}"
        );
    }
    if part.end < lines.len() {
        let below = much(&lines[part.end..]);
        text += &match of_part {
            true => format!("\n(Below this: {below} more of it. `find` shows them.)"),
            false => format!(
                "\n(Below this: {below}. `snapshot {}` reads on; `scroll down` or `find` gets to them.)",
                part.end + 1
            ),
        };
    }
    text
}

/// A control's line past its ref: its role, its name and the rest.
fn control(line: &str) -> Option<&str> {
    let (id, rest) = line.trim_start().strip_prefix('[')?.split_once("] ")?;
    let plain = !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric());
    (plain && rest.contains(" \"")).then_some(rest)
}

fn is_heading(line: &str) -> bool {
    line.trim_start().starts_with('#')
}

/// A line's role and name: a control's, or a heading's.
fn named(line: &str) -> Option<(&str, String)> {
    if let Some((role, rest)) = control(line).and_then(|c| c.split_once(" \"")) {
        // The name is a JSON string, and more may follow it.
        let quoted = format!("\"{rest}");
        let mut name = serde_json::Deserializer::from_str(&quoted).into_iter::<String>();
        return Some((role, name.next()?.ok()?));
    }
    is_heading(line).then(|| ("heading", line.trim_start_matches([' ', '#']).to_string()))
}

/// The lines of the page that `find`'s words ask for, each under its nearest heading.
fn found(w: &Words, lines: &[&str]) -> String {
    let asked = |k: &str| w.values.get(k).map(|v| v.to_lowercase());
    let (role, label) = (asked("--role"), asked("--label"));
    let words = match w.rest.is_empty() {
        true => asked("--text").unwrap_or_default(),
        false => w.rest.join(" ").to_lowercase(),
    };
    let fits = |line: &str| {
        line.to_lowercase().contains(&words)
            && (role.is_none() && label.is_none()
                || named(line).is_some_and(|(is, name)| {
                    role.as_ref().is_none_or(|r| r == is)
                        && (label.as_ref()).is_none_or(|l| name.to_lowercase().contains(l))
                }))
    };
    let (mut heading, mut said, mut count, mut more) = (None, String::new(), 0, 0);
    for line in lines {
        if is_heading(line) {
            heading = Some(line);
        }
        if !fits(line) {
            continue;
        }
        count += 1;
        let over = heading.take().filter(|h| h != &line);
        let new: String = (over.into_iter().chain([line]))
            .map(|l| around(l, &words) + "\n")
            .collect();
        match more == 0 && said.len() + new.len() <= SHOWN {
            true => said += &new,
            false => more += 1,
        }
    }
    match (count, more) {
        (0, _) => "Nothing on the page fits that, on screen or off it. Some pages load more as you scroll.".into(),
        (_, 0) => format!("Found {count}:\n{}", said.trim_end()),
        _ => format!("Found {count}:\n{said}({more} more: narrow it with other words, --role or --label.)"),
    }
}

/// A line, or of a long one what lies around the words.
fn around(line: &str, words: &str) -> String {
    const MOST: usize = 400;
    if line.chars().count() <= MOST {
        return line.to_string();
    }
    let low = line.to_lowercase();
    let at = low.find(words).map_or(0, |i| low[..i].chars().count());
    let start = at.saturating_sub(MOST / 2);
    let part: String = line.chars().skip(start).take(MOST).collect();
    format!("{}{part}…", if start > 0 { "…" } else { "" })
}

/// A page's own lines, none of them blank, and past a blank one what the app adds, as of a tab this opened.
fn split(page: &Value) -> (Vec<&str>, String) {
    let text = page["text"].as_str().unwrap_or("");
    let (text, own) = text.split_once("\n\n").unwrap_or((text, ""));
    let own = match own {
        "" => String::new(),
        own => format!("\n\n{own}"),
    };
    (text.lines().collect(), own)
}

/// A page's text as one answer holds it, whatever the agent read before.
pub(super) fn bounded(w: &Words, page: &Value) -> String {
    let (lines, own) = split(page);
    let only = w.action == "snapshot" && w.values.contains_key("--ref");
    let text = match w.action {
        "find" => found(w, &lines),
        _ if only => shown(&lines, &from(&lines, 0, SHOWN), true),
        _ => shown(&lines, &part(w, &lines, page), false),
    };
    text + &own
}

/// A read page as the agent gets it: whole the first time and after a new page, or what of it is on
/// screen if it's long; else what changed, and what came on screen that it wasn't given yet.
pub(super) fn text(me: &str, tab: &str, w: &Words, result: &Value, whole: bool) -> String {
    let page = &result["page"];
    let s = |k: &str| page[k].as_str().unwrap_or("").trim().to_string();
    let title = Some(s("title"))
        .filter(|t| !t.is_empty())
        .unwrap_or("(no title)".into());
    let loading = if page["loading"] == true {
        " (loading)"
    } else {
        ""
    };
    let head = format!("{tab} · {title} — {}{loading}", s("url"));
    // The words of a stop for the user aren't the page: never searched or cut.
    if result["stopped"] == true {
        return format!("{head}\n\n{}", s("text"));
    }
    // A search or one control says nothing of the rest: the next changes are still since the last read.
    if w.action == "find" || (w.action == "snapshot" && w.values.contains_key("--ref")) {
        return format!("{head}\n\n{}", bounded(w, page));
    }
    let (new, own) = split(page);
    let generation = page["generation"].as_u64().unwrap_or(0);
    // No owner now: its turn ended during the call, so its next read is whole.
    let at = lock(&HUB.owners).get(me).map(|(_, at)| *at);
    let key = (me.to_string(), tab.to_string());
    let read = (generation, new.join("\n"));
    let last = match at {
        Some(at) => lock(&HUB.reads).insert(key.clone(), (read.0, read.1, at)),
        None => lock(&HUB.reads).remove(&key),
    };
    let on = part(w, &new, page);
    let had = given(me, tab);
    let now = Told {
        given: on.clone(),
        on: on.clone(),
        mid: middle(&new, page),
    };
    lock(&TOLD).insert(key, now);
    let last = last.filter(|(g, ..)| !whole && *g == generation);
    let text = match (last, had) {
        (Some((_, before, _)), Some(had)) => since(
            me,
            tab,
            (&before, had),
            &new.join("\n"),
            w.action == "scroll",
        ),
        _ => shown(&new, &on, false),
    };
    // Ahead of the page, so a run's step passes it on (batch.rs).
    let own = match own.trim() {
        "" => String::new(),
        own => format!("{own}\n"),
    };
    format!("{own}{head}\n\n{text}")
}

/// The lines agent `me` was given of `tab`'s last read.
pub(in super::super) fn given(me: &str, tab: &str) -> Option<Range<usize>> {
    let told = lock(&TOLD);
    (told.get(&(me.to_string(), tab.to_string()))).map(|t| t.given.clone())
}

/// What changed on a page from one read, of which the agent was given the lines `had`, to its last
/// one, `after`, and what is on screen that it wasn't given yet.
pub(in super::super) fn since(
    me: &str,
    tab: &str,
    (before, had): (&str, Range<usize>),
    after: &str,
    scrolled: bool,
) -> String {
    let (old, new): (Vec<&str>, Vec<&str>) = (before.lines().collect(), after.lines().collect());
    let mut told = lock(&TOLD);
    let Some(told) = told.get_mut(&(me.to_string(), tab.to_string())) else {
        return changes(&old, &new);
    };
    let (on, mid) = (told.on.clone(), told.mid);
    // A scroll that only moved what shows is no failed one.
    let mut text = match scrolled && old == new {
        true => "The page's text is the same.".into(),
        false => changes(&old, &new),
    };
    if text.len() > HALF {
        told.given = on.clone();
        let now = shown(&new, &on, false);
        return format!("Much changed since your last read; it reads now:\n{now}");
    }
    // The lines it was given, where they are now: it hears here of what changed among them.
    let (start, end) = common(&old, &new);
    let now = |line: usize, inside: usize| match line {
        l if l <= start => l,
        l if l >= old.len() - end => l + new.len() - old.len(),
        _ => inside,
    };
    let had = now(had.start, start)..now(had.end, new.len() - end);
    // Never past the lines to show: long ones fill that before `NEAR` of them.
    let near = mid.saturating_sub(NEAR).max(on.start)..(mid + NEAR).min(on.end);
    let mut given = had.clone();
    if near.start < had.start || near.end > had.end {
        // Only what it wasn't given yet, on the side the page moved to.
        let room = SHOWN - text.len();
        let part = if near.end > had.end && on.start <= had.end {
            from(&new, had.end, room)
        } else {
            let part = from(&new, on.start, room);
            match on.start < had.start {
                true => part.start..part.end.min(had.start),
                false => part,
            }
        };
        given = match part.start == had.end || part.end == had.start {
            true => part.start.min(had.start)..part.end.max(had.end),
            false => part.clone(),
        };
        text += &format!(
            "\n\nOn screen now, and new to you:\n{}",
            shown(&new, &part, false)
        );
    } else if scrolled && !new.is_empty() {
        let seen = mid.saturating_sub(2)..(mid + 3).min(new.len());
        let seen: Vec<String> = new[seen].iter().map(|l| around(l, "")).collect();
        text += &format!(
            "\n\nAt the middle of what you scrolled now, given to you before:\n{}",
            seen.join("\n")
        );
    }
    told.given = given;
    text
}

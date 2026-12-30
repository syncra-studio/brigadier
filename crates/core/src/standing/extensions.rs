//! Brigadier's own extensions in what agents read: every word on one is in `extensions.txt`, a
//! `<id>|<place>|<words>` line each, beside the one check of whether it's installed and on. One
//! that isn't adds only its name, to the line of what can be turned on. A `chat` line's id is no
//! extension: it's on for the chats that have it.

use crate::{Run, Spec, mods};
use serde_json::{Map, Value};
use std::fs;
use std::path::{Path, PathBuf};

const WORDS: &str = include_str!("extensions.txt");
const COMPUTER: &str = "computer-use";
/// The quick job's shipped line and instructions.
pub const QUICK_FOR: &str = "Driving the browser, simulators, and computer use, plus fast lookups, small edits, and simple checks.";
pub const QUICK_DOES: &str = "Keep actions fast, focused, and minimal. For browser, simulator, or desktop driving, inspect the live UI state before acting, follow the exact steps requested, and report what you actually observed with evidence. For lookups, small edits, or simple checks, answer directly without broad exploration or unasked changes.";

fn rows() -> impl Iterator<Item = [&'static str; 3]> {
    WORDS.lines().filter_map(|l| {
        let mut parts = l.splitn(3, '|');
        Some([parts.next()?, parts.next()?, parts.next()?])
    })
}

/// The extensions installed and on now.
pub fn on(data: &Path) -> Vec<String> {
    let computer = || {
        let raw = fs::read(data.join("settings.json")).unwrap_or_default();
        serde_json::from_slice::<Value>(&raw).is_ok_and(|s| s["computer_use"] == "true")
    };
    [
        (COMPUTER, computer()),
        ("simulators", mods::simulators_on(data)),
        ("mockups", mods::mockups_on(data)),
    ]
    .into_iter()
    .filter(|(_, on)| *on)
    .map(|(id, _)| id.into())
    .collect()
}

/// `on`, and what only this chat has: its Overnight, its folder of repos.
pub fn here(data: &Path, spec: &Spec) -> Vec<String> {
    let mut on = on(data);
    if !spec.naked && crate::overnight::load(&spec.dir).on() {
        on.push("overnight".into());
    }
    if crate::folder::of(spec).is_some() {
        on.push("repos".into());
    }
    on
}

/// What the extensions in `on` say at `place`, in the file's order.
pub fn words(place: &str, on: &[String]) -> Vec<&'static str> {
    rows()
        .filter(|[id, at, _]| *at == place && on.iter().any(|o| o == id))
        .map(|[.., words]| words)
        .collect()
}

/// The ones of `on` whose command isn't a lead's alone.
pub fn for_workers(on: Vec<String>) -> Vec<String> {
    let theirs = |id: &String| {
        let lines = words("command", std::slice::from_ref(id));
        lines.iter().any(|l| !super::lead_only(l))
    };
    on.into_iter().filter(theirs).collect()
}

/// The extensions not in `on` that this computer can run, as `brigadier offer` calls them, a
/// lead's alone left out for a worker.
pub fn off_words(on: &[String], worker: bool) -> impl Iterator<Item = &'static str> {
    rows()
        .filter(move |[id, place, _]| *place == "off" && !on.iter().any(|o| o == id))
        .filter(move |[id, ..]| !worker || !for_workers(vec![(*id).into()]).is_empty())
        .map(|[.., words]| words)
        .filter(|w| {
            let mut w = w.split(' ');
            let f = w.next().and_then(crate::offer::find);
            f.is_some_and(|f| (f.cannot)(w.next().unwrap_or("")).is_none())
        })
}

/// `text` with each `{place}` said; one alone on its line gets a line for each extension.
pub fn render(text: &str, on: &[String]) -> String {
    rows().fold(text.into(), |text, [_, place, _]| {
        let words = words(place, on);
        let lines: String = words.iter().map(|w| format!("{w}\n")).collect();
        text.replace(&format!("\n{{{place}}}\n"), &format!("\n{lines}"))
            .replace(&format!("{{{place}}}"), &words.concat())
    })
}

/// A job's words, a shipped one's naming only the extensions in `on`; the user's own as they wrote them.
pub fn shipped(text: &str, on: &[String]) -> String {
    let place = match text {
        QUICK_FOR => "job",
        QUICK_DOES => "driving",
        _ => return text.into(),
    };
    let all: Vec<String> = rows().map(|[id, ..]| id.into()).collect();
    text.replace(&words(place, &all).concat(), &words(place, on).concat())
}

/// The commands (`sim`) of the extensions that aren't on.
pub fn off_commands(data: &Path) -> Vec<&'static str> {
    let on = on(data);
    rows()
        .filter(|[id, place, _]| *place == "command" && !on.iter().any(|o| o == id))
        .filter_map(|[.., words]| words.split_whitespace().nth(1))
        .collect()
}

/// Whether `brigadier <command>` is an extension's that isn't on.
pub fn off(data: &Path, command: &str) -> bool {
    off_commands(data).contains(&command)
}

/// What an agent hears of such a command.
pub fn off_note(command: &str) -> String {
    format!(
        "`brigadier {command}` is off here. If the task needs it, offer it to the user once with `brigadier offer`: `brigadier help features` says how."
    )
}

/// Why the user's apps can't be driven that way: `place`'s words, or that it can't be done here.
pub fn no_driving(place: &str, on: &[String]) -> String {
    match words(place, on).concat() {
        none if none.is_empty() => "driving the user's apps isn't available here.".into(),
        words => words,
    }
}

fn kept(dir: &Path) -> (PathBuf, Map<String, Value>) {
    let path = dir.join("extensions.json");
    let kept = fs::read(&path).ok();
    let kept = kept.and_then(|b| serde_json::from_slice(&b).ok());
    (path, kept.unwrap_or_default())
}

/// Just before a launch: a conversation resumed on `backend` keeps the extensions its first launch
/// named, so its text and prompt cache hold whatever was turned on or off since. What only this chat
/// has is always as it is now.
pub fn pin(run: &mut Run, backend: &str, resumed: bool) {
    let (path, mut kept) = kept(&run.dir);
    let before = kept.clone();
    let was = kept.get(backend).filter(|_| resumed);
    if let Some(was) = was.and_then(|v| serde_json::from_value::<Vec<String>>(v.clone()).ok()) {
        let chat = |id: &String| !words("chat", std::slice::from_ref(id)).is_empty();
        run.told.on.retain(chat);
        run.told.on.extend(was.into_iter().filter(|id| !chat(id)));
    }
    kept.insert(backend.into(), run.told.on.clone().into());
    kept.insert("last".into(), run.told.on.clone().into());
    if !resumed {
        kept.insert("launch".into(), brigadier_frames::system::uuid().into());
    }
    // Send waits on this, so only a change is written.
    if kept != before {
        let _ = crate::write_atomic(&path, Value::Object(kept).to_string().as_bytes());
    }
}

/// The last launch in `dir`: its conversation's own id, and the extensions it named.
pub fn launched(dir: &Path) -> Option<(Value, Value)> {
    let mut kept = kept(dir).1;
    let last = kept.remove("last")?;
    Some((kept.remove("launch").unwrap_or_default(), last))
}

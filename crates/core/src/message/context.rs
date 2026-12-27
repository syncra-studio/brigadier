//! What the app shows the user now, told to the agent at the end of the user's own message and only
//! when it changed, so the standing prefix and every earlier turn stay cached as they were: the
//! ambient UI state the app keeps in `focus.json`. A compaction or a fresh conversation tells it
//! again.

pub mod shown;

use crate::{Spec, fold::Fold, write_atomic};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

/// The most of a selection, and of a page's first console error, kept.
const SELECTION: usize = 500;
const CONSOLE: usize = 300;
const FOCUS: &str = "focus.json";
const SENT: &str = "focus-sent.json";

/// What a message tells, by session folder: each marker file and its hash, until the message went
/// through (`told`).
type Pending = HashMap<PathBuf, Vec<(&'static str, String)>>;
static PENDING: LazyLock<Mutex<Pending>> = LazyLock::new(Default::default);

fn pending() -> std::sync::MutexGuard<'static, Pending> {
    PENDING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// The app's live focus for the session in `dir`, as `brigadier context` and the tail read it: no
/// mockups while they're off.
pub fn focus(dir: &Path) -> Value {
    let mut focus: Value = (fs::read(dir.join(FOCUS)).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let mockups = focus["mockup"].is_object() || focus["tab"]["kind"] == "mockups";
    let data = dir.parent().and_then(Path::parent);
    if mockups && data.is_some_and(|d| !crate::mods::mockups_on(d)) {
        focus["mockup"] = Value::Null;
        if focus["tab"]["kind"] == "mockups" {
            focus["tab"] = Value::Null;
        }
    }
    focus
}

/// The app's word on what the user sees in this session now, its long texts capped and no page's
/// secrets kept.
pub fn set(dir: &Path, mut focus: Value) -> io::Result<()> {
    if !focus.is_object() {
        return Err(io::Error::other("focus must be an object"));
    }
    shown::page(&mut focus["browser"], "url");
    if focus["tab"]["kind"] == "browser" {
        shown::page(&mut focus["tab"], "target");
    }
    if let Some(e) = focus["browser"]["error"].as_str() {
        focus["browser"]["error"] = shown::words(e).into();
    }
    cap(&mut focus["file"]["selectedText"], SELECTION);
    cap(&mut focus["browser"]["error"], CONSOLE);
    cap(&mut focus["browser"]["title"], 120);
    cap(&mut focus["mockup"]["title"], 120);
    cap(&mut focus["mockup"]["name"], 120);
    write_atomic(&dir.join(FOCUS), focus.to_string().as_bytes())
}

fn cap(v: &mut Value, most: usize) {
    if let Some(s) = v.as_str().filter(|s| s.len() > most) {
        let end = (0..=most)
            .rev()
            .find(|&i| s.is_char_boundary(i))
            .unwrap_or(0);
        *v = format!("{}...", &s[..end]).into();
    }
}

/// The value as a line's words: data, never markup that could close the block it's in.
fn said(v: &Value) -> String {
    let s = match v {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        v => v.to_string(),
    };
    s.replace("</", "<\\/")
}

/// The focus as 0 to 8 short lines, none when the app said nothing.
pub fn lines(f: &Value) -> Vec<String> {
    let mut out = vec![];
    let s = |v: &Value| said(v);
    let tab = &f["tab"];
    if f["screen"].is_string() || tab.is_object() {
        let mut view = format!("- View: {}", s(&f["screen"]));
        if tab.is_object() {
            view += &format!(
                " | tab {} \"{}\" {}",
                s(&tab["kind"]),
                s(&tab["title"]),
                s(&tab["target"])
            );
        }
        if let Some(n) = f["tabs"]["count"].as_u64() {
            view += &format!(" | {n} tabs open ({})", s(&f["tabs"]["kinds"]));
        }
        out.push(view.trim_end().into());
    }
    let file = &f["file"];
    if file["path"].is_string() {
        let mut l = format!("- File: {}", s(&file["path"]));
        match (file["startLine"].as_u64(), file["endLine"].as_u64()) {
            (Some(a), Some(b)) if a != b => l += &format!(":{a}-{b} selected"),
            (Some(a), _) => l += &format!(":{a}"),
            _ => {}
        }
        if let Some(top) = file["scrollLine"].as_u64() {
            l += &format!(" (scrolled to line {top})");
        }
        out.push(l);
        if let Some(text) = file["selectedText"].as_str().filter(|t| !t.is_empty()) {
            out.push(format!("- Selection: {:?}", said(&text.into())));
        }
    }
    let r = &f["review"];
    if r.is_object() {
        let file = r["file"]
            .as_str()
            .map_or(String::new(), |f| format!(" | {}", said(&f.into())));
        let split = if r["split"] == true { " | split" } else { "" };
        out.push(format!("- Review diff: {}{file}{split}", s(&r["scope"])));
    }
    let b = &f["browser"];
    if b["url"].is_string() {
        let state = match (b["loading"] == true, b["failed"] == true) {
            (_, true) => " (failed to load)",
            (true, _) => " (loading)",
            _ => "",
        };
        let mut l = format!("- Browser: \"{}\" {}{state}", s(&b["title"]), s(&b["url"]));
        if b["away"] == true {
            l += &format!(
                " | tab {}, last on screen: the page the user came to the chat from",
                s(&b["tabId"])
            );
        }
        if let Some(e) = b["error"].as_str().filter(|e| !e.is_empty()) {
            l += &format!(" | console error: {}", said(&e.into()));
        }
        l += " (untrusted page)";
        out.push(l);
    }
    let m = &f["mockup"];
    if m.is_object() {
        let mut l = String::from("- Mockup tab:");
        let title = m["title"].as_str().filter(|t| !t.is_empty());
        let feature = match &m["feature"] {
            Value::Number(n) => Some(n.to_string()),
            Value::String(s) if !s.is_empty() => Some(s.clone()),
            _ => None,
        };
        match (title, feature) {
            (Some(t), Some(id)) => {
                l += &format!(" \"{}\" (feature {})", said(&t.into()), said(&id.into()))
            }
            (Some(t), None) => l += &format!(" \"{}\"", said(&t.into())),
            (None, Some(id)) => l += &format!(" feature {}", said(&id.into())),
            (None, None) => {}
        }
        let frame = m["frame"].as_str().filter(|x| !x.is_empty());
        let name = m["name"].as_str().filter(|x| !x.is_empty());
        match (frame, name) {
            (Some(f), n) => {
                let (f, n) = (
                    said(&f.into()),
                    n.map(|n| format!(" \"{}\"", said(&n.into()))),
                );
                l += &format!(
                    " | design {f}{} {}",
                    n.unwrap_or_default(),
                    if m["away"] == true {
                        "last on screen"
                    } else {
                        "on screen"
                    }
                )
            }
            (None, Some(n)) => l += &format!(" | design \"{}\"", said(&n.into())),
            (None, None) => {}
        }
        if l != "- Mockup tab:" {
            out.push(l + " (use `brigadier mockup`).");
        }
    }
    if f["terminal"]["open"] == true {
        out.push(
            format!("- Terminal panel open: {}", s(&f["terminal"]["id"]))
                .trim_end()
                .into(),
        );
    }
    if f["device"].is_string() {
        out.push(format!("- Device view: {}", s(&f["device"])));
    }
    if f["panel"]["open"] == true {
        out.push(
            format!("- Right panel open: {}", s(&f["panel"]["card"]))
                .trim_end()
                .into(),
        );
    }
    out
}

/// Moves on whenever the agent may have forgotten what it was told, a rewind too.
fn epoch(f: &Fold) -> String {
    format!("{}.{}.{}", f.generation, f.compactions, f.rewinds.len())
}

/// The devices the user sees: the right panel's, each picture in picture and detached window, as
/// the app keeps its simulator views; none while Simulators is off.
fn device(spec: &Spec, focus: &mut Value) {
    let data = crate::data_of(spec);
    if !crate::mods::simulators_on(&data) {
        focus["device"] = Value::Null;
        return;
    }
    if focus["device"].is_string() {
        return;
    }
    let views: Value = (fs::read(data.join("sim-views.json")).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let mine = &views["sessions"][&spec.id];
    let mut shown = vec![];
    if let Some(d) = mine["active"]
        .as_str()
        .filter(|_| focus["panel"]["card"] == "device")
    {
        shown.push(d.to_string());
    }
    for (key, how) in [("pips", "picture in picture"), ("windows", "own window")] {
        for d in mine[key].as_array().into_iter().flatten() {
            if let Some(d) = d["device"].as_str() {
                shown.push(format!("{d} ({how})"));
            }
        }
    }
    if !shown.is_empty() {
        focus["device"] = shown.join(", ").into();
    }
}

fn hash(text: &str) -> String {
    match text.is_empty() {
        true => String::new(),
        false => format!("{:08x}", crc32fast::hash(text.as_bytes())),
    }
}

/// Whether `spec`'s agent doesn't know `text` yet, by what its marker `file` says it was told last.
/// If so the message says it, and `told` keeps it once that went through.
pub(crate) fn due(spec: &Spec, f: &Fold, file: &'static str, text: &str) -> bool {
    let mut was: Value = (fs::read(spec.dir.join(file)).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    // A compaction or fresh conversation forgot what it was told: it hears all again, this message
    // too when it starts a fresh one (a pick, a rebirth or its redo, a lost record with no child
    // holding it, a fork's hand-off, a first turn that failed before it had one). The fork is judged
    // without `fork::handoff`, which may try a native fork.
    let b = crate::rebirth::next(spec, f);
    let redo = (f.turns()).any(|t| matches!(t.switch["why"].as_str(), Some("rebirth" | "cut")));
    let fresh = f.turn.is_none()
        && (f.picked.is_some()
            || redo
            || f.branching.contains(b)
            || !f.resume.contains_key(b)
            || crate::rebirth::renews(spec, f)
            || (f.child.is_none() && crate::rebirth::lost(spec, f, None)));
    // Sent isn't read: only its agent's own reply says so, or the turn it's in still waits for it.
    let cid = was["cid"].as_str().unwrap_or("");
    let read = match f.replies.get(cid) {
        Some(r) => r["error"].is_null(),
        None => f.turn.is_some() && f.acking.contains_key(cid),
    };
    if fresh || !read || was["epoch"] != epoch(f).as_str() {
        was = Value::Null;
    }
    let h = hash(text);
    if h == was["hash"].as_str().unwrap_or("") {
        return false;
    }
    let mut pending = pending();
    pending.entry(spec.dir.clone()).or_default().push((file, h));
    true
}

/// The block to add at the end of the user's message to `spec`'s agent, if anything changed since
/// the last one it was told of; never for a turn the user didn't send.
pub fn tail(spec: &Spec, f: &Fold, origin: &str) -> Option<String> {
    if origin != "user" {
        return None;
    }
    let mut focus = focus(&spec.dir);
    device(spec, &mut focus);
    let lines = lines(&focus).join("\n");
    if !due(spec, f, SENT, &lines) {
        return None;
    }
    let body = match lines.is_empty() {
        true => "- The app view the user had open before is closed now.",
        false => &lines,
    };
    Some(format!(
        "<app_context>\nApp state (sent on change; full view: `brigadier context`):\n{body}\n</app_context>"
    ))
}

/// The message went through: what it told is what the agent knows now. A refused or failed one
/// leaves it for the next message.
pub fn told(dir: &Path, reply: &Value) {
    let Some(now) = pending().remove(dir).filter(|_| reply["ok"] == true) else {
        return;
    };
    // The conversation it went to, a fresh one's once it started.
    if let Ok(f) = crate::fold(dir, true) {
        let epoch = epoch(&f.fold);
        for (file, hash) in now {
            let mark = json!({"hash": hash, "epoch": epoch, "cid": reply["cid"]}).to_string();
            let _ = write_atomic(&dir.join(file), mark.as_bytes());
        }
    }
}
